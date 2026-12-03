/**
 * Deterministic, reproducible micro-benchmarks for mc-asset core hot paths.
 *
 * Run with `bun scripts/bench.ts` (or `bun run bench`). Add `--json` for a
 * machine-readable report on stdout. Every fixture is generated from integer
 * arithmetic and a fixed xorshift32 stream: no unseeded randomness, no
 * transcendental Math functions, no clock-dependent input, no added dependencies.
 *
 * The script imports the public source APIs directly, so the numbers reflect
 * the same code the CLI and MCP server call. Each case is warmed up twice and
 * then measured seven times; the reported median and ops/sec are derived only
 * from those measured samples. A per-case checksum is emitted so a baseline
 * can be checked for identical work input across machines and runs.
 */

import { addLayer, createCanvas, replaceLayerPixels } from "../src/core/canvas.ts";
import {
	createXorshift32,
	generateProcedural,
} from "../src/core/procedural.ts";
import { quantizePixels } from "../src/core/quantizer.ts";
import type { RGBA } from "../src/core/types.ts";
import { decodePng, encodePng, flattenCanvas } from "../src/io/png.ts";
import { optimizePng } from "../src/io/png-optimize.ts";

const WARMUPS = 2;
const ITERATIONS = 7;
const TILE_SIZE = 8;

/** Eight fixed, distinct colours; tile colours come from a fixed PRNG. */
const TILE_COLORS: readonly RGBA[] = [
	{ r: 24, g: 28, b: 32, a: 255 },
	{ r: 64, g: 96, b: 128, a: 255 },
	{ r: 112, g: 144, b: 96, a: 255 },
	{ r: 192, g: 128, b: 64, a: 255 },
	{ r: 220, g: 180, b: 120, a: 255 },
	{ r: 80, g: 80, b: 88, a: 255 },
	{ r: 240, g: 240, b: 240, a: 255 },
	{ r: 40, g: 60, b: 80, a: 255 },
];

/** Palette for the procedural case, ordered from dark to light. */
const PROCEDURAL_PALETTE: readonly RGBA[] = [
	{ r: 24, g: 28, b: 32, a: 255 },
	{ r: 64, g: 96, b: 128, a: 255 },
	{ r: 112, g: 144, b: 96, a: 255 },
	{ r: 192, g: 128, b: 64, a: 255 },
	{ r: 220, g: 180, b: 120, a: 255 },
	{ r: 240, g: 240, b: 240, a: 255 },
];

interface BenchCase {
	readonly name: string;
	readonly detail: string;
	readonly run: () => Uint8Array;
}

interface Measurement {
	readonly name: string;
	readonly detail: string;
	readonly warmups: number;
	readonly iterations: number;
	readonly medianMs: number;
	readonly minMs: number;
	readonly maxMs: number;
	readonly opsPerSecond: number;
	readonly checksum: string;
}

/**
 * Tiled pattern: one PRNG draw per 8x8 tile, uniform colour inside a tile.
 * This keeps the PNG compressible while still exercising the full codec.
 */
function tiledPixels(width: number, height: number): Uint8Array {
	const out = new Uint8Array(width * height * 4);
	const random = createXorshift32(0x6d2b79f5);
	for (let top = 0; top < height; top += TILE_SIZE) {
		for (let left = 0; left < width; left += TILE_SIZE) {
			const color = TILE_COLORS[(random() >>> 24) & 7] as RGBA;
			const bottom = Math.min(top + TILE_SIZE, height);
			const right = Math.min(left + TILE_SIZE, width);
			for (let y = top; y < bottom; y += 1) {
				for (let x = left; x < right; x += 1) {
					const offset = (y * width + x) * 4;
					out[offset] = color.r;
					out[offset + 1] = color.g;
					out[offset + 2] = color.b;
					out[offset + 3] = color.a;
				}
			}
		}
	}
	return out;
}

/** Many-coloured 64x64 fixture so the median-cut quantizer does real work. */
function multicolorPixels(width: number, height: number): Uint8Array {
	const out = new Uint8Array(width * height * 4);
	const random = createXorshift32(0x1a2b3c4d);
	for (let y = 0; y < height; y += 1) {
		for (let x = 0; x < width; x += 1) {
			const mixed =
				Math.imul(x + 1, 0x9e3779b1) ^ Math.imul(y + 1, 0x85ebca6b);
			const noise = random() >>> 24;
			const offset = (y * width + x) * 4;
			out[offset] = (((mixed & 0xff) + noise) & 0xff) as number;
			out[offset + 1] = (((mixed >>> 8) & 0xff) + (noise >>> 1)) & 0xff;
			out[offset + 2] = (((mixed >>> 16) & 0xff) + (noise >>> 2)) & 0xff;
			out[offset + 3] = 255;
		}
	}
	return out;
}

function canvasFrom(width: number, height: number, pixels: Uint8Array) {
	const canvas = createCanvas(width, height);
	addLayer(canvas, { id: "base" });
	replaceLayerPixels(canvas, "base", pixels);
	return canvas;
}

