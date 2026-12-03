import type { Dirent } from "node:fs";
import { lstat, readdir, readFile, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { atomicWriteFile } from "../cli/filesystem.ts";
import { McAssetError } from "../core/errors.ts";
import {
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
 * Cross-version resource-pack migration. The planner reads the whole pack
 * first and fixes every byte before the first write, so `--dry-run` and a real
 * run describe the same changes. Only rules backed by the version facts in
 * `src/profiles/versions.ts` are applied automatically; anything that needs a
 * judgement call is reported as a manual action and left untouched.
 */

/** First resource-pack format whose client reads `items/` definitions. */
const ITEM_DEFINITIONS_FORMAT = "46.0";

/** First resource-pack format using `min_format` / `max_format` in pack.mcmeta. */
const MODERN_METADATA_FORMAT = "65.0";

/** First resource-pack format whose equipment definitions live in `equipment/`. */
const EQUIPMENT_DIRECTORY_FORMAT = "46.0";

/** First resource-pack format with the relocated trim palette root. */
const TRIM_PALETTE_FORMAT = "97.1";

/**
 * Asset directories with a documented meaning in at least one supported
 * release. A directory outside this set is a third-party extension and is
 * reported rather than guessed at.
 */
const KNOWN_ASSET_DIRECTORIES: ReadonlySet<string> = new Set([
	"atlases",
	"blockstates",
	"equipment",
	"entity",
	"font",
	"fonts",
	"items",
	"lang",
	"models",
	"particles",
	"post_effect",
	"sounds",
	"textures",
	"trim",
	"waypoint_style",
]);

const RESOURCE_LOCATION_PATTERN = /^(?:[a-z0-9_.-]+:)?[a-z0-9/._-]+$/;

export interface PackMigrateRequest {
	/** Directory holding pack.mcmeta and assets/. */
	readonly packRoot: string;
	/** Exact release version the pack currently targets; inferred when absent. */
	readonly fromVersion?: string | undefined;
	/** Exact release version to migrate to. */
	readonly toVersion: string;
	/** Plan only, write nothing. */
	readonly dryRun?: boolean | undefined;
}

export type PackMigrationChangeKind =
	| "mcmeta"
	| "item-definition"
	| "model-cleanup"
	| "equipment-move";

export interface PackMigrationChange {
	readonly kind: PackMigrationChangeKind;
	/** Pack-relative path that receives `text`. */
	readonly path: string;
	/** Pack-relative source of a move, when the change vacates a path. */
	readonly from?: string | undefined;
	readonly detail: string;
	readonly text: string;
}

export interface PackMigrationManualAction {
	readonly path: string;
	readonly reason: string;
	readonly detail: string;
}

export interface PackMigrationPlan {
	readonly packRoot: string;
	readonly fromVersion: string | undefined;
	readonly toVersion: string;
	readonly fromPackFormat: string;
	readonly toPackFormat: string;
	readonly dryRun: boolean;
	readonly changes: readonly PackMigrationChange[];
	readonly removals: readonly string[];
	readonly manualActions: readonly PackMigrationManualAction[];
}

export interface PackMigrationReportChange {
	readonly kind: PackMigrationChangeKind;
	readonly path: string;
	readonly detail: string;
	readonly bytes: number;
}

export interface PackMigrationReport {
	readonly command: "pack";
	readonly mode: "migrate";
	readonly packRoot: string;
	readonly fromVersion: string | undefined;
	readonly toVersion: string;
	readonly fromPackFormat: string;
	readonly toPackFormat: string;
	readonly dryRun: boolean;
	readonly changes: readonly PackMigrationReportChange[];
	readonly removals: readonly string[];
	readonly manualActions: readonly PackMigrationManualAction[];
	readonly written: readonly string[];
	readonly removed: readonly string[];
}

function fail(message: string, details: Record<string, unknown>): never {
	throw new McAssetError("INVALID_ARGUMENT", message, details);
}

function isRecord(
	node: JsonNode | undefined,
): node is Extract<JsonNode, { type: "object" }> {
	return node?.type === "object";
}

function memberValue(
	node: JsonNode | undefined,
	key: string,
): JsonNode | undefined {
	return isRecord(node)
		? node.members.find((entry) => entry.key === key)?.value
		: undefined;
}

function numberNode(value: number): JsonNode {
	return { type: "number", raw: String(value), value };
}

function stringNode(value: string): JsonNode {
	return { type: "string", value };
}

/** A 1.21.4+ item model node rendering one model resource location. */
function modelNode(location: string): JsonNode {
	return {
		type: "object",
		members: [
			{ key: "type", value: stringNode("minecraft:model") },
			{ key: "model", value: stringNode(location) },
		],
	};
}

function withMember(
	node: Extract<JsonNode, { type: "object" }>,
	key: string,
	value: JsonNode | undefined,
): Extract<JsonNode, { type: "object" }> {
	if (value === undefined) {
		return {
			type: "object",
			members: node.members.filter((entry) => entry.key !== key),
		};
	}
	let replaced = false;
	const members: { key: string; value: JsonNode }[] = [];
	for (const entry of node.members) {
		if (entry.key !== key) {
			members.push(entry);
			continue;
		}
		if (!replaced) {
			members.push({ key, value });
			replaced = true;
		}
	}
	if (!replaced) members.push({ key, value });
	return { type: "object", members };
}

/**
 * Replace pack format fields while keeping original member order. When
 * switching between `pack_format` and `min_format`/`max_format`, new fields
 * take the slot of the first removed format field instead of moving to the end.
 */
function replaceMembersInOrder(
	node: Extract<JsonNode, { type: "object" }>,
	removeKeys: readonly string[],
	replacements: ReadonlyArray<{
		readonly key: string;
		readonly value: JsonNode;
	}>,
): Extract<JsonNode, { type: "object" }> {
	const removeSet = new Set(removeKeys);
	const replaceMap = new Map(
		replacements.map((entry) => [entry.key, entry.value]),
	);
	const presentTargets = new Set(
		node.members.map((entry) => entry.key).filter((key) => replaceMap.has(key)),
	);
	const pending = replacements.filter(
		(entry) => !presentTargets.has(entry.key),
	);
	let insertedPending = false;
	const members: { key: string; value: JsonNode }[] = [];
	for (const entry of node.members) {
		if (removeSet.has(entry.key)) {
			if (presentTargets.size === 0 && !insertedPending) {
				members.push(...pending);
				insertedPending = true;
			}
			continue;
		}
		const updated = replaceMap.get(entry.key);
		if (updated !== undefined) {
			members.push({ key: entry.key, value: updated });
			presentTargets.delete(entry.key);
			if (presentTargets.size === 0 && !insertedPending) {
				members.push(...pending);
				insertedPending = true;
			}
			continue;
		}
		members.push(entry);
	}
	if (!insertedPending) members.push(...pending);
	return { type: "object", members };
}

function formatFromNumber(node: JsonNode | undefined): string | undefined {
	if (node === undefined) return undefined;
	if (node.type === "number" && Number.isInteger(node.value)) {
		return normalizePackFormat(String(node.value));
	}
	if (node.type === "array" && node.items.length > 0) {
		const [major, minor] = node.items;
		if (
			major?.type !== "number" ||
			!Number.isInteger(major.value) ||
			(minor !== undefined &&
				(minor.type !== "number" || !Number.isInteger(minor.value)))
		) {
			return undefined;
		}
		return normalizePackFormat(
			minor === undefined
				? String(major.value)
				: `${String(major.value)}.${String(minor.value)}`,
		);
	}
	return undefined;
}

/** Dotted format the existing pack.mcmeta declares, newest field first. */
function declaredPackFormat(node: JsonNode): string | undefined {
	const pack = memberValue(node, "pack");
	for (const key of ["max_format", "min_format", "pack_format"]) {
		const format = formatFromNumber(memberValue(pack, key));
		if (format !== undefined) return format;
	}
	return undefined;
}

/** Rewrite only the format fields; every unknown field and number stays. */
function retargetMetadata(
	node: JsonNode,
	toPackFormat: string,
): JsonNode | undefined {
	if (!isRecord(node)) return undefined;
	const pack = memberValue(node, "pack");
	if (!isRecord(pack)) return undefined;
	if (comparePackFormats(toPackFormat, MODERN_METADATA_FORMAT) >= 0) {
		const [majorText, minorText] = toPackFormat.split(".");
		const range: JsonNode = {
			type: "array",
			items: [
				numberNode(Number(majorText)),
				numberNode(Number(minorText ?? "0")),
			],
		};
		const next = replaceMembersInOrder(
			pack,
			["pack_format", "supported_formats"],
			[
				{ key: "min_format", value: range },
				{ key: "max_format", value: range },
			],
		);
		return withMember(node, "pack", next);
	}
	const next = replaceMembersInOrder(
		pack,
		["min_format", "max_format"],
		[
			{
				key: "pack_format",
				value: numberNode(Number(toPackFormat.split(".")[0])),
			},
		],
	);
	return withMember(node, "pack", next);
}

async function walkJsonFiles(
	root: string,
	relativeDir: string,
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
		compareCodeUnits(String(a.name), String(b.name)),
	)) {
		const relative =
			relativeDir === ""
				? String(entry.name)
				: `${relativeDir}/${String(entry.name)}`;
		if (entry.isSymbolicLink()) continue;
		if (entry.isDirectory()) {
			output.push(...(await walkJsonFiles(root, relative)));
		} else if (entry.isFile() && entry.name.endsWith(".json")) {
			output.push(relative);
		}
	}
	return output;
}

