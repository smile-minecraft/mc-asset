import type { ApngFrame } from "../io/apng.ts";
import { flattenCanvas } from "../io/png.ts";
import { McAssetError } from "./errors.ts";
import {
	checkAnimationFrameIndices,
	type McmetaAnimationInfo,
} from "./mcmeta.ts";
import { type ResizeMode, resize } from "./transform.ts";
import type { PixelCanvas } from "./types.ts";
import {
	assertValidCanvas,
	checkResourceLimits,
	estimateMemoryBytes,
	validateDimension,
} from "./validate.ts";

/**
 * FrameSet model and Animation Engine (pack / unpack / reorder / resize /
 * geometry validate / preview report). A FrameSet lives in memory; on disk
 * it is a frames directory with one .mcpx per frame. Sheets are plain RGBA
 * buffers so the CLI layer owns PNG encode / decode.
 */

export type AnimationLayout = "vertical" | "horizontal" | "grid";

export type FrameSetMetadata = Record<string, unknown>;

export interface FrameSet {
	frames: PixelCanvas[];
	frameWidth: number;
	frameHeight: number;
	metadata?: FrameSetMetadata | undefined;
}

export interface PackedSheet {
	width: number;
	height: number;
	pixels: Uint8Array;
}

export interface GeometryReport {
	command: "animate";
	mode: "validate";
	frameCount: number;
	frameWidth: number;
	frameHeight: number;
	verdict: "pass" | "fail";
	findings: Array<{
		level: "error" | "warning";
		code: string;
		message: string;
	}>;
}

const LAYOUTS: ReadonlyArray<AnimationLayout> = [
	"vertical",
	"horizontal",
	"grid",
];

/** Parse --layout: required on pack / unpack / preview, no default. */
export function parseAnimationLayout(raw: string | undefined): AnimationLayout {
	if (raw === undefined || raw === "") {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			"--layout is required (vertical, horizontal, or grid).",
			{ layout: raw },
		);
	}
	if (!(LAYOUTS as ReadonlyArray<string>).includes(raw)) {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			`Unknown layout "${raw}". Layouts: vertical, horizontal, grid.`,
			{ layout: raw },
		);
	}
	return raw as AnimationLayout;
}

function parsePositiveInt(raw: string, flag: string, what: string): number {
	if (!/^[0-9]+$/.test(raw)) {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			`${flag} ${what} must be a positive integer, got "${raw}".`,
			{ [what]: raw },
		);
	}
	const parsed = Number(raw);
	if (!Number.isSafeInteger(parsed)) {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			`${flag} ${what} must be a positive integer, got "${raw}".`,
			{ [what]: raw },
		);
	}
	return parsed;
}

/** Parse --columns: required with grid, a positive integer. */
export function parseGridColumns(
	layout: AnimationLayout,
	raw: string | undefined,
): number | undefined {
	if (layout !== "grid") {
		return undefined;
	}
	if (raw === undefined || raw === "") {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			"--columns is required with --layout grid.",
			{ layout },
		);
	}
	const columns = parsePositiveInt(raw, "--columns", "columns");
	if (columns < 1) {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			`--columns must be a positive integer, got "${raw}".`,
			{ columns: raw },
		);
	}
	return columns;
}

/**
 * Parse --frame-size: `N` means NxN, `WxH` a rectangle. Non-integers are
 * INVALID_ARGUMENT; out-of-range edges are INVALID_DIMENSION.
 */
export function parseFrameSize(raw: string | undefined): {
	width: number;
	height: number;
} {
	if (raw === undefined || raw === "") {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			"--frame-size is required (N or WxH).",
			{ frameSize: raw },
		);
	}
	return parseFrameSizeValue(raw);
}

function parseFrameSizeValue(raw: string): { width: number; height: number } {
	const parts = raw.split("x");
	let width: number;
	let height: number;
	if (parts.length === 1) {
		const edge = parsePositiveInt(parts[0] as string, "--frame-size", "edge");
		width = edge;
		height = edge;
	} else if (parts.length === 2) {
		width = parsePositiveInt(parts[0] as string, "--frame-size", "width");
		height = parsePositiveInt(parts[1] as string, "--frame-size", "height");
	} else {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			`--frame-size must be N or WxH, got "${raw}".`,
			{ frameSize: raw },
		);
	}
	validateDimension(width);
	validateDimension(height);
	return { width, height };
}