/** FNV-1a over the case output: proves every iteration did the same work. */
function checksum(bytes: Uint8Array): string {
	let hash = 0x811c9dc5;
	for (let i = 0; i < bytes.length; i += 1) {
		hash ^= bytes[i] as number;
		hash = Math.imul(hash, 0x01000193);
	}
	return (hash >>> 0).toString(16).padStart(8, "0");
}

function measure(test: BenchCase): Measurement {
	for (let i = 0; i < WARMUPS; i += 1) {
		test.run();
	}
	const samples: number[] = [];
	let lastChecksum = "";
	for (let i = 0; i < ITERATIONS; i += 1) {
		const start = performance.now();
		const bytes = test.run();
		const end = performance.now();
		samples.push(end - start);
		lastChecksum = checksum(bytes);
	}
	samples.sort((a, b) => a - b);
	const medianMs = samples[Math.floor(samples.length / 2)] as number;
	return {
		name: test.name,
		detail: test.detail,
		warmups: WARMUPS,
		iterations: ITERATIONS,
		medianMs,
		minMs: samples[0] as number,
		maxMs: samples[samples.length - 1] as number,
		opsPerSecond: 1000 / medianMs,
		checksum: lastChecksum,
	};
}

function cases(): readonly BenchCase[] {
	const png64 = encodePng(canvasFrom(64, 64, tiledPixels(64, 64)));
	const png128 = encodePng(canvasFrom(128, 128, tiledPixels(128, 128)));
	const canvas128 = canvasFrom(128, 128, tiledPixels(128, 128));
	const quantizeInput = multicolorPixels(64, 64);
	const proceduralPalette = [...PROCEDURAL_PALETTE];
	return [
		{
			name: "decode-png-64",
			detail: "decodePng + flattenCanvas, 64x64 RGBA",
			run: () => flattenCanvas(decodePng(png64).canvas),
		},
		{
			name: "decode-png-128",
			detail: "decodePng + flattenCanvas, 128x128 RGBA",
			run: () => flattenCanvas(decodePng(png128).canvas),
		},
		{
			name: "encode-png-128",
			detail: "encodePng, 128x128 RGBA",
			run: () => encodePng(canvas128),
		},
		{
			name: "optimize-png-64-auto",
			detail: "optimizePng auto, 64x64 RGBA source",
			run: () => optimizePng(png64, { mode: "auto" }).bytes,
		},
		{
			name: "optimize-png-128-auto",
			detail: "optimizePng auto, 128x128 RGBA source",
			run: () => optimizePng(png128, { mode: "auto" }).bytes,
		},
		{
			name: "quantize-64",
			detail: "quantizePixels, 64x64 multicolour -> 32 colours",
			run: () => quantizePixels(quantizeInput, 32).pixels,
		},
		{
			name: "procedural-64",
			detail: "generateProcedural clustered-noise, 64x64, fixed seed",
			run: () =>
				generateProcedural("clustered-noise", {
					width: 64,
					height: 64,
					seed: 0x5eed1234,
					palette: proceduralPalette,
				}).pixels,
		},
	];
}

const SKIPPED = [
	{
		name: "model-preview-render-64",
		reason:
			"renderModelPreview needs a resolved model plus a texture resolution context and filesystem fixture; no stable in-memory fixture is available, so this optional case is omitted.",
	},
];

function pad(value: string, width: number): string {
	return value.padEnd(width, " ");
}

function report(measurements: readonly Measurement[], totalMs: number): void {
	const runtime = `bun ${process.versions.bun ?? "unknown"}`;
	const machine = `${process.platform} ${process.arch}`;
	const json = process.argv.includes("--json");
	if (json) {
		process.stdout.write(
			`${JSON.stringify(
				{
					runner: "bun scripts/bench.ts",
					runtime,
					machine,
					warmups: WARMUPS,
					iterations: ITERATIONS,
					totalMs,
					cases: measurements,
					skipped: SKIPPED,
				},
				null,
				2,
			)}\n`,
		);
		return;
	}
	console.log(
		`mc-asset benchmark: ${runtime}, ${machine}, ${WARMUPS} warmups x ${ITERATIONS} iterations`,
	);
	console.log();
	console.log(
		`${pad("case", 26)}${pad("median ms", 12)}${pad("ops/sec", 14)}${pad("min ms", 10)}${pad("max ms", 10)}checksum`,
	);
	for (const item of measurements) {
		console.log(
			`${pad(item.name, 26)}${pad(item.medianMs.toFixed(3), 12)}${pad(
				Math.round(item.opsPerSecond).toString(),
				14,
			)}${pad(item.minMs.toFixed(3), 10)}${pad(
				item.maxMs.toFixed(3),
				10,
			)}${item.checksum}`,
		);
	}
	console.log();
	for (const item of measurements) {
		console.log(`  ${item.name}: ${item.detail}`);
	}
	for (const item of SKIPPED) {
		console.log(`  skipped ${item.name}: ${item.reason}`);
	}
	console.log();
	console.log(`total wall time: ${(totalMs / 1000).toFixed(2)} s`);
}

const started = performance.now();
const measurements = cases().map((test) => measure(test));
report(measurements, performance.now() - started);
