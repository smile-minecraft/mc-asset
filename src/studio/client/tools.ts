/**
 * DOM-free logic behind the studio pixel tools: the batch operations each
 * tool stages (with mirror copies), the shared undo/redo/jump history, the
 * recent-colour list, and the agent hand-off batch. The editor wires these
 * to pointer events; tests drive them directly.
 */
import { addLayer, createCanvas } from "../../core/canvas.ts";
import { drawLine } from "../../core/ops.ts";
import type { PixelCanvas } from "../../sdk/browser.ts";
import {
	applyEditSteps,
	cloneCanvas,
	type EditStep,
	paletteRecolorOperations,
} from "../steps.ts";
import type { IconName } from "./icons.ts";

export type Tool =
	| "brush"
	| "eraser"
	| "fill"
	| "line"
	| "rect"
	| "picker"
	| "select";

export interface ToolInfo {
	readonly tool: Tool;
	readonly label: string;
	/** Single-key shortcut (lower case); listed in `SHORTCUTS` under `label`. */
	readonly key: string;
	readonly icon: IconName;
}

export const EDITOR_TOOLS: readonly ToolInfo[] = [
	{ tool: "brush", label: "Brush", key: "b", icon: "brush" },
	{ tool: "eraser", label: "Eraser", key: "e", icon: "eraser" },
	{ tool: "fill", label: "Flood fill", key: "f", icon: "fill" },
	{ tool: "line", label: "Line", key: "l", icon: "line" },
	{ tool: "rect", label: "Rectangle", key: "r", icon: "rect" },
	{ tool: "picker", label: "Color picker", key: "i", icon: "picker" },
	{ tool: "select", label: "Rectangle selection", key: "m", icon: "select" },
];

export type Point = readonly [number, number];

export interface Rect {
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
}

export interface Mirror {
	readonly horizontal: boolean;
	readonly vertical: boolean;
}

export const NO_MIRROR: Mirror = { horizontal: false, vertical: false };

/** Where tool operations land: canvas size (for mirroring) and target layer. */
export interface ToolTarget {
	readonly width: number;
	readonly height: number;
	/** Set only for multi-layer canvases; single-layer batches use the default. */
	readonly layerId?: string | undefined;
	readonly mirror?: Mirror | undefined;
}

/** The smallest rectangle holding both corners (inclusive). */
export function rectOf(a: Point, b: Point): Rect {
	const x = a[0] < b[0] ? a[0] : b[0];
	const y = a[1] < b[1] ? a[1] : b[1];
	return {
		x,
		y,
		width: (a[0] < b[0] ? b[0] - a[0] : a[0] - b[0]) + 1,
		height: (a[1] < b[1] ? b[1] - a[1] : a[1] - b[1]) + 1,
	};
}

type Flip = { readonly x: boolean; readonly y: boolean };

/** The original plus every mirror copy the mode asks for (H, V, and both → 4). */
function flips(mirror: Mirror | undefined): Flip[] {
	const out: Flip[] = [{ x: false, y: false }];
	if (mirror?.horizontal === true) out.push({ x: true, y: false });
	if (mirror?.vertical === true) out.push({ x: false, y: true });
	if (mirror?.horizontal === true && mirror.vertical === true)
		out.push({ x: true, y: true });
	return out;
}

function flipPoint(point: Point, flip: Flip, target: ToolTarget): Point {
	return [
		flip.x ? target.width - 1 - point[0] : point[0],
		flip.y ? target.height - 1 - point[1] : point[1],
	];
}

function flipRect(rect: Rect, flip: Flip, target: ToolTarget): Rect {
	return {
		x: flip.x ? target.width - rect.x - rect.width : rect.x,
		y: flip.y ? target.height - rect.y - rect.height : rect.y,
		width: rect.width,
		height: rect.height,
	};
}

/** Drop exact duplicates (a stroke on the mirror axis maps onto itself). */
function unique(operations: Record<string, unknown>[]): unknown[] {
	const seen = new Set<string>();
	return operations.filter((operation) => {
		const key = JSON.stringify(operation);
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});
}