async function fileExists(path: string): Promise<boolean> {
	try {
		const info = await lstat(path);
		return info.isFile() || info.isDirectory();
	} catch {
		return false;
	}
}

interface JsonSource {
	readonly text: string;
	readonly document: JsonNode | undefined;
}

/** Read one pack file; a damaged or missing file is reported, never fatal. */
async function readJsonSource(
	root: string,
	relative: string,
	parse: boolean,
): Promise<JsonSource | undefined> {
	try {
		const text = await readFile(join(root, relative), "utf8");
		return { text, document: parse ? parseJsonDocument(text) : undefined };
	} catch {
		return undefined;
	}
}

function releaseOrFail(version: string, flag: string): string {
	const format = releasePackFormat(version);
	if (format === undefined) {
		fail(`Unsupported ${flag} "${version}".`, { version, flag });
	}
	return format;
}

type OverrideEntryResult =
	| {
			readonly ok: true;
			readonly threshold: number;
			readonly entry: JsonNode;
	  }
	| { readonly ok: false; readonly reason: string };

/** Convert one legacy override predicate into one range_dispatch entry. */
function overrideEntry(entry: JsonNode): OverrideEntryResult {
	if (!isRecord(entry)) {
		return { ok: false, reason: "entry is not an object" };
	}
	const predicate = memberValue(entry, "predicate");
	const model = memberValue(entry, "model");
	if (!isRecord(predicate) || predicate.members.length !== 1) {
		return {
			ok: false,
			reason: "predicate is not one custom_model_data field",
		};
	}
	const only = predicate.members[0];
	if (only === undefined || only.key !== "custom_model_data") {
		return {
			ok: false,
			reason: "predicate names a field other than custom_model_data",
		};
	}
	const raw = only.value;
	if (
		raw.type !== "number" ||
		!Number.isSafeInteger(raw.value) ||
		raw.value < 0
	) {
		return {
			ok: false,
			reason: "custom_model_data is not a non-negative integer",
		};
	}
	if (
		model?.type !== "string" ||
		!RESOURCE_LOCATION_PATTERN.test(model.value)
	) {
		return { ok: false, reason: "model is not a valid resource location" };
	}
	return {
		ok: true,
		threshold: raw.value,
		entry: {
			type: "object",
			members: [
				{ key: "threshold", value: numberNode(raw.value) },
				{ key: "model", value: modelNode(model.value) },
			],
		},
	};
}

