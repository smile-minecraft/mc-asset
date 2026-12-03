import { McAssetError } from "./errors.ts";
import {
	createXorshift32,
	GENERATE_SEED_MAX,
	parseGenerateSeed,
} from "./procedural.ts";
import { luminanceOf } from "./recolor.ts";
import type { RGBA } from "./types.ts";
import { validateDimension } from "./validate.ts";

/**
 * Context synthesis for hand-checking a sprite in its intended setting.
 * Everything here works on raw RGBA buffers: no file access, no canvas
 * metadata, no wall-clock state. All arithmetic is integer; nearest-neighbor
 * sampling uses exact rational pixel centres, and every reported fraction is
 * a fixed-decimal string built by integer division. The same inputs always
 * produce byte-identical pixels and reports on Bun and Node.
 */

/** A flat RGBA image. `pixels.length` must equal `width * height * 4`. */
export interface ContextImage {
	readonly pixels: Uint8Array;
	readonly width: number;
	readonly height: number;
}

export type ContextBackfill = "gray" | "procedural";
export type ContextMode = "block" | "inventory";

export interface ContextOptions {
	readonly mode: ContextMode;
	readonly target: ContextImage;
	/** Up to eight images in row-major order around the centre cell. */
	readonly neighbors?: readonly (ContextImage | undefined)[] | undefined;
	readonly backfill?: ContextBackfill | undefined;
	readonly seed?: number | undefined;
	/** Integer nearest-neighbor scale applied to the whole preview. */
	readonly scale?: number | undefined;
}

export interface ContextNeighborSlot {
	readonly slot: string;
	readonly source: "image" | "gray" | "procedural";
}

export interface ContextReport {
	readonly mode: ContextMode;
	readonly width: number;
	readonly height: number;
	readonly targetSize: { readonly width: number; readonly height: number };
	readonly scale: number;
	readonly backfill: ContextBackfill;
	readonly seed: number;
	readonly neighborSlots: readonly ContextNeighborSlot[];
	readonly slotOuter: number | null;
	readonly slotInner: number | null;
}

export interface ContextResult {
	readonly image: ContextImage;
	readonly report: ContextReport;
}

export interface CompareOptions {
	readonly reference: ContextImage;
	readonly candidate: ContextImage;
	readonly scale?: number | undefined;
}

export interface LuminanceStats {
	readonly mean: string;
	/** Integer luminance dynamic range, `max - min`, in [0, 255]. */
	readonly contrast: number;
	readonly min: number;
	readonly max: number;
}

export interface CompareReport {
	readonly mode: "compare";
	readonly width: number;
	readonly height: number;
	readonly scale: number;
	readonly colorCount: {
		readonly reference: number;
		readonly candidate: number;
	};
	readonly luminance: {
		readonly reference: LuminanceStats;
		readonly candidate: LuminanceStats;
	};
	readonly pixelDiff: {
		readonly total: number;
		readonly differing: number;
		readonly ratio: string;
		readonly maxChannelDelta: number;
		readonly meanChannelDelta: string;
	};
}

export interface CompareResult {
	readonly image: ContextImage;
	readonly report: CompareReport;
}

/** Row-major ring around the centre: north-west, north, … south-east. */
export const CONTEXT_NEIGHBOR_SLOTS = [
	"north-west",
	"north",
	"north-east",
	"west",
	"east",
	"south-west",
	"south",
	"south-east",
] as const;

const MID_GRAY: RGBA = { r: 128, g: 128, b: 128, a: 255 };
const SLOT_HIGHLIGHT: RGBA = { r: 0x8b, g: 0x8b, b: 0x8b, a: 255 };
const SLOT_SHADOW: RGBA = { r: 0x37, g: 0x37, b: 0x37, a: 255 };
const SEPARATOR: RGBA = { r: 0x37, g: 0x37, b: 0x37, a: 255 };
const DIFF_CHANGED: RGBA = { r: 255, g: 0, b: 0, a: 255 };
const DIFF_SAME: RGBA = { r: 0x40, g: 0x40, b: 0x40, a: 255 };