function layerOf(target: ToolTarget): { layerId?: string } {
	return target.layerId === undefined ? {} : { layerId: target.layerId };
}

/**
 * The pixels the engine's `drawLine` paints between two points, as offsets
 * from the top-left of the line's bounding box. The engine orders the
 * endpoints before walking, so the result is translation-invariant and a
 * small scratch canvas is enough.
 */
function linePixels(from: Point, to: Point): Set<string> {
	const x = from[0] < to[0] ? from[0] : to[0];
	const y = from[1] < to[1] ? from[1] : to[1];
	const width = (from[0] < to[0] ? to[0] - from[0] : from[0] - to[0]) + 1;
	const height = (from[1] < to[1] ? to[1] - from[1] : from[1] - to[1]) + 1;
	const scratch = createCanvas(width, height);
	addLayer(scratch, { id: "line" });
	const layer = scratch.layers[0] as { pixels: Uint8Array };
	drawLine(scratch, "line", from[0] - x, from[1] - y, to[0] - x, to[1] - y, {
		r: 0,
		g: 0,
		b: 0,
		a: 255,
	});
	const out = new Set<string>();
	for (let index = 0; index < width * height; index += 1) {
		if (layer.pixels[index * 4 + 3] !== 0)
			out.add(`${x + (index % width)},${y + ((index / width) | 0)}`);
	}
	return out;
}

function sameSet(a: Set<string>, b: Set<string>): boolean {
	if (a.size !== b.size) return false;
	for (const item of a) if (!b.has(item)) return false;
	return true;
}

/**
 * One brush/eraser segment or a whole line: `drawLine` plus its mirror
 * copies. The engine walks a line from its left end, so a horizontally
 * mirrored diagonal can break ties on the other side; when the mirrored
 * `drawLine` would not paint the exact mirror image, that copy is emitted
 * as `setPixel` operations instead, keeping the pixels exactly symmetric.
 */
export function lineOperations(
	from: Point,
	to: Point,
	color: string,
	target: ToolTarget,
): unknown[] {
	const layer = layerOf(target);
	const copies = flips(target.mirror);
	const original = copies.length > 1 ? linePixels(from, to) : undefined;
	const out: Record<string, unknown>[] = [];
	for (const flip of copies) {
		const a = flipPoint(from, flip, target);
		const b = flipPoint(to, flip, target);
		const line = { type: "drawLine", from: a, to: b, color, ...layer };
		if (original === undefined || (!flip.x && !flip.y)) {
			out.push(line);
			continue;
		}
		const wanted = new Set<string>();
		for (const key of original) {
			const [px, py] = key.split(",").map(Number) as [number, number];
			const [mx, my] = flipPoint([px, py], flip, target);
			wanted.add(`${mx},${my}`);
		}
		if (sameSet(linePixels(a, b), wanted)) {
			out.push(line);
			continue;
		}
		const pixels = [...wanted]
			.map((key) => key.split(",").map(Number) as [number, number])
			.sort((p, q) => p[1] - q[1] || p[0] - q[0]);
		for (const [px, py] of pixels)
			out.push({ type: "setPixel", x: px, y: py, color, ...layer });
	}
	return unique(out);
}

/** `drawRect` (outline) or `fillRect` (filled, Shift) between two corners, mirrored. */
export function rectOperations(
	a: Point,
	b: Point,
	color: string,
	filled: boolean,
	target: ToolTarget,
): unknown[] {
	const rect = rectOf(a, b);
	return unique(
		flips(target.mirror).map((flip) => ({
			type: filled ? "fillRect" : "drawRect",
			rect: flipRect(rect, flip, target),
			color,
			...layerOf(target),
		})),
	);
}

/** A contiguous-colour `floodFill` at one pixel (fills are not mirrored). */
export function fillOperations(
	at: Point,
	color: string,
	target: ToolTarget,
): unknown[] {
	return [{ type: "floodFill", x: at[0], y: at[1], color, ...layerOf(target) }];
}