/**
 * Build the complete migration plan without writing anything. A refusal is
 * reported before any byte is staged, and every conversion that cannot be
 * proved safe becomes a manual action.
 */
export async function planPackMigration(
	request: PackMigrateRequest,
): Promise<PackMigrationPlan> {
	const root = await stat(request.packRoot).catch(() => undefined);
	if (root === undefined || !root.isDirectory()) {
		throw new McAssetError(
			"FILESYSTEM_ERROR",
			`Pack root is not a directory: ${request.packRoot}.`,
			{ path: request.packRoot },
		);
	}
	const toPackFormat = normalizePackFormat(
		releaseOrFail(request.toVersion, "--to-version"),
	);
	const mcmetaPath = join(request.packRoot, "pack.mcmeta");
	let metadataText: string | undefined;
	let metadataNode: JsonNode | undefined;
	try {
		metadataText = await readFile(mcmetaPath, "utf8");
		metadataNode = parseJsonDocument(metadataText);
	} catch (error) {
		if ((error as { code?: unknown }).code !== "ENOENT") {
			throw new McAssetError(
				"PACK_MCMETA_INVALID",
				`Cannot parse pack.mcmeta: ${mcmetaPath}.`,
				{ path: mcmetaPath },
			);
		}
	}
	const inferredFormat =
		metadataNode === undefined ? undefined : declaredPackFormat(metadataNode);
	const fromPackFormat =
		request.fromVersion === undefined
			? inferredFormat
			: normalizePackFormat(
					releaseOrFail(request.fromVersion, "--from-version"),
				);
	if (fromPackFormat === undefined) {
		fail(
			"pack migrate needs --from-version when pack.mcmeta declares no format.",
			{
				flag: "--from-version",
			},
		);
	}
	if (comparePackFormats(fromPackFormat, toPackFormat) > 0) {
		fail(
			`pack migrate does not downgrade ${fromPackFormat} to ${toPackFormat}.`,
			{
				fromPackFormat,
				toPackFormat,
			},
		);
	}

	const changes: PackMigrationChange[] = [];
	const manualActions: PackMigrationManualAction[] = [];
	const removals: string[] = [];
	const manual = (path: string, reason: string, detail: string): void => {
		manualActions.push({ path, reason, detail });
	};

	if (metadataNode !== undefined && metadataText !== undefined) {
		const next = retargetMetadata(metadataNode, toPackFormat);
		if (next === undefined) {
			manual(
				"pack.mcmeta",
				"no-pack-section",
				"pack.mcmeta has no pack section; left untouched.",
			);
		} else {
			const text = serializeJsonDocument(next);
			if (text !== metadataText) {
				changes.push({
					kind: "mcmeta",
					path: "pack.mcmeta",
					detail: `retargeted pack format from ${fromPackFormat} to ${toPackFormat}`,
					text,
				});
			}
		}
	}

	const crossingItems =
		comparePackFormats(fromPackFormat, ITEM_DEFINITIONS_FORMAT) < 0 &&
		comparePackFormats(toPackFormat, ITEM_DEFINITIONS_FORMAT) >= 0;
	const crossingEquipment =
		comparePackFormats(fromPackFormat, EQUIPMENT_DIRECTORY_FORMAT) < 0 &&
		comparePackFormats(toPackFormat, EQUIPMENT_DIRECTORY_FORMAT) >= 0;
	const crossingTrim =
		comparePackFormats(fromPackFormat, TRIM_PALETTE_FORMAT) < 0 &&
		comparePackFormats(toPackFormat, TRIM_PALETTE_FORMAT) >= 0;

	if (crossingItems || crossingEquipment || crossingTrim) {
		const files = await walkJsonFiles(request.packRoot, "assets");
		for (const relative of files) {
			const itemMatch = /^assets\/([^/]+)\/models\/(.+\.json)$/.exec(relative);
			const equipmentMatch =
				/^assets\/([^/]+)\/models\/equipment\/(.+\.json)$/.exec(relative);
			const trimTarget =
				crossingTrim && /^assets\/[^/]+\/equipment\/.+\.json$/.test(relative);
			const parseNeeded = crossingItems && itemMatch !== null;
			const needsText =
				parseNeeded ||
				(crossingEquipment && equipmentMatch !== null) ||
				trimTarget;
			let source: JsonSource | undefined;
			if (needsText) {
				source = await readJsonSource(request.packRoot, relative, parseNeeded);
				if (source === undefined) {
					manual(
						relative,
						"unreadable-json",
						"JSON is not parseable; left untouched.",
					);
					continue;
				}
			}

			if (crossingItems && itemMatch !== null && source !== undefined) {
				const [, namespace, tail] = itemMatch;
				if (tail.startsWith("item/")) {
					const doc = source.document;
					if (!isRecord(doc)) continue;
					const idPath = tail.slice(5);
					const target = `assets/${namespace}/items/${idPath}`;
					const overrides = memberValue(doc, "overrides");
					if (overrides !== undefined) {
						if (overrides.type !== "array" || overrides.items.length === 0) {
							manual(
								relative,
								"unexpected-overrides",
								"overrides is not a non-empty array; left untouched.",
							);
						} else if (await fileExists(join(request.packRoot, target))) {
							manual(
								target,
								"definition-exists",
								`An item definition already exists; merge the overrides from ${relative} by hand.`,
							);
						} else {
							const entries = new Map<number, JsonNode>();
							const reasons: string[] = [];
							for (const [index, entry] of overrides.items.entries()) {
								const converted = overrideEntry(entry);
								if (!converted.ok) {
									reasons.push(
										`overrides[${String(index)}]: ${converted.reason}`,
									);
								} else {
									// Later entries win for a repeated custom_model_data value.
									entries.set(converted.threshold, converted.entry);
								}
							}
							if (reasons.length > 0) {
								manual(relative, "unconvertible-overrides", reasons.join("; "));
							} else {
								const fallback = `${namespace}:${tail.slice(0, -5)}`;
								const definition: JsonNode = {
									type: "object",
									members: [
										{
											key: "model",
											value: {
												type: "object",
												members: [
													{
														key: "type",
														value: stringNode("minecraft:range_dispatch"),
													},
													{
														key: "property",
														value: stringNode("minecraft:custom_model_data"),
													},
													{
														key: "entries",
														value: {
															type: "array",
															items: [...entries.entries()]
																.sort((a, b) =>
																	a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0,
																)
																.map(([, entry]) => entry),
														},
													},
													{ key: "fallback", value: modelNode(fallback) },
												],
											},
										},
									],
								};
								changes.push({
									kind: "item-definition",
									path: target,
									detail: `converted ${String(entries.size)} custom_model_data override(s) from ${relative}`,
									text: serializeJsonDocument(definition),
								});
								const cleaned = serializeJsonDocument({
									type: "object",
									members: doc.members.filter(
										(entry) => entry.key !== "overrides",
									),
								});
								if (cleaned !== source.text) {
									changes.push({
										kind: "model-cleanup",
										path: relative,
										detail:
											"removed overrides migrated to an items/ definition",
										text: cleaned,
									});
								}
							}
						}
					}
				} else if (memberValue(source.document, "overrides") !== undefined) {
					manual(
						relative,
						"overrides-outside-item-model",
						"overrides on a non-item model need a manual item definition; left untouched.",
					);
				}
			}
			if (
				crossingEquipment &&
				equipmentMatch !== null &&
				source !== undefined
			) {
				const [, namespace, leaf] = equipmentMatch;
				const target = `assets/${namespace}/equipment/${leaf}`;
				if (await fileExists(join(request.packRoot, target))) {
					manual(
						target,
						"definition-exists",
						`An equipment definition already exists; merge ${relative} by hand.`,
					);
				} else {
					changes.push({
						kind: "equipment-move",
						path: target,
						from: relative,
						detail: `moved equipment definition from ${relative}`,
						text: source.text,
					});
					removals.push(relative);
				}
			}
			if (trimTarget && source !== undefined) {
				if (source.text.includes("trim_overrides")) {
					manual(
						relative,
						"trim-overrides",
						"Trim overrides need the 97.1 texture relocation reviewed by hand.",
					);
				}
			}
		}
	}

	const assetRoot = join(request.packRoot, "assets");
	const namespaces: string[] = [];
	try {
		for (const entry of await readdir(assetRoot, {
			withFileTypes: true,
			encoding: "utf8",
		})) {
			if (entry.isDirectory()) namespaces.push(String(entry.name));
		}
	} catch {
		namespaces.length = 0;
	}
	for (const namespace of namespaces.sort(compareCodeUnits)) {
		const namespaceRoot = join(assetRoot, namespace);
		let directories: string[] = [];
		try {
			for (const entry of await readdir(namespaceRoot, {
				withFileTypes: true,
				encoding: "utf8",
			})) {
				if (entry.isDirectory()) directories.push(String(entry.name));
			}
		} catch {
			directories = [];
		}
		for (const directory of directories.sort(compareCodeUnits)) {
			const relative = `assets/${namespace}/${directory}`;
			if (directory === "shaders") {
				manual(
					relative,
					"custom-shader",
					"Custom shaders are outside automatic migration; review by hand.",
				);
			} else if (!KNOWN_ASSET_DIRECTORIES.has(directory)) {
				manual(
					relative,
					"third-party-extension",
					"Unrecognised asset directory; review by hand.",
				);
			} else if (
				crossingTrim &&
				directory === "textures" &&
				(await fileExists(
					join(namespaceRoot, directory, "trim", "color_palettes"),
				))
			) {
				manual(
					relative,
					"trim-palette-location",
					"Trim palette textures move under textures/palettes/trim/ from 97.1; relocate by hand.",
				);
			}
		}
	}

	changes.sort(
		(a, b) =>
			compareCodeUnits(a.path, b.path) || compareCodeUnits(a.kind, b.kind),
	);
	removals.sort(compareCodeUnits);
	manualActions.sort(
		(a, b) =>
			compareCodeUnits(a.path, b.path) || compareCodeUnits(a.reason, b.reason),
	);
	return {
		packRoot: request.packRoot,
		fromVersion: request.fromVersion,
		toVersion: request.toVersion,
		fromPackFormat,
		toPackFormat,
		dryRun: request.dryRun === true,
		changes,
		removals,
		manualActions,
	};
}