const SLOT_OUTER = 18;
const SLOT_INNER = 16;
const MAX_VIEW_SCALE = 16;
const MILLI = 1000;
const MICRO = 1000000;

function badArgument(message: string, details?: unknown): McAssetError {
	return new McAssetError("INVALID_ARGUMENT", message, details);
}

export function parseContextMode(raw: string): ContextMode {
	if (raw === "block" || raw === "inventory") {
		return raw;
	}
	throw badArgument(`--context must be block or inventory, got "${raw}".`, {
		value: raw,
	});
}

export function parseContextBackfill(raw: string | undefined): ContextBackfill {
	if (raw === undefined || raw === "") {
		return "gray";
	}
	if (raw === "gray" || raw === "procedural") {
		return raw;
	}
	throw badArgument(
		`--context-backfill must be gray or procedural, got "${raw}".`,
		{ value: raw },
	);
}

/** Omitted or empty means the fixed seed 0, never ambient randomness. */
export function parseContextSeed(raw: string | undefined): number {
	if (raw === undefined || raw === "") {
		return 0;
	}
	return parseGenerateSeed(raw);
}

export function parseViewScale(raw: string | undefined): number {
	if (raw === undefined || raw === "") {
		return 1;
	}
	if (!/^[0-9]+$/.test(raw)) {
		throw badArgument(
			`--view-scale must be an integer in [1, ${MAX_VIEW_SCALE}], got "${raw}".`,
			{ value: raw },
		);
	}
	const value = Number(raw);
	if (!Number.isSafeInteger(value) || value < 1 || value > MAX_VIEW_SCALE) {
		throw badArgument(
			`--view-scale must be an integer in [1, ${MAX_VIEW_SCALE}], got "${raw}".`,
			{ value: raw },
		);
	}
	return value;
}

function normalizeScale(raw: number | undefined): number {
	const value = raw ?? 1;
	if (!Number.isInteger(value) || value < 1 || value > MAX_VIEW_SCALE) {
		throw badArgument(
			`Context scale must be an integer in [1, ${MAX_VIEW_SCALE}], got ${String(value)}.`,
			{ value },
		);
	}
	return value;
}

function assertImage(image: ContextImage, label: string): void {
	if (image === null || typeof image !== "object") {
		throw badArgument(`${label} must be an RGBA image.`, { label });
	}
	if (
		!Number.isInteger(image.width) ||
		!Number.isInteger(image.height) ||
		image.width < 1 ||
		image.height < 1
	) {
		throw badArgument(`${label} needs positive integer dimensions.`, {
			label,
			width: image.width,
			height: image.height,
		});
	}
	validateDimension(image.width);
	validateDimension(image.height);
	if (
		!(image.pixels instanceof Uint8Array) ||
		image.pixels.length !== image.width * image.height * 4
	) {
		throw badArgument(
			`${label} pixel buffer must hold exactly width times height times 4 bytes.`,
			{ label, length: image.pixels?.length },
		);
	}
}

function offsetOf(width: number, x: number, y: number): number {
	return (y * width + x) * 4;
}

function paintPixel(pixels: Uint8Array, offset: number, color: RGBA): void {
	if (color.a === 0) {
		return;
	}
	if (color.a === 255) {
		pixels[offset] = color.r;
		pixels[offset + 1] = color.g;
		pixels[offset + 2] = color.b;
		pixels[offset + 3] = 255;
		return;
	}
	const alpha = color.a;
	const inverse = 255 - alpha;
	pixels[offset] = Math.floor(
		(color.r * alpha + (pixels[offset] as number) * inverse + 127) / 255,
	);
	pixels[offset + 1] = Math.floor(
		(color.g * alpha + (pixels[offset + 1] as number) * inverse + 127) / 255,
	);
	pixels[offset + 2] = Math.floor(
		(color.b * alpha + (pixels[offset + 2] as number) * inverse + 127) / 255,
	);
	pixels[offset + 3] = 255;
}