/**
 * Resolve a frame size from an optional explicit value, sheet dimensions,
 * and optional mcmeta-declared edges. An explicit `N`/`WxH` wins. Otherwise
 * mcmeta width/height fill any missing edge; a missing height mirrors the
 * width. When nothing is declared, a vertical sheet whose height is a
 * multiple of its width infers square frames of `sheetWidth x sheetWidth`.
 * Failure is INVALID_ARGUMENT for a required explicit size, otherwise
 * INVALID_ANIMATION_FRAME with the sheet and frame dimensions.
 */
export function resolveFrameSize(input: {
	raw?: string | undefined;
	sheetWidth: number;
	sheetHeight: number;
	mcmetaWidth?: number | undefined;
	mcmetaHeight?: number | undefined;
	requireExplicit?: boolean | undefined;
}): { width: number; height: number } {
	validateDimension(input.sheetWidth);
	validateDimension(input.sheetHeight);
	if (input.raw !== undefined && input.raw !== "") {
		return parseFrameSizeValue(input.raw);
	}
	if (input.requireExplicit === true) {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			"--frame-size is required (N or WxH).",
			{ frameSize: input.raw },
		);
	}
	const declaredWidth = input.mcmetaWidth;
	const declaredHeight = input.mcmetaHeight;
	let width: number | undefined = declaredWidth;
	let height: number | undefined = declaredHeight;
	if (width === undefined && height !== undefined) {
		width = input.sheetWidth;
	}
	if (width !== undefined && height === undefined) {
		height = width;
	}
	if (width === undefined || height === undefined) {
		if (input.sheetHeight % input.sheetWidth === 0) {
			width = input.sheetWidth;
			height = input.sheetWidth;
		} else {
			throw new McAssetError(
				"INVALID_ANIMATION_FRAME",
				`Sheet ${input.sheetWidth}x${input.sheetHeight} cannot infer square frames; pass --frame-size or declare animation.width/height in the .mcmeta.`,
				{
					sheetWidth: input.sheetWidth,
					sheetHeight: input.sheetHeight,
					frameWidth: width,
					frameHeight: height,
				},
			);
		}
	}
	validateDimension(width);
	validateDimension(height);
	if (input.sheetWidth !== width || input.sheetHeight % height !== 0) {
		throw new McAssetError(
			"INVALID_ANIMATION_FRAME",
			`Sheet ${input.sheetWidth}x${input.sheetHeight} cannot hold ${width}x${height} frames.`,
			{
				sheetWidth: input.sheetWidth,
				sheetHeight: input.sheetHeight,
				frameWidth: width,
				frameHeight: height,
			},
		);
	}
	return { width, height };
}

/**
 * Infer square frames for a vertical sheet: `sheetWidth x sheetWidth` when
 * the height divides evenly, otherwise undefined. Used by mcmeta generation
 * where an omitted frame size may fall back to the square inference.
 */
export function inferSquareFrameSize(
	sheetWidth: number,
	sheetHeight: number,
): { width: number; height: number } | undefined {
	validateDimension(sheetWidth);
	validateDimension(sheetHeight);
	if (sheetHeight % sheetWidth !== 0) {
		return undefined;
	}
	return { width: sheetWidth, height: sheetWidth };
}

/**
 * Natural (numeric-aware) filename order for frame directories: compares
 * digit runs by numeric value after stripping leading zeros, then by run
 * length, then falls back to byte order for the whole name. Deterministic,
 * locale-free, and integer-only.
 */