/** What a staged step shows in the step list. */
export interface StepLabel {
	readonly tool: Tool | "recolor";
	readonly color?: string | undefined;
	readonly mirror?: Mirror | undefined;
}

export interface StagedEntry {
	readonly step: EditStep;
	readonly label: StepLabel;
}

/**
 * Staged edits as one list plus a cursor: entries before the cursor are
 * applied (and written), entries after it are undone but can be redone.
 * Undo, redo, and jumping to a step in the list are all cursor moves, so
 * the toolbar buttons and the step list never disagree.
 */
export interface History {
	readonly entries: readonly StagedEntry[];
	readonly cursor: number;
}

export const EMPTY_HISTORY: History = { entries: [], cursor: 0 };

/** Stage a new step; anything that was undone is dropped (no more redo). */
export function historyPush(history: History, entry: StagedEntry): History {
	const entries = [...history.entries.slice(0, history.cursor), entry];
	return { entries, cursor: entries.length };
}

export function historyUndo(history: History): History {
	return history.cursor === 0
		? history
		: { entries: history.entries, cursor: history.cursor - 1 };
}

export function historyRedo(history: History): History {
	return history.cursor >= history.entries.length
		? history
		: { entries: history.entries, cursor: history.cursor + 1 };
}

/** Go to the state after `count` steps (0 is the file as loaded). */
export function historyJump(history: History, count: number): History {
	const cursor =
		count < 0
			? 0
			: count > history.entries.length
				? history.entries.length
				: count;
	return { entries: history.entries, cursor };
}

/** The steps that are applied now, in order: what Write sends. */
export function stagedSteps(history: History): EditStep[] {
	return history.entries.slice(0, history.cursor).map((entry) => entry.step);
}

export function canUndo(history: History): boolean {
	return history.cursor > 0;
}

export function canRedo(history: History): boolean {
	return history.cursor < history.entries.length;
}