function migrationReport(
	plan: PackMigrationPlan,
	written: readonly string[],
	removed: readonly string[],
): PackMigrationReport {
	const encoder = new TextEncoder();
	return {
		command: "pack",
		mode: "migrate",
		packRoot: plan.packRoot,
		fromVersion: plan.fromVersion,
		toVersion: plan.toVersion,
		fromPackFormat: plan.fromPackFormat,
		toPackFormat: plan.toPackFormat,
		dryRun: plan.dryRun,
		changes: plan.changes.map((change) => ({
			kind: change.kind,
			path: change.path,
			detail: change.detail,
			bytes: encoder.encode(change.text).byteLength,
		})),
		removals: plan.removals,
		manualActions: plan.manualActions,
		written,
		removed,
	};
}

/** Apply a planned migration with one atomic write per changed file. */
export async function executePackMigration(
	plan: PackMigrationPlan,
): Promise<PackMigrationReport> {
	if (plan.dryRun) return migrationReport(plan, [], []);
	const written: string[] = [];
	for (const change of plan.changes) {
		await atomicWriteFile(join(plan.packRoot, change.path), change.text, {
			force: true,
			mkdir: true,
		});
		written.push(change.path);
	}
	const removed: string[] = [];
	for (const relative of plan.removals) {
		try {
			await unlink(join(plan.packRoot, relative));
			removed.push(relative);
		} catch (error) {
			if ((error as { code?: unknown }).code !== "ENOENT") {
				throw new McAssetError(
					"FILESYSTEM_ERROR",
					`Cannot remove migrated source: ${relative}.`,
					{ path: relative },
				);
			}
		}
	}
	return migrationReport(plan, written, removed);
}
