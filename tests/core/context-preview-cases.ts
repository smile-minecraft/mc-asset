import assert from "node:assert/strict";
import {
	buildComparisonPreview,
	buildContextPreview,
	CONTEXT_NEIGHBOR_SLOTS,
	type ContextImage,
	parseContextBackfill,
	parseContextMode,
	parseContextSeed,
	parseViewScale,
} from "../../src/core/context-preview.ts";

/** Runner-agnostic assertions; the same cases run under bun:test and node:test. */

const BLACK = { r: 0, g: 0, b: 0, a: 255 };
const WHITE = { r: 255, g: 255, b: 255, a: 255 };
const RED = { r: 255, g: 0, b: 0, a: 255 };
const BLUE = { r: 0, g: 0, b: 255, a: 255 };
const GRAY = { r: 128, g: 128, b: 128, a: 255 };

function image(
	width: number,
	height: number,
	colors: readonly { r: number; g: number; b: number; a: number }[],
): ContextImage {
	const pixels = new Uint8Array(width * height * 4);
	for (let i = 0; i < colors.length; i += 1) {
		const color = colors[i] as { r: number; g: number; b: number; a: number };
		pixels[i * 4] = color.r;
		pixels[i * 4 + 1] = color.g;
		pixels[i * 4 + 2] = color.b;
		pixels[i * 4 + 3] = color.a;
	}
	return { pixels, width, height };
}

function solid(
	width: number,
	height: number,
	color: { r: number; g: number; b: number; a: number },
): ContextImage {
	return image(
		width,
		height,
		Array.from({ length: width * height }, () => color),
	);
}

function pixelAt(
	frame: ContextImage,
	x: number,
	y: number,
): { r: number; g: number; b: number; a: number } {
	const offset = (y * frame.width + x) * 4;
	return {
		r: frame.pixels[offset] as number,
		g: frame.pixels[offset + 1] as number,
		b: frame.pixels[offset + 2] as number,
		a: frame.pixels[offset + 3] as number,
	};
}

function assertPixel(
	frame: ContextImage,
	x: number,
	y: number,
	expected: { r: number; g: number; b: number; a: number },
	message: string,
): void {
	assert.deepEqual(pixelAt(frame, x, y), expected, message);
}

function throwsCode(fn: () => unknown, code: string, message: string): void {
	try {
		fn();
	} catch (error) {
		assert.equal((error as { code?: unknown }).code, code, message);
		return;
	}
	assert.fail(message);
}