export function naturalFrameNameCompare(a: string, b: string): number {
	let i = 0;
	let j = 0;
	while (i < a.length && j < b.length) {
		const ca = a.charCodeAt(i);
		const cb = b.charCodeAt(j);
		const aDigit = ca >= 48 && ca <= 57;
		const bDigit = cb >= 48 && cb <= 57;
		if (aDigit && bDigit) {
			let iEnd = i;
			while (iEnd < a.length) {
				const c = a.charCodeAt(iEnd);
				if (c < 48 || c > 57) break;
				iEnd += 1;
			}
			let jEnd = j;
			while (jEnd < b.length) {
				const c = b.charCodeAt(jEnd);
				if (c < 48 || c > 57) break;
				jEnd += 1;
			}
			let aStart = i;
			while (aStart < iEnd && a.charCodeAt(aStart) === 48) aStart += 1;
			let bStart = j;
			while (bStart < jEnd && b.charCodeAt(bStart) === 48) bStart += 1;
			const aLen = iEnd - aStart;
			const bLen = jEnd - bStart;
			if (aLen !== bLen) return aLen < bLen ? -1 : 1;
			for (let k = 0; k < aLen; k += 1) {
				const da = a.charCodeAt(aStart + k);
				const db = b.charCodeAt(bStart + k);
				if (da !== db) return da < db ? -1 : 1;
			}
			const aRun = iEnd - i;
			const bRun = jEnd - j;
			if (aRun !== bRun) return aRun < bRun ? -1 : 1;
			i = iEnd;
			j = jEnd;
			continue;
		}
		if (ca !== cb) return ca < cb ? -1 : 1;
		i += 1;
		j += 1;
	}
	if (i < a.length) return 1;
	if (j < b.length) return -1;
	return 0;
}

function assertPermutation(order: number[], count: number): void {
	if (order.length !== count) {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			`--order must list all ${count} frames exactly once, got ${order.length} entries.`,
			{ order, expected: count, actual: order.length },
		);
	}
	const seen = new Set<number>();
	for (let position = 0; position < order.length; position += 1) {
		const value = order[position] as number;
		if (!Number.isInteger(value) || value < 0 || value >= count) {
			throw new McAssetError(
				"INVALID_ARGUMENT",
				`--order entry ${position} is out of range [0, ${count}): ${value}.`,
				{ order, position, value },
			);
		}
		if (seen.has(value)) {
			throw new McAssetError(
				"INVALID_ARGUMENT",
				`--order repeats frame ${value}; it must be a permutation of [0, ${count}).`,
				{ order, position, value },
			);
		}
		seen.add(value);
	}
}

/**
 * Parse --order: a comma list of 0-based indices that must permute
 * [0, count). Length mismatch, repeats, and out-of-range entries are all
 * INVALID_ARGUMENT with the offending position in details.
 */
export function parseFrameOrder(
	raw: string | undefined,
	count: number,
): number[] {
	if (raw === undefined || raw === "") {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			"--order is required (a comma list permuting [0, count)).",
			{ order: raw },
		);
	}
	const parts = raw.split(",");
	const order: number[] = parts.map((part, position) => {
		const trimmed = part.trim();
		if (!/^[0-9]+$/.test(trimmed)) {
			throw new McAssetError(
				"INVALID_ARGUMENT",
				`--order entry ${position} must be a non-negative integer, got "${part}".`,
				{ order: raw, position, value: part },
			);
		}
		return Number(trimmed);
	});
	assertPermutation(order, count);
	return order;
}

/** Output frame name: frame_<n>.mcpx padded to the width of (count - 1). */
export function frameFileName(index: number, count: number): string {
	const width = String(Math.max(0, count - 1)).length;
	return `frame_${String(index).padStart(width, "0")}.mcpx`;
}

/**
 * What an unpack writes per frame: the historical `.mcpx` text, or one PNG
 * per frame. Only the writer layer encodes PNG bytes; the geometry and the
 * naming stay here.
 */
export type FrameOutputFormat = "mcpx" | "png";

export const FRAME_OUTPUT_FORMATS: readonly FrameOutputFormat[] = [
	"mcpx",
	"png",
];

/** Parse an output format; an omitted or empty value keeps the `.mcpx` default. */
export function parseFrameOutputFormat(
	raw: string | undefined,
): FrameOutputFormat {
	if (raw === undefined || raw === "") {
		return "mcpx";
	}
	if (!(FRAME_OUTPUT_FORMATS as ReadonlyArray<string>).includes(raw)) {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			`Unknown frame output format "${raw}". Formats: mcpx, png.`,
			{ format: raw, supported: [...FRAME_OUTPUT_FORMATS] },
		);
	}
	return raw as FrameOutputFormat;
}

