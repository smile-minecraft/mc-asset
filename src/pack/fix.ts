import type { Dirent } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { basename, isAbsolute, join, relative, sep } from "node:path";
import { atomicWriteFile } from "../cli/filesystem.ts";
import { OPTIMIZE_DIR_LIMITS } from "../cli/optimize-dir.ts";
import { McAssetError } from "../core/errors.ts";
import { decodePng, encodePng } from "../io/png.ts";
import {
	type JsonMember,
	type JsonNode,
	parseJsonDocument,
	serializeJsonDocument,
} from "../model/json-document.ts";
import {
	comparePackFormats,
	normalizePackFormat,
} from "../profiles/versions.ts";
import { compareCodeUnits } from "./skeleton.ts";
import { releasePackFormat } from "./versions.ts";

/**
 * Deterministic, safe repairs for a resource pack. Every category only
 * changes a file when the replacement can be proved equivalent to what the
 * game already reads, and every plan is fully staged before the first write.
 * Unknown JSON fields and the original spelling of untouched numbers survive
 * because documents are edited through the lossless JSON tree.
 */

export type PackFixCategory = "metadata" | "naming" | "optimize";

const DEFAULT_CATEGORIES: readonly PackFixCategory[] = ["metadata", "naming"];

/** First resource-pack format using min_format / max_format in pack.mcmeta. */
const MODERN_METADATA_FORMAT = "65.0";

/** Keys whose string value names another pack file. */
const REFERENCE_KEYS: ReadonlySet<string> = new Set([
	"file",
	"fallback",
	"location",
	"model",
	"on_false",
	"on_true",
	"palette",
	"parent",
	"shader",
	"sound",
	"sprite",
	"texture",
]);

const UPPERCASE_PATTERN = /[A-Z]/;

export interface PackFixRequest {
	/** Directory holding pack.mcmeta and assets/. */
	readonly packRoot: string;
	/** Repairs to consider; defaults to metadata and naming. */
	readonly categories?: readonly PackFixCategory[] | undefined;
	/** Pins the format when a missing pack.mcmeta has to be created. */
	readonly minecraftVersion?: string | undefined;
	/** Plan only, write nothing. */
	readonly dryRun?: boolean | undefined;
}

export type PackFixChangeKind = "metadata" | "naming" | "optimize";

interface PlannedFix {
	readonly kind: PackFixChangeKind;
	readonly path: string;
	readonly detail: string;
	readonly data: string | Uint8Array;
}

export interface PackFixManualAction {
	readonly path: string;
	readonly reason: string;
	readonly detail: string;
}

export interface PackFixPlan {
	readonly packRoot: string;
	readonly categories: readonly PackFixCategory[];
	readonly dryRun: boolean;
	readonly writes: readonly PlannedFix[];
	readonly manualActions: readonly PackFixManualAction[];
}

export interface PackFixReportChange {
	readonly kind: PackFixChangeKind;
	readonly path: string;
	readonly detail: string;
	readonly bytes: number;
}

export interface PackFixReport {
	readonly command: "pack";
	readonly mode: "fix";
	readonly packRoot: string;
	readonly categories: readonly PackFixCategory[];
	readonly dryRun: boolean;
	readonly changes: readonly PackFixReportChange[];
	readonly manualActions: readonly PackFixManualAction[];
	readonly written: readonly string[];
}

function fail(message: string, details: Record<string, unknown>): never {
	throw new McAssetError("INVALID_ARGUMENT", message, details);
}

function stringNode(value: string): JsonNode {
	return { type: "string", value };
}

function numberNode(value: number): JsonNode {
	return { type: "number", raw: String(value), value };
}

async function walkFiles(
	root: string,
	relativeDir: string,
	suffix: string,
): Promise<string[]> {
	const absolute = join(root, ...relativeDir.split("/"));
	let entries: Dirent[];
	try {
		entries = await readdir(absolute, {
			withFileTypes: true,
			encoding: "utf8",
		});
	} catch {
		return [];
	}
	const output: string[] = [];
	for (const entry of [...entries].sort((a, b) =>
		compareCodeUnits(a.name, b.name),
	)) {
		const relative =
			relativeDir === "" ? entry.name : `${relativeDir}/${entry.name}`;
		if (entry.isSymbolicLink()) continue;
		if (entry.isDirectory()) {
			output.push(...(await walkFiles(root, relative, suffix)));
		} else if (entry.isFile() && entry.name.endsWith(suffix)) {
			output.push(relative);
		}
	}
	return output;
}