function paintBlock(
	pixels: Uint8Array,
	canvasWidth: number,
	canvasHeight: number,
	startX: number,
	startY: number,
	size: number,
	color: RGBA,
): void {
	for (let dy = 0; dy < size; dy += 1) {
		const y = startY + dy;
		if (y < 0 || y >= canvasHeight) continue;
		for (let dx = 0; dx < size; dx += 1) {
			const x = startX + dx;
			if (x < 0 || x >= canvasWidth) continue;
			paintPixel(pixels, offsetOf(canvasWidth, x, y), color);
		}
	}
}

function fillSolid(
	pixels: Uint8Array,
	width: number,
	height: number,
	color: RGBA,
): void {
	for (let i = 0; i < width * height; i += 1) {
		pixels[i * 4] = color.r;
		pixels[i * 4 + 1] = color.g;
		pixels[i * 4 + 2] = color.b;
		pixels[i * 4 + 3] = color.a;
	}
}

/** Nearest sampling at the exact centre `(2x + 1) / (2 * destination)`. */
function drawSampled(
	target: Uint8Array,
	targetWidth: number,
	source: ContextImage,
	startX: number,
	startY: number,
	destWidth: number,
	destHeight: number,
): void {
	for (let dy = 0; dy < destHeight; dy += 1) {
		const sy = Math.min(
			source.height - 1,
			Math.floor(((2 * dy + 1) * source.height) / (2 * destHeight)),
		);
		for (let dx = 0; dx < destWidth; dx += 1) {
			const sx = Math.min(
				source.width - 1,
				Math.floor(((2 * dx + 1) * source.width) / (2 * destWidth)),
			);
			const from = offsetOf(source.width, sx, sy);
			const to = offsetOf(targetWidth, startX + dx, startY + dy);
			paintPixel(target, to, {
				r: source.pixels[from] as number,
				g: source.pixels[from + 1] as number,
				b: source.pixels[from + 2] as number,
				a: source.pixels[from + 3] as number,
			});
		}
	}
}

/**
 * Nearest-neighbour copy of raw RGBA bytes. Unlike `drawSampled` this never
 * composites: a translucent pixel keeps its colour and its alpha. Comparison
 * metrics use this buffer so a half-transparent image compares equal to itself.
 */
function copySampled(
	target: Uint8Array,
	targetWidth: number,
	source: ContextImage,
	startX: number,
	startY: number,
	destWidth: number,
	destHeight: number,
): void {
	for (let dy = 0; dy < destHeight; dy += 1) {
		const sy = Math.min(
			source.height - 1,
			Math.floor(((2 * dy + 1) * source.height) / (2 * destHeight)),
		);
		for (let dx = 0; dx < destWidth; dx += 1) {
			const sx = Math.min(
				source.width - 1,
				Math.floor(((2 * dx + 1) * source.width) / (2 * destWidth)),
			);
			const from = offsetOf(source.width, sx, sy);
			const to = offsetOf(targetWidth, startX + dx, startY + dy);
			target[to] = source.pixels[from] as number;
			target[to + 1] = source.pixels[from + 1] as number;
			target[to + 2] = source.pixels[from + 2] as number;
			target[to + 3] = source.pixels[from + 3] as number;
		}
	}
}

function grayTile(width: number, height: number): ContextImage {
	const pixels = new Uint8Array(width * height * 4);
	fillSolid(pixels, width, height, MID_GRAY);
	return { pixels, width, height };
}

/**
 * Simplified stand-in material: 2x2 cells of two gray tones chosen by a
 * xorshift32 stream keyed from the seed and the ring slot. No palette or
 * texture is embedded; the result is only a neutral comparison surface.
 */
