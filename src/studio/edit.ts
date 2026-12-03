import { createHash, randomBytes } from "node:crypto";
import {
	lstat,
	open,
	readFile,
	realpath,
	rename,
	unlink,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import process from "node:process";
import { parseGridFile } from "../cli/grid.ts";
import { McAssetError } from "../core/errors.ts";
import {
	extractGuiScaling,
	nineSliceGeometryError,
	parseMcmetaText,
} from "../core/mcmeta.ts";
import { encodePng } from "../io/png.ts";
import { parseMcpx } from "../mcpx/index.ts";
import { serializeCanvasMcpx } from "../sdk/pipeline.ts";
import { isInside, resolveInsideRoot, StudioHttpError } from "./paths.ts";
import { applyEditSteps, parseEditSteps } from "./steps.ts";

export function sha256Hex(bytes: Uint8Array | string): string {
	return createHash("sha256").update(bytes).digest("hex");
}

function engineError(error: unknown): never {
	if (error instanceof McAssetError) {
		throw new StudioHttpError(
			422,
			error.code,
			error.message.replace(/^\[[A-Z_]+\] /, ""),
		);
	}
	throw error;
}

function conflict(currentHash: string): StudioHttpError {
	const error = new StudioHttpError(
		409,
		"CONFLICT",
		"The file changed on disk since it was loaded; reload before writing.",
	);
	(error as StudioHttpError & { currentHash?: string }).currentHash =
		currentHash;
	return error;
}

/**
 * Write `data` next to `target` under a fresh exclusive temp name, then
 * rename over the target, so readers see either the old or the new bytes.
 * The target must not be a symbolic link.
 */
export async function atomicReplace(
	target: string,
	data: string | Uint8Array,
): Promise<void> {
	try {
		const info = await lstat(target);
		if (info.isSymbolicLink() || !info.isFile()) {
			throw new StudioHttpError(
				403,
				"PATH_OUTSIDE_ROOT",
				"Refusing to replace a symbolic link or special file.",
			);
		}
	} catch (error) {
		if (error instanceof StudioHttpError) throw error;
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
	const temp = join(
		dirname(target),
		`.${basename(target)}.studio-${process.pid}-${randomBytes(6).toString("hex")}.tmp`,
	);
	const handle = await open(temp, "wx");
	try {
		await handle.writeFile(data);
		await handle.sync();
	} finally {
		await handle.close();
	}
	try {
		await rename(temp, target);
	} catch (error) {
		await unlink(temp).catch(() => {});
		throw error;
	}
}

/**
 * `.grid` is the palette section plus the grid section of the canonical
 * `.mcpx` serialization of a single-layer canvas without regions.
 */
export function gridTextFromMcpx(mcpx: string): string {
	const lines = mcpx.split("\n");
	const take = (start: number): string[] => {
		const block: string[] = [];
		for (let index = start; index < lines.length; index += 1) {
			const line = lines[index] ?? "";
			if (index > start && (line.startsWith("[") || line.trim() === "")) break;
			block.push(line);
		}
		return block;
	};
	const paletteAt = lines.indexOf("[palette]");
	const gridAt = lines.findIndex(
		(line) => line === "[grid]" || line === "[grid tokens]",
	);
	if (paletteAt < 0 || gridAt < 0) {
		throw new StudioHttpError(
			500,
			"INTERNAL_ERROR",
			"Unexpected .mcpx layout.",
		);
	}
	const palette = take(paletteAt).map((line) =>
		line === ". = #00000000" ? ". = transparent" : line,
	);
	return `${palette.join("\n")}\n\n${take(gridAt).join("\n")}\n`;
}

export interface SourceEditRequest {
	readonly path: string;
	readonly baseHash: string;
	readonly steps: unknown;
	readonly writePng?: boolean | undefined;
}

export interface SourceEditResult {
	readonly path: string;
	readonly hash: string;
	readonly operations: number;
	readonly png?: string | undefined;
}

function sourceKind(rel: string): "mcpx" | "grid" {
	const lower = rel.toLowerCase();
	if (lower.endsWith(".mcpx")) return "mcpx";
	if (lower.endsWith(".grid")) return "grid";
	throw new StudioHttpError(
		400,
		"NOT_EDITABLE",
		"Only .mcpx and .grid sources can be edited.",
	);
}

function requireHash(value: unknown): string {
	if (typeof value !== "string" || !/^[0-9a-f]{64}$/.test(value)) {
		throw new StudioHttpError(
			400,
			"BAD_REQUEST",
			"baseHash must be a sha256 hex digest.",
		);
	}
	return value;
}

async function pngTargetFor(
	root: string,
	rel: string,
): Promise<{ rel: string; absolute: string }> {
	const pngRel = rel.replace(/\.(mcpx|grid)$/i, ".png");
	const source = await resolveInsideRoot(root, rel);
	const parent = await realpath(dirname(source.absolute));
	if (!isInside(root, parent)) {
		throw new StudioHttpError(
			403,
			"PATH_OUTSIDE_ROOT",
			"PNG target escapes the root.",
		);
	}
	return { rel: pngRel, absolute: join(parent, basename(pngRel)) };
}

/**
 * Apply edit steps to a `.mcpx` / `.grid` source through the core batch
 * engine and atomically replace the file. `baseHash` is the sha256 of the
 * bytes the client edited; any other content on disk (an agent or editor
 * wrote meanwhile) is a 409 and nothing is written.
 */
export async function performSourceEdit(
	root: string,
	request: SourceEditRequest,
): Promise<SourceEditResult> {
	const baseHash = requireHash(request.baseHash);
	const target = await resolveInsideRoot(root, request.path);
	const kind = sourceKind(target.rel);
	const steps = (() => {
		try {
			return parseEditSteps(request.steps);
		} catch (error) {
			return engineError(error);
		}
	})();
	const before = new Uint8Array(await readFile(target.absolute));
	const beforeHash = sha256Hex(before);
	if (beforeHash !== baseHash) throw conflict(beforeHash);
	const text = new TextDecoder().decode(before);
	let output: string;
	let operations = 0;
	let pngBytes: Uint8Array | undefined;
	try {
		const canvas = kind === "grid" ? parseGridFile(text) : parseMcpx(text);
		operations = applyEditSteps(canvas, steps).operations;
		if (
			kind === "grid" &&
			(canvas.layers.length !== 1 || canvas.regions.length > 0)
		) {
			throw new McAssetError(
				"INVALID_ARGUMENT",
				"A .grid source must stay a single layer without regions.",
			);
		}
		const mcpx = serializeCanvasMcpx(canvas);
		output =
			kind === "grid"
				? gridTextFromMcpx(mcpx)
				: `${mcpx.replace(/\n*$/, "")}\n`;
		if (request.writePng === true) pngBytes = encodePng(canvas);
	} catch (error) {
		return engineError(error);
	}
	const pngTarget =
		pngBytes === undefined ? undefined : await pngTargetFor(root, target.rel);
	// Re-check right before the rename so a write that landed while the
	// engine ran is never overwritten.
	const latest = sha256Hex(new Uint8Array(await readFile(target.absolute)));
	if (latest !== baseHash) throw conflict(latest);
	await atomicReplace(target.absolute, output);
	if (pngTarget !== undefined && pngBytes !== undefined) {
		await atomicReplace(pngTarget.absolute, pngBytes);
	}
	return {
		path: target.rel,
		hash: sha256Hex(output),
		operations,
		...(pngTarget === undefined ? {} : { png: pngTarget.rel }),
	};
}

export interface BorderEditRequest {
	readonly path: string;
	readonly baseHash: string;
	readonly border: unknown;
}

function parseBorder(value: unknown): {
	left: number;
	top: number;
	right: number;
	bottom: number;
} {
	const record =
		typeof value === "object" && value !== null
			? (value as Record<string, unknown>)
			: {};
	const out = { left: 0, top: 0, right: 0, bottom: 0 };
	for (const side of ["left", "top", "right", "bottom"] as const) {
		const n = record[side];
		if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > 4096) {
			throw new StudioHttpError(
				400,
				"BAD_REQUEST",
				`border.${side} must be a non-negative integer.`,
			);
		}
		out[side] = n;
	}
	return out;
}

/**
 * Rewrite `gui.scaling.border` of a nine-slice `.mcmeta`, keeping every
 * other field, with the same hash check and atomic replace as sources.
 */
export async function performBorderEdit(
	root: string,
	request: BorderEditRequest,
): Promise<{ path: string; hash: string }> {
	const baseHash = requireHash(request.baseHash);
	const target = await resolveInsideRoot(root, request.path);
	if (!target.rel.toLowerCase().endsWith(".mcmeta")) {
		throw new StudioHttpError(
			400,
			"NOT_EDITABLE",
			"Only .mcmeta files carry GUI borders.",
		);
	}
	const border = parseBorder(request.border);
	const before = new Uint8Array(await readFile(target.absolute));
	const beforeHash = sha256Hex(before);
	if (beforeHash !== baseHash) throw conflict(beforeHash);
	const text = new TextDecoder().decode(before);
	let output: string;
	try {
		const document = parseMcmetaText(text, target.rel) as Record<
			string,
			unknown
		>;
		const scaling = extractGuiScaling(document);
		if (scaling.kind !== "nine_slice") {
			throw new McAssetError(
				"INVALID_MCMETA",
				"gui.scaling is not nine_slice.",
			);
		}
		const overflow = nineSliceGeometryError(
			scaling.width,
			scaling.height,
			border,
		);
		if (overflow !== undefined)
			throw new McAssetError("INVALID_MCMETA", overflow);
		const gui = document.gui as Record<string, unknown>;
		const raw = gui.scaling as Record<string, unknown>;
		gui.scaling = { ...raw, border };
		const indented = /\n[ \t]+"/.test(text);
		output = `${indented ? JSON.stringify(document, null, 2) : JSON.stringify(document)}${text.endsWith("\n") ? "\n" : ""}`;
	} catch (error) {
		return engineError(error);
	}
	const latest = sha256Hex(new Uint8Array(await readFile(target.absolute)));
	if (latest !== baseHash) throw conflict(latest);
	await atomicReplace(target.absolute, output);
	return { path: target.rel, hash: sha256Hex(output) };
}