/**
 * The frame file name for one output format. The `.mcpx` branch is exactly
 * the historical `frameFileName` string, byte for byte.
 */
export function frameOutputFileName(
	index: number,
	count: number,
	format: FrameOutputFormat,
): string {
	if (format === "png") {
		const width = String(Math.max(0, count - 1)).length;
		return `frame_${String(index).padStart(width, "0")}.png`;
	}
	return frameFileName(index, count);
}

/**
 * Validate the memory model: count >= 1, every frame a valid canvas of the
 * shared frameWidth x frameHeight. Mismatches are INVALID_ANIMATION_FRAME
 * with the frame index plus expected / actual dimensions.
 */
export function createFrameSet(
	frames: PixelCanvas[],
	metadata?: FrameSetMetadata,
): FrameSet {
	if (frames.length === 0) {
		throw new McAssetError(
			"INVALID_ANIMATION_FRAME",
			"FrameSet needs at least one frame.",
			{ count: 0 },
		);
	}
	const first = frames[0] as PixelCanvas;
	assertValidCanvas(first);
	const frameWidth = first.width;
	const frameHeight = first.height;
	for (let index = 0; index < frames.length; index += 1) {
		const frame = frames[index] as PixelCanvas;
		assertValidCanvas(frame);
		if (frame.width !== frameWidth || frame.height !== frameHeight) {
			throw new McAssetError(
				"INVALID_ANIMATION_FRAME",
				`Frame ${index} is ${frame.width}x${frame.height}; every frame must be ${frameWidth}x${frameHeight}.`,
				{
					index,
					frameIndex: index,
					expected: { width: frameWidth, height: frameHeight },
					actual: { width: frame.width, height: frame.height },
				},
			);
		}
	}
	return {
		frames: [...frames],
		frameWidth,
		frameHeight,
		...(metadata !== undefined ? { metadata: { ...metadata } } : {}),
	};
}

/** Frozen sheet size formulas: no scaling, no auto layout. */
export function sheetDimensions(
	count: number,
	frameWidth: number,
	frameHeight: number,
	layout: AnimationLayout,
	columns?: number,
): { width: number; height: number } {
	if (layout === "vertical") {
		return { width: frameWidth, height: frameHeight * count };
	}
	if (layout === "horizontal") {
		return { width: frameWidth * count, height: frameHeight };
	}
	if (columns === undefined) {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			"--columns is required with --layout grid.",
			{ layout },
		);
	}
	const rows = Math.ceil(count / columns);
	return { width: frameWidth * columns, height: frameHeight * rows };
}

/** Cell origin of frame index under the layout; row-major for grid. */
function cellOrigin(
	index: number,
	frameWidth: number,
	frameHeight: number,
	layout: AnimationLayout,
	columns: number,
): { x: number; y: number } {
	if (layout === "vertical") {
		return { x: 0, y: index * frameHeight };
	}
	if (layout === "horizontal") {
		return { x: index * frameWidth, y: 0 };
	}
	return {
		x: (index % columns) * frameWidth,
		y: Math.floor(index / columns) * frameHeight,
	};
}

function assertSheetFits(width: number, height: number): void {
	validateDimension(width);
	validateDimension(height);
	checkResourceLimits(width, height, 1, 0);
}

function flattenedFrame(frame: PixelCanvas): Uint8Array {
	return flattenCanvas(frame);
}

/**
 * Pack a FrameSet into a sprite sheet buffer at 1:1 (never scaled).
 * Multi-layer frames flatten first; grid empties stay transparent black.
 */