function proceduralTile(
	width: number,
	height: number,
	seed: number,
	slot: number,
): ContextImage {
	const draw = createXorshift32((seed + slot * 0x9e3779b9) >>> 0);
	const columns = Math.floor((width + 1) / 2);
	const rows = Math.floor((height + 1) / 2);
	const bits: number[] = [];
	for (let i = 0; i < columns * rows; i += 1) {
		bits.push((draw() >>> 24) & 1);
	}
	const base = 96 + (seed % 16);
	const light = base + 32;
	const pixels = new Uint8Array(width * height * 4);
	for (let y = 0; y < height; y += 1) {
		const row = Math.floor(y / 2);
		for (let x = 0; x < width; x += 1) {
			const column = Math.floor(x / 2);
			const value = bits[row * columns + column] === 1 ? light : base;
			const offset = offsetOf(width, x, y);
			pixels[offset] = value;
			pixels[offset + 1] = value;
			pixels[offset + 2] = value;
			pixels[offset + 3] = 255;
		}
	}
	return { pixels, width, height };
}

function normalizeBackfill(raw: ContextBackfill | undefined): ContextBackfill {
	const backfill = raw ?? "gray";
	if (backfill !== "gray" && backfill !== "procedural") {
		throw badArgument(`Unknown context backfill "${String(backfill)}".`, {
			value: backfill,
		});
	}
	return backfill;
}

function seedOf(raw: number | undefined): number {
	const seed = raw ?? 0;
	if (!Number.isSafeInteger(seed) || seed < 0 || seed > GENERATE_SEED_MAX) {
		throw badArgument("Context seed must be an unsigned 32-bit integer.", {
			seed,
		});
	}
	return seed;
}

/** Three-by-three block ring, or a single beveled slot around the sprite. */
export function buildContextPreview(options: ContextOptions): ContextResult {
	if (options === null || typeof options !== "object") {
		throw badArgument("Context options are required.");
	}
	if (options.mode !== "block" && options.mode !== "inventory") {
		throw badArgument(`Unknown context mode "${String(options.mode)}".`, {
			value: options.mode,
		});
	}
	const target = options.target;
	assertImage(target, "target");
	const scale = normalizeScale(options.scale);
	const backfill = normalizeBackfill(options.backfill);
	const seed = seedOf(options.seed);

	if (options.mode === "inventory") {
		const inner = SLOT_INNER * scale;
		const outer = SLOT_OUTER * scale;
		validateDimension(outer);
		const pixels = new Uint8Array(outer * outer * 4);
		fillSolid(pixels, outer, outer, SLOT_HIGHLIGHT);
		for (let y = 0; y < outer; y += 1) {
			for (let x = 0; x < outer; x += 1) {
				if (x >= scale && y >= scale) {
					paintPixel(pixels, offsetOf(outer, x, y), SLOT_SHADOW);
				}
			}
		}
		paintBlock(pixels, outer, outer, scale, scale, inner, SLOT_HIGHLIGHT);
		drawSampled(pixels, outer, target, scale, scale, inner, inner);
		return {
			image: { pixels, width: outer, height: outer },
			report: {
				mode: "inventory",
				width: outer,
				height: outer,
				targetSize: { width: target.width, height: target.height },
				scale,
				backfill,
				seed,
				neighborSlots: [],
				slotOuter: SLOT_OUTER,
				slotInner: SLOT_INNER,
			},
		};
	}

	const neighbors = options.neighbors ?? [];
	if (neighbors.length > CONTEXT_NEIGHBOR_SLOTS.length) {
		throw badArgument(
			`Block context accepts at most ${CONTEXT_NEIGHBOR_SLOTS.length} neighbor images, got ${neighbors.length}.`,
			{ count: neighbors.length },
		);
	}
	for (let i = 0; i < neighbors.length; i += 1) {
		const neighbor = neighbors[i];
		if (neighbor !== undefined) {
			assertImage(neighbor, `neighbor ${i}`);
		}
	}
	const tileWidth = target.width * scale;
	const tileHeight = target.height * scale;
	const width = tileWidth * 3;
	const height = tileHeight * 3;
	validateDimension(width);
	validateDimension(height);
	const pixels = new Uint8Array(width * height * 4);
	fillSolid(pixels, width, height, MID_GRAY);

	const neighborSlots: ContextNeighborSlot[] = [];
	for (let slot = 0; slot < CONTEXT_NEIGHBOR_SLOTS.length; slot += 1) {
		// Slots 4..7 are the east and bottom row; skipping the centre cell keeps
		// all eight neighbours in a real ring instead of drawing over the target.
		const gridIndex = slot >= 4 ? slot + 1 : slot;
		const column = gridIndex % 3;
		const row = Math.floor(gridIndex / 3);
		const supplied = neighbors[slot];
		let source: ContextImage;
		if (supplied !== undefined) {
			source = supplied;
		} else if (backfill === "procedural") {
			source = proceduralTile(target.width, target.height, seed, slot);
		} else {
			source = grayTile(target.width, target.height);
		}
		drawSampled(
			pixels,
			width,
			source,
			column * tileWidth,
			row * tileHeight,
			tileWidth,
			tileHeight,
		);
		neighborSlots.push({
			slot: CONTEXT_NEIGHBOR_SLOTS[slot] as string,
			source:
				supplied !== undefined
					? "image"
					: backfill === "gray"
						? "gray"
						: "procedural",
		});
	}
	drawSampled(
		pixels,
		width,
		target,
		tileWidth,
		tileHeight,
		tileWidth,
		tileHeight,
	);
	return {
		image: { pixels, width, height },
		report: {
			mode: "block",
			width,
			height,
			targetSize: { width: target.width, height: target.height },
			scale,
			backfill,
			seed,
			neighborSlots,
			slotOuter: null,
			slotInner: null,
		},
	};
}