async function exists(path: string): Promise<boolean> {
	try {
		return (await stat(path)).isFile();
	} catch {
		return false;
	}
}

/**
 * Exact-case existence under a case-insensitive filesystem. A `stat` of an
 * uppercased path would resolve onto the lowercase file on macOS and Windows,
 * which would make a case-only repair look unnecessary; reading each parent
 * directory keeps the comparison byte-exact on every platform.
 */
async function exactFileExists(root: string, path: string): Promise<boolean> {
	const fromRoot = relative(root, path);
	if (fromRoot === "" || fromRoot.startsWith("..") || isAbsolute(fromRoot)) {
		return false;
	}
	let current = root;
	for (const segment of fromRoot.split(sep)) {
		let names: string[];
		try {
			names = await readdir(current);
		} catch {
			return false;
		}
		if (!names.includes(segment)) return false;
		current = join(current, segment);
	}
	return (await stat(current).catch(() => undefined))?.isFile() === true;
}

/** Candidate files one resource-location string could be naming. */
async function targetCandidates(
	packRoot: string,
	value: string,
): Promise<string[]> {
	const cut = value.indexOf(":");
	const namespace = cut < 0 ? "minecraft" : value.slice(0, cut);
	const path = cut < 0 ? value : value.slice(cut + 1);
	if (namespace === "" || path === "" || path.includes("..")) return [];
	const candidates = [
		join(packRoot, "assets", namespace, path),
		join(packRoot, "assets", namespace, `${path}.json`),
		join(packRoot, "assets", namespace, "models", path),
		join(packRoot, "assets", namespace, "models", `${path}.json`),
		join(packRoot, "assets", namespace, "textures", path),
		join(packRoot, "assets", namespace, "textures", `${path}.png`),
	];
	const found: string[] = [];
	for (const candidate of candidates) {
		if (await exactFileExists(packRoot, candidate)) found.push(candidate);
	}
	return found;
}

/** Every string leaf under a reference key, with its exact location path. */
function collectReferenceStrings(
	node: JsonNode,
	segments: readonly (string | number)[],
	output: Array<{ segments: readonly (string | number)[]; value: string }>,
	isReference: boolean,
): void {
	if (node.type === "string") {
		const last = segments[segments.length - 1];
		const byKey = typeof last === "string" && REFERENCE_KEYS.has(last);
		if ((isReference || byKey) && UPPERCASE_PATTERN.test(node.value)) {
			output.push({ segments, value: node.value });
		}
		return;
	}
	if (node.type === "array") {
		for (const [index, item] of node.items.entries()) {
			collectReferenceStrings(item, [...segments, index], output, isReference);
		}
		return;
	}
	if (node.type === "object") {
		for (const member of node.members) {
			if (member.key === "textures" && member.value.type === "object") {
				for (const texture of member.value.members) {
					if (
						texture.value.type === "string" &&
						texture.value.value.startsWith("#")
					) {
						continue;
					}
					collectReferenceStrings(
						texture.value,
						[...segments, "textures", texture.key],
						output,
						true,
					);
				}
				continue;
			}
			collectReferenceStrings(
				member.value,
				[...segments, member.key],
				output,
				false,
			);
		}
	}
}

function replaceString(
	node: JsonNode,
	segments: readonly (string | number)[],
	value: string,
): JsonNode {
	if (segments.length === 0) return stringNode(value);
	const [head, ...rest] = segments;
	if (typeof head === "number") {
		if (node.type !== "array") return node;
		const items = [...node.items];
		const child = items[head];
		if (child !== undefined) items[head] = replaceString(child, rest, value);
		return { type: "array", items };
	}
	if (node.type !== "object") return node;
	const members = node.members.map((member) =>
		member.key === head
			? { key: member.key, value: replaceString(member.value, rest, value) }
			: member,
	);
	return { type: "object", members };
}