export const CONTEXT_PREVIEW_CASES = [
	{
		name: "block context puts the target in the middle of a gray 3x3 ring",
		run: () => {
			const target = image(2, 2, [BLACK, WHITE, RED, BLUE]);
			const result = buildContextPreview({ mode: "block", target });
			assert.equal(result.image.width, 6, "three target widths");
			assert.equal(result.image.height, 6, "three target heights");
			assert.deepEqual(result.report.width, 6);
			assert.equal(result.report.mode, "block");
			assert.equal(result.report.neighborSlots.length, 8);
			assert.equal(result.report.backfill, "gray");
			assert.deepEqual(
				result.report.neighborSlots.map((entry) => entry.source),
				Array.from({ length: 8 }, () => "gray"),
			);
			assertPixel(result.image, 2, 2, BLACK, "centre (0,0)");
			assertPixel(result.image, 3, 2, WHITE, "centre (1,0)");
			assertPixel(result.image, 2, 3, RED, "centre (0,1)");
			assertPixel(result.image, 3, 3, BLUE, "centre (1,1)");
			assertPixel(result.image, 0, 0, GRAY, "north-west ring");
			assertPixel(result.image, 5, 5, GRAY, "south-east ring");
		},
	},
	{
		name: "block context fills the ring in row-major slot order",
		run: () => {
			const target = solid(2, 2, BLACK);
			const neighbors = [solid(2, 2, RED), undefined, solid(2, 2, BLUE)];
			const result = buildContextPreview({
				mode: "block",
				target,
				neighbors,
			});
			assertPixel(result.image, 0, 0, RED, "north-west slot");
			assertPixel(result.image, 1, 1, RED, "north-west slot scaled 1:1");
			assertPixel(result.image, 2, 0, GRAY, "north slot stays gray");
			assertPixel(result.image, 4, 0, BLUE, "north-east slot");
			assert.deepEqual(
				result.report.neighborSlots.map((entry) => entry.source),
				["image", "gray", "image", "gray", "gray", "gray", "gray", "gray"],
			);
		},
	},
	{
		name: "eight distinct neighbors occupy all eight ring cells around the target",
		run: () => {
			const ring = Array.from({ length: 8 }, (_, index) => ({
				r: index + 1,
				g: 0,
				b: 0,
				a: 255,
			}));
			const centre = { r: 9, g: 0, b: 0, a: 255 };
			const result = buildContextPreview({
				mode: "block",
				target: solid(1, 1, centre),
				neighbors: ring.map((color) => solid(1, 1, color)),
			});
			assert.equal(result.image.width, 3);
			assert.equal(result.image.height, 3);
			assert.deepEqual(
				result.report.neighborSlots.map((entry) => entry.source),
				Array.from({ length: 8 }, () => "image"),
			);
			const expected = [
				[ring[0], ring[1], ring[2]],
				[ring[3], centre, ring[4]],
				[ring[5], ring[6], ring[7]],
			];
			for (let y = 0; y < 3; y += 1) {
				for (let x = 0; x < 3; x += 1) {
					const color = expected[y]?.[x];
					assert.ok(color !== undefined);
					assertPixel(result.image, x, y, color, `ring cell (${x},${y})`);
				}
			}
		},
	},
	{
		name: "block context refuses more than eight neighbors",
		run: () => {
			const target = solid(1, 1, BLACK);
			throwsCode(
				() =>
					buildContextPreview({
						mode: "block",
						target,
						neighbors: Array.from({ length: 9 }, () => solid(1, 1, RED)),
					}),
				"INVALID_ARGUMENT",
				"nine neighbors are refused",
			);
			assert.equal(CONTEXT_NEIGHBOR_SLOTS.length, 8);
		},
	},
	{
		name: "procedural backfill is seed-keyed and byte-stable",
		run: () => {
			const target = solid(2, 2, BLACK);
			const options = {
				mode: "block" as const,
				target,
				backfill: "procedural" as const,
				seed: 7,
			};
			const first = buildContextPreview(options);
			const second = buildContextPreview(options);
			const changed = buildContextPreview({ ...options, seed: 8 });
			assert.deepEqual(first.image.pixels, second.image.pixels);
			assert.notDeepEqual(first.image.pixels, changed.image.pixels);
			assertPixel(first.image, 2, 2, BLACK, "centre is untouched");
			const ring = pixelAt(first.image, 0, 0);
			assert.equal(ring.r, ring.g, "procedural fill is gray");
			assert.equal(ring.g, ring.b, "procedural fill is gray");
			assert.ok(ring.r >= 96 && ring.r <= 135, "frozen gray band");
			assert.deepEqual(
				first.report.neighborSlots.map((entry) => entry.source),
				Array.from({ length: 8 }, () => "procedural"),
			);
		},
	},
	{
		name: "inventory context draws a beveled 18x18 slot around a scaled sprite",
		run: () => {
			const target = image(2, 2, [RED, WHITE, BLUE, BLACK]);
			const result = buildContextPreview({ mode: "inventory", target });
			assert.equal(result.image.width, 18);
			assert.equal(result.image.height, 18);
			assert.equal(result.report.slotOuter, 18);
			assert.equal(result.report.slotInner, 16);
			assertPixel(
				result.image,
				0,
				0,
				{ r: 0x8b, g: 0x8b, b: 0x8b, a: 255 },
				"top-left bevel",
			);
			assertPixel(
				result.image,
				17,
				17,
				{ r: 0x37, g: 0x37, b: 0x37, a: 255 },
				"bottom-right bevel",
			);
			assertPixel(result.image, 1, 1, RED, "sprite covers the inner cell");
			assertPixel(result.image, 1, 8, RED, "sprite top-left sample");
			assertPixel(result.image, 8, 1, RED, "sprite top-right at (8,1)");
			assertPixel(result.image, 1, 8 + 8, BLUE, "sprite bottom-left");
			assertPixel(result.image, 16, 16, BLACK, "sprite bottom-right");
		},
	},
	{
		name: "view scale multiplies panels with nearest-neighbor blocks",
		run: () => {
			const target = image(1, 1, [RED]);
			const result = buildContextPreview({
				mode: "inventory",
				target,
				scale: 2,
			});
			assert.equal(result.image.width, 36);
			assert.equal(result.image.height, 36);
			assertPixel(
				result.image,
				0,
				0,
				{ r: 0x8b, g: 0x8b, b: 0x8b, a: 255 },
				"two-pixel bevel",
			);
			assertPixel(
				result.image,
				1,
				1,
				{ r: 0x8b, g: 0x8b, b: 0x8b, a: 255 },
				"bevel block",
			);
			assertPixel(result.image, 2, 2, RED, "sprite begins after 2px bevel");
			assertPixel(result.image, 5, 5, RED, "nearest block");
			assertPixel(
				result.image,
				35,
				35,
				{ r: 0x37, g: 0x37, b: 0x37, a: 255 },
				"two-pixel shadow",
			);
		},
	},
	{
		name: "comparison reports colors, luminance and a byte-exact diff panel",
		run: () => {
			const reference = image(2, 1, [BLACK, WHITE]);
			const candidate = image(2, 1, [BLACK, RED]);
			const result = buildComparisonPreview({ reference, candidate });
			assert.equal(result.image.width, 8, "three panels and two separators");
			assert.equal(result.image.height, 1);
			assert.equal(result.report.colorCount.reference, 2);
			assert.equal(result.report.colorCount.candidate, 2);
			assert.deepEqual(result.report.luminance.reference, {
				mean: "127.500",
				contrast: 255,
				min: 0,
				max: 255,
			});
			assert.deepEqual(result.report.luminance.candidate, {
				mean: "38.000",
				contrast: 76,
				min: 0,
				max: 76,
			});
			assert.deepEqual(result.report.pixelDiff, {
				total: 2,
				differing: 1,
				ratio: "0.500000",
				maxChannelDelta: 255,
				meanChannelDelta: "63.750",
			});
			assertPixel(result.image, 0, 0, BLACK, "reference panel");
			assertPixel(result.image, 1, 0, WHITE, "reference panel");
			assertPixel(
				result.image,
				2,
				0,
				{ r: 0x37, g: 0x37, b: 0x37, a: 255 },
				"separator",
			);
			assertPixel(result.image, 3, 0, BLACK, "candidate panel");
			assertPixel(result.image, 4, 0, RED, "candidate panel");
			assertPixel(
				result.image,
				6,
				0,
				{ r: 0x40, g: 0x40, b: 0x40, a: 255 },
				"matching diff cell",
			);
			assertPixel(result.image, 7, 0, RED, "changed diff cell");
		},
	},
	{
		name: "comparison normalizes a differently sized candidate",
		run: () => {
			const reference = image(2, 1, [BLACK, WHITE]);
			const candidate = image(1, 1, [BLACK]);
			const result = buildComparisonPreview({ reference, candidate });
			assert.equal(result.report.colorCount.candidate, 1);
			assert.equal(result.report.pixelDiff.differing, 1);
			assert.equal(result.report.pixelDiff.ratio, "0.500000");
			assertPixel(result.image, 3, 0, BLACK, "sampled candidate");
			assertPixel(result.image, 4, 0, BLACK, "sampled candidate");
		},
	},
	{
		name: "a translucent candidate compares equal to itself using raw RGBA",
		run: () => {
			const half = { r: 200, g: 100, b: 50, a: 128 };
			const dim = { r: 10, g: 20, b: 30, a: 64 };
			const reference = image(2, 1, [half, dim]);
			const same = buildComparisonPreview({ reference, candidate: reference });
			assert.equal(
				same.report.pixelDiff.differing,
				0,
				"alpha is not blended away",
			);
			assert.equal(same.report.pixelDiff.maxChannelDelta, 0);
			assert.equal(same.report.pixelDiff.meanChannelDelta, "0.000");
			assert.equal(
				same.report.colorCount.reference,
				same.report.colorCount.candidate,
			);
			assert.deepEqual(
				same.report.luminance.reference,
				same.report.luminance.candidate,
			);
			assertPixel(
				same.image,
				6,
				0,
				{ r: 0x40, g: 0x40, b: 0x40, a: 255 },
				"same marker",
			);
			assertPixel(
				same.image,
				7,
				0,
				{ r: 0x40, g: 0x40, b: 0x40, a: 255 },
				"same marker",
			);
			assertPixel(
				same.image,
				3,
				0,
				{ r: 100, g: 50, b: 25, a: 255 },
				"panel still composites",
			);
			const again = buildComparisonPreview({ reference, candidate: reference });
			assert.deepEqual(
				same.image.pixels,
				again.image.pixels,
				"deterministic pixels",
			);
			assert.deepEqual(same.report, again.report);
			const alphaOnly = buildComparisonPreview({
				reference,
				candidate: image(2, 1, [half, { ...dim, a: 65 }]),
			});
			assert.equal(
				alphaOnly.report.pixelDiff.differing,
				1,
				"alpha alone is a difference",
			);
			assert.equal(alphaOnly.report.pixelDiff.maxChannelDelta, 1);
		},
	},
	{
		name: "comparison output is deterministic",
		run: () => {
			const reference = image(2, 2, [BLACK, WHITE, RED, BLUE]);
			const candidate = image(2, 2, [WHITE, WHITE, RED, BLACK]);
			const options = { reference, candidate, scale: 2 };
			const first = buildComparisonPreview(options);
			const second = buildComparisonPreview(options);
			assert.deepEqual(first.image.pixels, second.image.pixels);
			assert.deepEqual(first.report, second.report);
		},
	},
	{
		name: "invalid images and options are refused before synthesis",
		run: () => {
			throwsCode(
				() =>
					buildContextPreview({
						mode: "block",
						target: solid(1, 1, BLACK),
						neighbors: [{ pixels: new Uint8Array(2), width: 1, height: 1 }],
					}),
				"INVALID_ARGUMENT",
				"short pixel buffer",
			);
			throwsCode(
				() =>
					buildContextPreview({
						mode: "scene" as never,
						target: solid(1, 1, BLACK),
					}),
				"INVALID_ARGUMENT",
				"unknown mode",
			);
			throwsCode(
				() =>
					buildComparisonPreview({
						reference: solid(1, 1, BLACK),
						candidate: solid(1, 1, WHITE),
						scale: 0,
					}),
				"INVALID_ARGUMENT",
				"zero scale",
			);
		},
	},
	{
		name: "option parsers keep their frozen defaults and error codes",
		run: () => {
			assert.equal(parseContextMode("block"), "block");
			assert.equal(parseContextMode("inventory"), "inventory");
			assert.equal(parseContextBackfill(undefined), "gray");
			assert.equal(parseContextBackfill("procedural"), "procedural");
			assert.equal(parseContextSeed(undefined), 0);
			assert.equal(parseContextSeed("42"), 42);
			assert.equal(parseViewScale(undefined), 1);
			assert.equal(parseViewScale("16"), 16);
			throwsCode(
				() => parseContextMode("scene"),
				"INVALID_ARGUMENT",
				"unknown context mode",
			);
			throwsCode(
				() => parseContextBackfill("black"),
				"INVALID_ARGUMENT",
				"unknown backfill",
			);
			throwsCode(
				() => parseContextSeed("-1"),
				"INVALID_ARGUMENT",
				"negative seed",
			);
			throwsCode(
				() => parseViewScale("17"),
				"INVALID_ARGUMENT",
				"scale above 16",
			);
		},
	},
];