/** Inclusive bounds of the pixels a step names (lines, rects, fill seeds). */
export function stepBounds(step: EditStep): Rect | undefined {
	if (!("operations" in step)) return undefined;
	let minX = Number.POSITIVE_INFINITY;
	let minY = Number.POSITIVE_INFINITY;
	let maxX = Number.NEGATIVE_INFINITY;
	let maxY = Number.NEGATIVE_INFINITY;
	const add = (x: unknown, y: unknown): void => {
		if (typeof x !== "number" || typeof y !== "number") return;
		if (x < minX) minX = x;
		if (y < minY) minY = y;
		if (x > maxX) maxX = x;
		if (y > maxY) maxY = y;
	};
	for (const raw of step.operations) {
		if (typeof raw !== "object" || raw === null) continue;
		const op = raw as Record<string, unknown>;
		for (const key of ["from", "to"]) {
			const point = op[key];
			if (Array.isArray(point)) add(point[0], point[1]);
		}
		add(op.x, op.y);
		const rect = op.rect as Record<string, unknown> | undefined;
		if (typeof rect === "object" && rect !== null) {
			add(rect.x, rect.y);
			if (
				typeof rect.x === "number" &&
				typeof rect.y === "number" &&
				typeof rect.width === "number" &&
				typeof rect.height === "number"
			)
				add(rect.x + rect.width - 1, rect.y + rect.height - 1);
		}
	}
	if (minX === Number.POSITIVE_INFINITY) return undefined;
	return { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
}

const TOOL_NAMES: Record<StepLabel["tool"], string> = {
	brush: "Brush",
	eraser: "Eraser",
	fill: "Fill",
	line: "Line",
	rect: "Rect",
	picker: "Picker",
	select: "Select",
	recolor: "Recolor",
};

/** One line for the step list: tool, area, colour, mirror. */
export function describeStep(entry: StagedEntry): string {
	const parts = [TOOL_NAMES[entry.label.tool]];
	const step = entry.step;
	if ("palette" in step) {
		parts.push(`${step.palette.id} → ${step.palette.color}`);
		return parts.join(" · ");
	}
	const bounds = stepBounds(step);
	if (bounds !== undefined)
		parts.push(
			bounds.width === 1 && bounds.height === 1
				? `${bounds.x},${bounds.y}`
				: `${bounds.x},${bounds.y} ${bounds.width}×${bounds.height}`,
		);
	if (entry.label.color !== undefined) parts.push(entry.label.color);
	const mirror = entry.label.mirror;
	if (mirror?.horizontal === true || mirror?.vertical === true)
		parts.push(
			`mirror ${mirror.horizontal ? "H" : ""}${mirror.vertical ? "V" : ""}`,
		);
	return parts.join(" · ");
}

export const RECENT_COLOR_LIMIT = 8;

const HEX_COLOR = /^#[0-9A-F]{8}$/;

/** Move `color` to the front of the recent list, without duplicates. */
export function pushRecentColor(
	recent: readonly string[],
	color: string,
): string[] {
	const value = color.toUpperCase();
	if (!HEX_COLOR.test(value)) return [...recent];
	return [value, ...recent.filter((item) => item !== value)].slice(
		0,
		RECENT_COLOR_LIMIT,
	);
}

/** Parse a stored recent-colour list, dropping anything malformed. */
export function parseRecentColors(text: string | null | undefined): string[] {
	if (typeof text !== "string" || text === "") return [];
	try {
		const value: unknown = JSON.parse(text);
		if (!Array.isArray(value)) return [];
		return value
			.filter(
				(item): item is string =>
					typeof item === "string" && HEX_COLOR.test(item),
			)
			.slice(0, RECENT_COLOR_LIMIT);
	} catch {
		return [];
	}
}

/** `#RRGGBBAA` for an RGBA record. */
export function colorHex(color: {
	r: number;
	g: number;
	b: number;
	a: number;
}): string {
	return `#${[color.r, color.g, color.b, color.a]
		.map((value) => value.toString(16).padStart(2, "0"))
		.join("")
		.toUpperCase()}`;
}

/** The palette entry whose colour is exactly the brush colour, if any. */
export function paletteMatch(
	entries: readonly {
		id: string;
		color: { r: number; g: number; b: number; a: number };
	}[],
	color: string,
): string | undefined {
	const value = color.toUpperCase();
	return entries.find((entry) => colorHex(entry.color) === value)?.id;
}

/**
 * The staged steps as one plain batch for `apply_asset_operations` or
 * `--operations`: palette recolors become the selection-clipped `fillRect`
 * operations they stand for (computed on the state before that step), and
 * every operation names its layer so the batch is self-contained.
 */
export function stagedBatch(
	base: PixelCanvas,
	steps: readonly EditStep[],
): unknown[] {
	const work = cloneCanvas(base);
	const defaultLayer =
		work.layers.length === 1 ? (work.layers[0] as { id: string }).id : "";
	const out: unknown[] = [];
	for (const step of steps) {
		if ("palette" in step) {
			out.push(
				...paletteRecolorOperations(work, step.palette.id, step.palette.color)
					.operations,
			);
		} else {
			for (const raw of step.operations) {
				const op = raw as Record<string, unknown>;
				out.push(
					op.layerId === undefined && defaultLayer !== ""
						? { ...op, layerId: defaultLayer }
						: op,
				);
			}
		}
		applyEditSteps(work, [step]);
	}
	return out;
}

/** Plain-text hand-off for an agent: the file, the selection, and a batch. */
export function agentSummary(options: {
	path: string;
	selection?: Rect | undefined;
	operations: readonly unknown[];
}): string {
	const { path, selection, operations } = options;
	const lines = [`file: ${path}`];
	if (selection !== undefined)
		lines.push(
			`selection: rect:${selection.x},${selection.y},${selection.width},${selection.height} (x ${selection.x}..${selection.x + selection.width - 1}, y ${selection.y}..${selection.y + selection.height - 1})`,
		);
	lines.push(
		"operations (mc-asset batch JSON, apply_asset_operations / --operations):",
		JSON.stringify(operations, null, 2),
	);
	return lines.join("\n");
}
