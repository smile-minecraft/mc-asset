/**
 * Deterministic before/after benchmark for the palette quantization hot path.
 *
 * Run from the repository root:
 *   bun scripts/bench/quantize.ts
 *
 * Every fixture is generated from fixed integers (no Math.random, no
 * transcendental functions). Each case prints the median millisecond time
 * after two warm-up runs plus at least five measured runs, together with a
 * SHA-256 digest of the palette, the mapped pixels and the indices so that an
 * optimization can be proven byte-identical.
 */

import { createHash } from "node:crypto";
import { quantizePixels } from "../../src/core/quantizer.ts";
import {
	quantizePixelsWithPalette,
	quantizePixelsWithReservedColors,
} from "../../src/core/quantize-palette.ts";
import { generateProcedural } from "../../src/core/procedural.ts";
import type { RGBA } from "../../src/core/types.ts";

const WARMUP = 2;
const ITERATIONS = 5;

function sha256(parts: Array<Uint8Array | string>): string {
	const hash = createHash("sha256");
	for (const part of parts) {
		hash.update(typeof part === "string" ? part : Buffer.from(part));
	}
	return hash.digest("hex");
}

function colorKey(color: RGBA): number {
	return (
		color.r * 16777216 +
		color.g * 65536 +
		color.b * 256 +
		color.a
	);
}

/** 4096 distinct colors: (r,g) alone identifies the index. */
function manyColors(): RGBA[] {
	const out: RGBA[] = [];
	for (let i = 0; i < 4096; i += 1) {
		out.push({
			r: i & 255,
			g: (i >>> 8) & 255,
			b: ((i * 73) >>> 3) & 255,
			a: i % 4 === 0 ? 255 : 180 + (i % 61),
		});
	}
	return out;
}

/** Fill a buffer with colors chosen by a fixed coprime stride. */
function fillFrom(
	width: number,
	height: number,
	colors: RGBA[],
	stride: number,
): Uint8Array {
	const total = width * height;
	const out = new Uint8Array(total * 4);
	const seen = new Set<number>();
	for (let i = 0; i < total; i += 1) {
		const color = colors[(i * stride) % colors.length] as RGBA;
		seen.add(colorKey(color));
		const base = i * 4;
		out[base] = color.r;
		out[base + 1] = color.g;
		out[base + 2] = color.b;
		out[base + 3] = color.a;
	}
	if (seen.size !== colors.length && colors.length <= total) {
		throw new Error(`fixture covers ${seen.size} of ${colors.length} colors`);
	}
	return out;
}

/** A small palette with fully transparent and partially transparent colors. */
function fewColors(): RGBA[] {
	return [
		{ r: 0, g: 0, b: 0, a: 0 },
		{ r: 255, g: 0, b: 0, a: 128 },
		{ r: 0, g: 255, b: 0, a: 255 },
		{ r: 0, g: 0, b: 255, a: 64 },
		{ r: 255, g: 255, b: 0, a: 255 },
		{ r: 255, g: 0, b: 255, a: 0 },
		{ r: 0, g: 255, b: 255, a: 192 },
		{ r: 128, g: 128, b: 128, a: 255 },
	];
}

/** 1024 distinct colors spanning all 256 alpha levels. */
function alphaColors(): RGBA[] {
	const out: RGBA[] = [];
	for (let i = 0; i < 1024; i += 1) {
		out.push({
			r: i & 255,
			g: (i >>> 3) & 255,
			b: (i * 41) & 255,
			a: i & 255,
		});
	}
	return out;
}

function median(values: number[]): number {
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[(sorted.length - 1) >> 1] as number;
}

function measure(label: string, run: () => unknown, digest: () => string): void {
	for (let i = 0; i < WARMUP; i += 1) {
		run();
	}
	const samples: number[] = [];
	for (let i = 0; i < ITERATIONS; i += 1) {
		const start = performance.now();
		run();
		samples.push(performance.now() - start);
	}
	const hash = digest();
	console.log(
		`${label.padEnd(34)} median ${median(samples).toFixed(3)} ms  min ${Math.min(...samples).toFixed(3)} ms  sha256 ${hash}`,
	);
}

const many = manyColors();
const few = fewColors();
const alpha = alphaColors();

const fixtures = {
	quantize128Many: fillFrom(128, 128, many, 4093),
	quantize64Many: fillFrom(64, 64, many, 4093),
	quantize128Few: fillFrom(128, 128, few, 3),
	quantize128Alpha: fillFrom(128, 128, alpha, 1023),
};

const palette256 = many.slice(0, 256);
const reservedColors = [
	{ r: 7, g: 7, b: 7, a: 1 },
	{ r: 250, g: 250, b: 250, a: 254 },
];
const fixedPaletteFixtures = {
	paletteMap128: fillFrom(128, 128, palette256, 4093),
	reserved128: fillFrom(
		128,
		128,
		[...palette256, ...reservedColors],
		223,
	),
};

for (const [name, pixels] of Object.entries(fixtures)) {
	measure(
		name,
		() => quantizePixels(pixels, 256),
		() => {
			const result = quantizePixels(pixels, 256);
			return sha256([
				JSON.stringify(result.palette),
				result.pixels,
				new Uint8Array(result.indices.buffer),
			]);
		},
	);
}

for (const [name, pixels] of Object.entries(fixedPaletteFixtures)) {
	const run = name === "paletteMap128"
		? () => quantizePixelsWithPalette(pixels, palette256)
		: () => quantizePixelsWithReservedColors(pixels, 256, reservedColors);
	measure(
		name,
		run,
		() => {
			const result = run() as ReturnType<typeof quantizePixels>;
			return sha256([
				JSON.stringify(result.palette),
				result.pixels,
				new Uint8Array(result.indices.buffer),
			]);
		},
	);
}

const proceduralPalette = many.slice(0, 16);
measure(
	"procedural128Noise",
	() =>
		generateProcedural("noise", {
			width: 128,
			height: 128,
			seed: 0x1234abcd,
			palette: proceduralPalette,
		}),
	() => {
		const result = generateProcedural("noise", {
			width: 128,
			height: 128,
			seed: 0x1234abcd,
			palette: proceduralPalette,
		});
		return sha256([result.pixels]);
	},
);

measure(
	"procedural128Veins",
	() =>
		generateProcedural("veins", {
			width: 128,
			height: 128,
			seed: 0x1234abcd,
			palette: proceduralPalette,
		}),
	() => {
		const result = generateProcedural("veins", {
			width: 128,
			height: 128,
			seed: 0x1234abcd,
			palette: proceduralPalette,
		});
		return sha256([result.pixels]);
	},
);