function colorCountOf(image: ContextImage): number {
	const seen = new Map<number, number>();
	for (let i = 0; i < image.pixels.length; i += 4) {
		const key =
			((image.pixels[i] as number) * 0x1000000 +
				(image.pixels[i + 1] as number) * 0x10000 +
				(image.pixels[i + 2] as number) * 0x100 +
				(image.pixels[i + 3] as number)) >>>
			0;
		seen.set(key, 1);
	}
	return seen.size;
}

function luminanceStatsOf(image: ContextImage): LuminanceStats {
	let count = 0;
	let sum = 0;
	let min = 255;
	let max = 0;
	for (let i = 0; i < image.pixels.length; i += 4) {
		if ((image.pixels[i + 3] as number) === 0) {
			continue;
		}
		const value = luminanceOf({
			r: image.pixels[i] as number,
			g: image.pixels[i + 1] as number,
			b: image.pixels[i + 2] as number,
			a: image.pixels[i + 3] as number,
		});
		count += 1;
		sum += value;
		if (value < min) min = value;
		if (value > max) max = value;
	}
	if (count === 0) {
		return { mean: formatFixed(0, MILLI, 3), contrast: 0, min: 0, max: 0 };
	}
	return {
		mean: formatFixed(ratio(sum, count, MILLI), MILLI, 3),
		contrast: max - min,
		min,
		max,
	};
}

/** Nearest-integer rounding of `numerator / denominator * factor`. */
function ratio(numerator: number, denominator: number, factor: number): number {
	if (denominator === 0) {
		return 0;
	}
	return Math.floor((numerator * factor * 2 + denominator) / (denominator * 2));
}

function formatFixed(scaled: number, factor: number, decimals: number): string {
	const sign = scaled < 0 ? "-" : "";
	const magnitude = scaled < 0 ? -scaled : scaled;
	const whole = Math.floor(magnitude / factor);
	const fraction = magnitude % factor;
	return `${sign}${whole}.${String(fraction).padStart(decimals, "0")}`;
}