export function packFrameSet(
	frameSet: FrameSet,
	layout: AnimationLayout,
	columns?: number,
): PackedSheet {
	const count = frameSet.frames.length;
	const { width, height } = sheetDimensions(
		count,
		frameSet.frameWidth,
		frameSet.frameHeight,
		layout,
		columns,
	);
	assertSheetFits(width, height);
	const gridColumns = layout === "grid" ? (columns as number) : 1;
	const pixels = new Uint8Array(width * height * 4);
	for (let index = 0; index < count; index += 1) {
		const frame = frameSet.frames[index] as PixelCanvas;
		const flat = flattenedFrame(frame);
		const origin = cellOrigin(
			index,
			frameSet.frameWidth,
			frameSet.frameHeight,
			layout,
			gridColumns,
		);
		for (let y = 0; y < frameSet.frameHeight; y += 1) {
			for (let x = 0; x < frameSet.frameWidth; x += 1) {
				const from = (y * frameSet.frameWidth + x) * 4;
				const to = ((origin.y + y) * width + origin.x + x) * 4;
				pixels[to] = flat[from] as number;
				pixels[to + 1] = flat[from + 1] as number;
				pixels[to + 2] = flat[from + 2] as number;
				pixels[to + 3] = flat[from + 3] as number;
			}
		}
	}
	return { width, height, pixels };
}

function animationFrameError(
	message: string,
	details: Record<string, unknown>,
): McAssetError {
	return new McAssetError("INVALID_ANIMATION_FRAME", message, details);
}

/**
 * Unpack a sheet buffer into single-layer frames. Every divisibility rule
 * is checked before any frame is allocated; violations carry the layout
 * plus sheet and frame dimensions in details.
 */
export function unpackSheetToFrameSet(
	pixels: Uint8Array,
	sheetWidth: number,
	sheetHeight: number,
	layout: AnimationLayout,
	frameWidth: number,
	frameHeight: number,
	columns?: number,
): FrameSet {
	validateDimension(frameWidth);
	validateDimension(frameHeight);
	if (pixels.length !== sheetWidth * sheetHeight * 4) {
		throw animationFrameError(
			"Sheet pixel buffer size must match its dimensions.",
			{
				layout,
				sheetWidth,
				sheetHeight,
				frameWidth,
				frameHeight,
				expected: sheetWidth * sheetHeight * 4,
				actual: pixels.length,
			},
		);
	}
	let count: number;
	let gridColumns = 1;
	if (layout === "vertical") {
		if (sheetWidth !== frameWidth || sheetHeight % frameHeight !== 0) {
			throw animationFrameError(
				`Vertical sheet ${sheetWidth}x${sheetHeight} cannot hold ${frameWidth}x${frameHeight} frames.`,
				{ layout, sheetWidth, sheetHeight, frameWidth, frameHeight },
			);
		}
		count = sheetHeight / frameHeight;
	} else if (layout === "horizontal") {
		if (sheetHeight !== frameHeight || sheetWidth % frameWidth !== 0) {
			throw animationFrameError(
				`Horizontal sheet ${sheetWidth}x${sheetHeight} cannot hold ${frameWidth}x${frameHeight} frames.`,
				{ layout, sheetWidth, sheetHeight, frameWidth, frameHeight },
			);
		}
		count = sheetWidth / frameWidth;
	} else {
		if (columns === undefined) {
			throw new McAssetError(
				"INVALID_ARGUMENT",
				"--columns is required with --layout grid.",
				{ layout },
			);
		}
		if (sheetWidth % columns !== 0) {
			throw animationFrameError(
				`Grid sheet width ${sheetWidth} is not divisible by ${columns} columns.`,
				{
					layout,
					sheetWidth,
					sheetHeight,
					frameWidth,
					frameHeight,
					columns,
				},
			);
		}
		const cellWidth = sheetWidth / columns;
		if (cellWidth !== frameWidth) {
			throw animationFrameError(
				`Grid cell width ${cellWidth} does not match frame width ${frameWidth}.`,
				{
					layout,
					sheetWidth,
					sheetHeight,
					frameWidth,
					frameHeight,
					columns,
					cellWidth,
				},
			);
		}
		if (sheetHeight % frameHeight !== 0) {
			throw animationFrameError(
				`Grid sheet height ${sheetHeight} is not divisible by frame height ${frameHeight}.`,
				{
					layout,
					sheetWidth,
					sheetHeight,
					frameWidth,
					frameHeight,
					columns,
				},
			);
		}
		gridColumns = columns;
		count = (sheetWidth / frameWidth) * (sheetHeight / frameHeight);
	}
	if (count < 1) {
		throw animationFrameError("Sheet holds no frames.", {
			layout,
			sheetWidth,
			sheetHeight,
			frameWidth,
			frameHeight,
		});
	}
	if (
		estimateMemoryBytes(frameWidth, frameHeight, count, 0) >
		512 * 1024 * 1024
	) {
		throw new McAssetError(
			"RESOURCE_LIMIT_EXCEEDED",
			"Estimated frame memory exceeds the 512 MB budget.",
			{ frameWidth, frameHeight, count },
		);
	}
	const frames: PixelCanvas[] = [];
	for (let index = 0; index < count; index += 1) {
		const origin = cellOrigin(
			index,
			frameWidth,
			frameHeight,
			layout,
			gridColumns,
		);
		const cell = new Uint8Array(frameWidth * frameHeight * 4);
		for (let y = 0; y < frameHeight; y += 1) {
			for (let x = 0; x < frameWidth; x += 1) {
				const from = ((origin.y + y) * sheetWidth + origin.x + x) * 4;
				const to = (y * frameWidth + x) * 4;
				cell[to] = pixels[from] as number;
				cell[to + 1] = pixels[from + 1] as number;
				cell[to + 2] = pixels[from + 2] as number;
				cell[to + 3] = pixels[from + 3] as number;
			}
		}
		frames.push({
			version: 1,
			width: frameWidth,
			height: frameHeight,
			layers: [
				{
					id: "base",
					pixels: cell,
					visible: true,
					opacity: 1,
					blendMode: "normal",
				},
			],
			regions: [],
			metadata: {},
		});
	}
	return createFrameSet(frames);
}