function describeSegments(segments: readonly (string | number)[]): string {
	return segments.reduce<string>((text, segment) => {
		if (typeof segment === "number") return `${text}[${String(segment)}]`;
		return text === "" ? segment : `${text}.${segment}`;
	}, "");
}

/** Minimal root metadata for a pack that has none. */
function missingMetadata(
	packRoot: string,
	version: string | undefined,
): JsonNode {
	const description = basename(packRoot);
	const pack: JsonMember[] = [];
	pack.push({ key: "description", value: stringNode(description) });
	if (version === undefined) {
		fail("pack fix needs --minecraft-version when pack.mcmeta is missing.", {
			flag: "--minecraft-version",
		});
	}
	const format = releasePackFormat(version);
	if (format === undefined) {
		fail(`Unsupported --minecraft-version "${version}".`, { version });
	}
	const dotted = normalizePackFormat(format);
	const [majorText, minorText] = dotted.split(".");
	if (comparePackFormats(dotted, MODERN_METADATA_FORMAT) >= 0) {
		const range: JsonNode = {
			type: "array",
			items: [
				numberNode(Number(majorText)),
				numberNode(Number(minorText ?? "0")),
			],
		};
		pack.push({ key: "min_format", value: range });
		pack.push({ key: "max_format", value: range });
	} else {
		pack.push({ key: "pack_format", value: numberNode(Number(majorText)) });
	}
	return {
		type: "object",
		members: [{ key: "pack", value: { type: "object", members: pack } }],
	};
}

/**
 * Stage every safe repair without touching the disk. `--dry-run` runs exactly
 * this plan and stops, so the reported changes are the real changes.
 */