/** Reference and candidate panels plus a red marker over differing pixels. */
export function buildComparisonPreview(options: CompareOptions): CompareResult {
	if (options === null || typeof options !== "object") {
		throw badArgument("Comparison options are required.");
	}
	const reference = options.reference;
	const candidate = options.candidate;
	assertImage(reference, "reference");
	assertImage(candidate, "candidate");
	const scale = normalizeScale(options.scale);

	const width = reference.width;
	const height = reference.height;
	// The visible panel keeps composited sampling so existing PNG bytes stay
	// fixed. Metrics and the difference marker use the uncomposited copy,
	// otherwise a translucent pixel is blended toward transparent black and
	// alpha is forced to 255, making an image differ from itself.
	const displayPixels = new Uint8Array(width * height * 4);
	drawSampled(displayPixels, width, candidate, 0, 0, width, height);
	const displayImage: ContextImage = {
		pixels: displayPixels,
		width,
		height,
	};
	const candidatePixels = new Uint8Array(width * height * 4);
	copySampled(candidatePixels, width, candidate, 0, 0, width, height);
	const candidateImage: ContextImage = {
		pixels: candidatePixels,
		width,
		height,
	};

	let differing = 0;
	let maxChannelDelta = 0;
	let sumChannelDelta = 0;
	for (let i = 0; i < reference.pixels.length; i += 4) {
		let changed = false;
		for (let channel = 0; channel < 4; channel += 1) {
			const delta = Math.abs(
				(reference.pixels[i + channel] as number) -
					(candidatePixels[i + channel] as number),
			);
			if (delta !== 0) {
				changed = true;
			}
			if (delta > maxChannelDelta) {
				maxChannelDelta = delta;
			}
			sumChannelDelta += delta;
		}
		if (changed) {
			differing += 1;
		}
	}

	const panelWidth = width * scale;
	const panelHeight = height * scale;
	const gap = scale;
	const totalWidth = panelWidth * 3 + gap * 2;
	validateDimension(totalWidth);
	validateDimension(panelHeight);
	const pixels = new Uint8Array(totalWidth * panelHeight * 4);
	fillSolid(pixels, totalWidth, panelHeight, SEPARATOR);
	drawSampled(pixels, totalWidth, reference, 0, 0, panelWidth, panelHeight);
	drawSampled(
		pixels,
		totalWidth,
		displayImage,
		panelWidth + gap,
		0,
		panelWidth,
		panelHeight,
	);
	for (let y = 0; y < height; y += 1) {
		for (let x = 0; x < width; x += 1) {
			const from = offsetOf(width, x, y);
			const same =
				reference.pixels[from] === candidatePixels[from] &&
				reference.pixels[from + 1] === candidatePixels[from + 1] &&
				reference.pixels[from + 2] === candidatePixels[from + 2] &&
				reference.pixels[from + 3] === candidatePixels[from + 3];
			paintBlock(
				pixels,
				totalWidth,
				panelHeight,
				(panelWidth + gap) * 2 + x * scale,
				y * scale,
				scale,
				same ? DIFF_SAME : DIFF_CHANGED,
			);
		}
	}

	const total = width * height;
	return {
		image: { pixels, width: totalWidth, height: panelHeight },
		report: {
			mode: "compare",
			width: totalWidth,
			height: panelHeight,
			scale,
			colorCount: {
				reference: colorCountOf(reference),
				candidate: colorCountOf(candidateImage),
			},
			luminance: {
				reference: luminanceStatsOf(reference),
				candidate: luminanceStatsOf(candidateImage),
			},
			pixelDiff: {
				total,
				differing,
				ratio: formatFixed(ratio(differing, total, MICRO), MICRO, 6),
				maxChannelDelta,
				meanChannelDelta: formatFixed(
					ratio(sumChannelDelta, total * 4, MILLI),
					MILLI,
					3,
				),
			},
		},
	};
}