/**
 * Rebuild the frame order from an explicit permutation: the new sequence at
 * position i is the old entry order[i]. Entries are never touched, so
 * callers moving raw .mcpx text keep every byte verbatim.
 */
export function reorderFrames<T>(items: T[], order: number[]): T[] {
	assertPermutation(order, items.length);
	return order.map((source) => items[source] as T);
}

/**
 * The only entry that changes frame dimensions: every frame is resized
 * with the shared transform integer kernels (nearest default, box or
 * pixel-aware optional). Unknown modes are INVALID_ARGUMENT and the
 * FrameSet is left untouched.
 */
export function resizeFrameSet(
	frameSet: FrameSet,
	width: number,
	height: number,
	mode?: ResizeMode,
): void {
	if (
		mode !== undefined &&
		mode !== "nearest" &&
		mode !== "box" &&
		mode !== "pixel-aware"
	) {
		throw new McAssetError("INVALID_ARGUMENT", "Unknown resize mode.", {
			mode,
		});
	}
	validateDimension(width);
	validateDimension(height);
	for (const frame of frameSet.frames) {
		checkResourceLimits(
			width,
			height,
			frame.layers.length,
			frame.regions.length,
		);
	}
	for (const frame of frameSet.frames) {
		resize(frame, width, height, mode ?? "nearest");
	}
	frameSet.frameWidth = width;
	frameSet.frameHeight = height;
}

/** Parse --scale: 1 by default, otherwise an integer in [1, 16]. */
export function parsePreviewScale(raw: string | undefined): number {
	if (raw === undefined || raw === "") {
		return 1;
	}
	if (!/^[0-9]+$/.test(raw)) {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			`--scale must be an integer, got "${raw}".`,
			{ scale: raw },
		);
	}
	const scale = Number(raw);
	if (!Number.isSafeInteger(scale) || scale < 1 || scale > 16) {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			`--scale must be an integer from 1 to 16, got "${raw}".`,
			{ scale: raw },
		);
	}
	return scale;
}

/** Greatest common divisor of two positive integers, integer-only Euclid. */
function gcd(a: number, b: number): number {
	let left = a;
	let right = b;
	while (right !== 0) {
		const remainder = left % right;
		left = right;
		right = remainder;
	}
	return left;
}