export async function planPackFix(
	request: PackFixRequest,
): Promise<PackFixPlan> {
	const root = await stat(request.packRoot).catch(() => undefined);
	if (root === undefined || !root.isDirectory()) {
		throw new McAssetError(
			"FILESYSTEM_ERROR",
			`Pack root is not a directory: ${request.packRoot}.`,
			{ path: request.packRoot },
		);
	}
	const categories = request.categories ?? DEFAULT_CATEGORIES;
	for (const category of categories) {
		if (
			category !== "metadata" &&
			category !== "naming" &&
			category !== "optimize"
		) {
			fail(`Unknown fix category "${String(category)}".`, { category });
		}
	}
	const writes: PlannedFix[] = [];
	const manualActions: PackFixManualAction[] = [];
	const manual = (path: string, reason: string, detail: string): void => {
		manualActions.push({ path, reason, detail });
	};

	if (categories.includes("metadata")) {
		const mcmeta = join(request.packRoot, "pack.mcmeta");
		if (!(await exists(mcmeta))) {
			const text = serializeJsonDocument(
				missingMetadata(request.packRoot, request.minecraftVersion),
			);
			writes.push({
				kind: "metadata",
				path: "pack.mcmeta",
				detail: "created missing pack.mcmeta",
				data: text,
			});
		} else {
			const text = await readFile(mcmeta, "utf8");
			try {
				parseJsonDocument(text);
			} catch {
				manual(
					"pack.mcmeta",
					"unreadable-metadata",
					"pack.mcmeta is not parseable; left untouched.",
				);
			}
		}
	}

	if (categories.includes("naming")) {
		for (const relative of await walkFiles(
			request.packRoot,
			"assets",
			".json",
		)) {
			let document: JsonNode;
			try {
				document = parseJsonDocument(
					await readFile(join(request.packRoot, relative), "utf8"),
				);
			} catch {
				manual(
					relative,
					"unreadable-json",
					"JSON is not parseable; left untouched.",
				);
				continue;
			}
			const references: Array<{
				segments: readonly (string | number)[];
				value: string;
			}> = [];
			collectReferenceStrings(document, [], references, false);
			let next = document;
			let changed = 0;
			for (const reference of references) {
				const normalized = reference.value.toLowerCase();
				if (normalized === reference.value) continue;
				if (
					(await targetCandidates(request.packRoot, reference.value)).length > 0
				) {
					continue;
				}
				const targets = await targetCandidates(request.packRoot, normalized);
				if (targets.length === 0) {
					manual(
						relative,
						"missing-lowercase-target",
						`${describeSegments(reference.segments)} names "${reference.value}" with no lowercase file; left untouched.`,
					);
					continue;
				}
				next = replaceString(next, reference.segments, normalized);
				changed += 1;
			}
			if (changed > 0) {
				writes.push({
					kind: "naming",
					path: relative,
					detail: `lowercased ${String(changed)} reference(s) to existing files`,
					data: serializeJsonDocument(next),
				});
			}
		}
	}

	if (categories.includes("optimize")) {
		const pngFiles = await walkFiles(request.packRoot, "assets", ".png");
		if (pngFiles.length > OPTIMIZE_DIR_LIMITS.maxPngFiles) {
			throw new McAssetError(
				"RESOURCE_LIMIT_EXCEEDED",
				`Too many PNG files for fix --optimize: ${String(pngFiles.length)}.`,
				{
					limit: OPTIMIZE_DIR_LIMITS.maxPngFiles,
					actual: pngFiles.length,
				},
			);
		}
		let totalBytes = 0;
		let totalPixels = 0;
		for (const relative of pngFiles) {
			const original = await readFile(join(request.packRoot, relative));
			totalBytes += original.byteLength;
			if (totalBytes > OPTIMIZE_DIR_LIMITS.maxTotalSourceBytes) {
				throw new McAssetError(
					"RESOURCE_LIMIT_EXCEEDED",
					"Total PNG bytes exceed the optimization budget.",
					{
						limit: OPTIMIZE_DIR_LIMITS.maxTotalSourceBytes,
						actual: totalBytes,
					},
				);
			}
			let decoded: ReturnType<typeof decodePng>;
			try {
				decoded = decodePng(original);
			} catch {
				manual(
					relative,
					"undecodable-png",
					"PNG cannot be decoded; left untouched.",
				);
				continue;
			}
			totalPixels += decoded.canvas.width * decoded.canvas.height;
			if (totalPixels > OPTIMIZE_DIR_LIMITS.maxTotalDecodedPixels) {
				throw new McAssetError(
					"RESOURCE_LIMIT_EXCEEDED",
					"Total decoded pixels exceed the optimization budget.",
					{
						limit: OPTIMIZE_DIR_LIMITS.maxTotalDecodedPixels,
						actual: totalPixels,
					},
				);
			}
			// A normalization note (gAMA, iCCP, 16-bit, palette) means the
			// canonical re-encode would drop information the file carried.
			if (decoded.warnings.length > 0) continue;
			const optimized = encodePng(decoded.canvas);
			if (optimized.byteLength >= original.byteLength) continue;
			writes.push({
				kind: "optimize",
				path: relative,
				detail: `re-encoded PNG from ${String(original.byteLength)} to ${String(optimized.byteLength)} bytes`,
				data: optimized,
			});
		}
	}

	writes.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
	manualActions.sort((a, b) =>
		a.path < b.path
			? -1
			: a.path > b.path
				? 1
				: a.reason < b.reason
					? -1
					: a.reason > b.reason
						? 1
						: 0,
	);
	return {
		packRoot: request.packRoot,
		categories,
		dryRun: request.dryRun === true,
		writes,
		manualActions,
	};
}

function fixReport(
	plan: PackFixPlan,
	written: readonly string[],
): PackFixReport {
	const encoder = new TextEncoder();
	return {
		command: "pack",
		mode: "fix",
		packRoot: plan.packRoot,
		categories: plan.categories,
		dryRun: plan.dryRun,
		changes: plan.writes.map((write) => ({
			kind: write.kind,
			path: write.path,
			detail: write.detail,
			bytes:
				typeof write.data === "string"
					? encoder.encode(write.data).byteLength
					: write.data.byteLength,
		})),
		manualActions: plan.manualActions,
		written,
	};
}

/** Apply the staged repairs atomically, each path written at most once. */
export async function executePackFix(
	plan: PackFixPlan,
): Promise<PackFixReport> {
	if (plan.dryRun) return fixReport(plan, []);
	const written: string[] = [];
	for (const write of plan.writes) {
		await atomicWriteFile(join(plan.packRoot, write.path), write.data, {
			force: true,
			mkdir: true,
		});
		written.push(write.path);
	}
	return fixReport(plan, written);
}