/**
 * Minecraft runs animations at 20 ticks per second. Reduce ticks/20 to the
 * lowest integer fraction so APNG delay_num / delay_den stay exact: 1 tick is
 * 1/20, 5 ticks is 1/4, and 20 ticks is 1 second.
 */
export function ticksToApngDelay(ticks: number): { num: number; den: number } {
	if (!Number.isSafeInteger(ticks) || ticks < 1) {
		throw new McAssetError(
			"INVALID_ANIMATION_FRAME",
			`Animation tick count must be a positive integer, got ${ticks}.`,
			{ ticks },
		);
	}
	const divisor = gcd(ticks, 20);
	return { num: ticks / divisor, den: 20 / divisor };
}

/** Nearest-neighbour upscale of flat RGBA bytes; no resampling or filtering. */
export function scaleFramePixels(
	pixels: Uint8Array,
	width: number,
	height: number,
	scale: number,
): Uint8Array {
	const scaledWidth = width * scale;
	const scaledHeight = height * scale;
	const out = new Uint8Array(scaledWidth * scaledHeight * 4);
	for (let y = 0; y < scaledHeight; y += 1) {
		const sourceY = Math.floor(y / scale) * width * 4;
		for (let x = 0; x < scaledWidth; x += 1) {
			const from = sourceY + Math.floor(x / scale) * 4;
			const to = (y * scaledWidth + x) * 4;
			out[to] = pixels[from] as number;
			out[to + 1] = pixels[from + 1] as number;
			out[to + 2] = pixels[from + 2] as number;
			out[to + 3] = pixels[from + 3] as number;
		}
	}
	return out;
}

/**
 * Integer linear blend of two straight RGBA buffers: channel value is
 * round((from * (total - step) + to * step) / total). Every operation stays
 * in the exact-integer range, so Bun and Node produce the same bytes.
 */
export function blendFramePixels(
	from: Uint8Array,
	to: Uint8Array,
	step: number,
	total: number,
): Uint8Array {
	if (from.length !== to.length) {
		throw new McAssetError(
			"INVALID_ANIMATION_FRAME",
			"Interpolated frames must have equal pixel buffer sizes.",
			{ from: from.length, to: to.length },
		);
	}
	if (
		!Number.isSafeInteger(step) ||
		!Number.isSafeInteger(total) ||
		total < 1 ||
		step < 0 ||
		step > total
	) {
		throw new McAssetError(
			"INVALID_ANIMATION_FRAME",
			"Interpolation step and total must be integers with 0 <= step <= total.",
			{ step, total },
		);
	}
	const out = new Uint8Array(from.length);
	for (let index = 0; index < from.length; index += 1) {
		const numerator =
			(from[index] as number) * (total - step) + (to[index] as number) * step;
		out[index] = Math.round(numerator / total);
	}
	return out;
}

/** One APNG frame plus the timeline facts that produced it. */
export interface ApngPreviewFrame extends ApngFrame {
	readonly sourceIndex: number;
	readonly blendIndex?: number;
	readonly blendStep: number;
	readonly timeTicks: number;
}

/**
 * Expand a FrameSet into APNG frames. `.mcmeta` supplies the playback order,
 * each entry's time in ticks, and interpolation; without it every source frame
 * plays once for one tick. With interpolation an entry of N ticks emits its
 * own frame for one tick followed by N-1 integer blends toward the next entry,
 * so the N frames together preserve the entry's total duration instead of
 * stretching it to 2N-1 ticks.
 */
export function buildApngPreviewFrames(
	frameSet: FrameSet,
	animation: McmetaAnimationInfo | undefined,
	scale: number,
): ApngPreviewFrame[] {
	const scaledWidth = frameSet.frameWidth * scale;
	const scaledHeight = frameSet.frameHeight * scale;
	validateDimension(scaledWidth);
	validateDimension(scaledHeight);
	checkResourceLimits(scaledWidth, scaledHeight, 1, 0);
	if (animation?.hasExplicitFrames === true && animation.frames.length > 0) {
		checkAnimationFrameIndices(animation, frameSet.frames.length);
	}
	const entries =
		animation?.hasExplicitFrames && animation.frames.length > 0
			? animation.frames
			: frameSet.frames.map((_, index) => ({ index }));
	const interpolate = animation?.interpolate === true;
	const pixels = frameSet.frames.map((frame) =>
		scaleFramePixels(
			flattenCanvas(frame),
			frameSet.frameWidth,
			frameSet.frameHeight,
			scale,
		),
	);
	const result: ApngPreviewFrame[] = [];
	for (let position = 0; position < entries.length; position += 1) {
		const entry = entries[position] as { index: number; time?: number };
		const ticks = entry.time ?? animation?.frametime ?? 1;
		// Interpolation spreads the entry's ticks across the source frame and
		// its blends; every emitted frame then lasts exactly one tick.
		const delay = ticksToApngDelay(interpolate ? 1 : ticks);
		result.push({
			pixels: pixels[entry.index] as Uint8Array,
			delayNum: delay.num,
			delayDen: delay.den,
			sourceIndex: entry.index,
			blendStep: 0,
			timeTicks: ticks,
		});
		if (interpolate && ticks > 1) {
			const next = entries[(position + 1) % entries.length] as {
				index: number;
			};
			for (let step = 1; step < ticks; step += 1) {
				result.push({
					pixels: blendFramePixels(
						pixels[entry.index] as Uint8Array,
						pixels[next.index] as Uint8Array,
						step,
						ticks,
					),
					delayNum: 1,
					delayDen: 20,
					sourceIndex: entry.index,
					blendIndex: next.index,
					blendStep: step,
					timeTicks: 1,
				});
			}
		}
	}
	return result;
}

export const ANIMATION_LOW_FRAME_DELTA_THRESHOLD = 1;
export interface FrameDeltaReport {
	readonly frameDeltas: readonly number[];
	readonly seamDelta: number;
	readonly warnings: readonly { code: string; message: string }[];
}
function countChangedPixels(a: Uint8Array, b: Uint8Array): number {
	let changed = 0;
	for (let o = 0; o + 3 < a.length; o += 4) {
		if (
			a[o] !== b[o] ||
			a[o + 1] !== b[o + 1] ||
			a[o + 2] !== b[o + 2] ||
			a[o + 3] !== b[o + 3]
		)
			changed += 1;
	}
	return changed;
}
export function computeFrameDeltas(frameSet: FrameSet): FrameDeltaReport {
	const flats = frameSet.frames.map((f) => flattenCanvas(f));
	const frameDeltas: number[] = [];
	for (let i = 0; i + 1 < flats.length; i += 1)
		frameDeltas.push(
			countChangedPixels(flats[i] as Uint8Array, flats[i + 1] as Uint8Array),
		);
	const seamDelta =
		flats.length < 2
			? 0
			: countChangedPixels(
					flats[flats.length - 1] as Uint8Array,
					flats[0] as Uint8Array,
				);
	const warnings: { code: string; message: string }[] = [];
	for (let i = 0; i < frameDeltas.length; i += 1) {
		const d = frameDeltas[i] as number;
		if (d <= ANIMATION_LOW_FRAME_DELTA_THRESHOLD)
			warnings.push({
				code: "ANIMATION_LOW_FRAME_DELTA",
				message: `Adjacent frames ${i} -> ${i + 1} differ by only ${d} pixel(s); animation may look frozen.`,
			});
	}
	if (flats.length >= 2 && seamDelta <= ANIMATION_LOW_FRAME_DELTA_THRESHOLD)
		warnings.push({
			code: "ANIMATION_LOW_FRAME_DELTA",
			message: `Loop seam last -> 0 differs by only ${seamDelta} pixel(s); animation may look frozen.`,
		});
	return { frameDeltas, seamDelta, warnings };
}

/** Deterministic geometry census: structural faults throw before this returns. */
export function describeFrameSet(frameSet: FrameSet): GeometryReport {
	return {
		command: "animate",
		mode: "validate",
		frameCount: frameSet.frames.length,
		frameWidth: frameSet.frameWidth,
		frameHeight: frameSet.frameHeight,
		verdict: "pass",
		findings: [],
	};
}
