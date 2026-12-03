/** Deterministic benchmark for optimizePng auto. Run with: bun scripts/bench/png-optimize.ts */
import { createHash } from "node:crypto";
import { deflateZlib } from "../../src/io/deflate.ts";
import { assemblePng, encodeIhdr } from "../../src/io/png-chunks.ts";
import { optimizePng } from "../../src/io/png-optimize.ts";

type Pattern = "solid" | "palette16" | "manyColors" | "transparent";

const SIZES = [64, 128, 256] as const;
const PATTERNS: readonly Pattern[] = [
	"solid",
	"palette16",
	"manyColors",
	"transparent",
];
const WARMUP_RUNS = 2;
const TIMED_RUNS = 9;

const PALETTE = [
	[24, 48, 96, 255],
	[128, 32, 64, 255],
	[32, 128, 64, 255],
	[192, 160, 32, 255],
	[64, 64, 64, 255],
	[240, 240, 240, 255],
	[16, 192, 192, 255],
	[176, 64, 192, 255],
	[96, 96, 96, 255],
	[208, 112, 48, 255],
	[48, 96, 160, 255],
	[160, 32, 160, 255],
	[80, 176, 80, 255],
	[224, 208, 96, 255],
	[112, 112, 112, 255],
	[8, 8, 8, 255],
] as const;

function nextRandom(state: number): number {
	return (Math.imul(state, 1664525) + 1013904223) >>> 0;
}

function makePixels(size: number, pattern: Pattern): Uint8Array {
	const pixels = new Uint8Array(size * size * 4);
	let state = 0x51f0_1234;
	for (let y = 0; y < size; y += 1) {
		for (let x = 0; x < size; x += 1) {
			const offset = (y * size + x) * 4;
			const index = y * size + x;
			switch (pattern) {
				case "solid":
					pixels[offset] = 47;
					pixels[offset + 1] = 91;
					pixels[offset + 2] = 171;
					pixels[offset + 3] = 255;
					break;
				case "palette16": {
					state = nextRandom(state);
					const entry = PALETTE[state % PALETTE.length] as readonly number[];
					pixels[offset] = entry[0] as number;
					pixels[offset + 1] = entry[1] as number;
					pixels[offset + 2] = entry[2] as number;
					pixels[offset + 3] = entry[3] as number;
					break;
				}
				case "manyColors":
					pixels[offset] = index & 0xff;
					pixels[offset + 1] = (index >>> 8) & 0xff;
					pixels[offset + 2] = (Math.imul(index, 37) + 11) & 0xff;
					pixels[offset + 3] = 255;
					break;
				case "transparent":
					pixels[offset] = (Math.imul(x, 17) + Math.imul(y, 7)) & 0xff;
					pixels[offset + 1] = (Math.imul(x, 5) + Math.imul(y, 19)) & 0xff;
					pixels[offset + 2] = (Math.imul(x, 29) + Math.imul(y, 11)) & 0xff;
					pixels[offset + 3] = (Math.imul(x, 3) + Math.imul(y, 5)) & 0xff;
					break;
			}
		}
	}
	return pixels;
}

function makePng(size: number, pattern: Pattern): Uint8Array {
	const rowBytes = size * 4;
	const raw = new Uint8Array((rowBytes + 1) * size);
	const pixels = makePixels(size, pattern);
	for (let y = 0; y < size; y += 1) {
		const rowStart = y * (rowBytes + 1);
		raw[rowStart] = 0;
		raw.set(pixels.subarray(y * rowBytes, (y + 1) * rowBytes), rowStart + 1);
	}
	return assemblePng([
		{ type: "IHDR", data: encodeIhdr(size, size, 8, 6) },
		{ type: "IDAT", data: deflateZlib(raw, "default") },
		{ type: "IEND", data: new Uint8Array(0) },
	]);
}

function sha256(value: Uint8Array | string): string {
	return createHash("sha256")
		.update(typeof value === "string" ? value : Buffer.from(value))
		.digest("hex");
}

function median(values: readonly number[]): number {
	const sorted = [...values].sort((a, b) => a - b);
	const middle = sorted.length >> 1;
	return sorted.length % 2 === 1
		? (sorted[middle] as number)
		: ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
}

function main(): void {
	const snapshot = process.argv.includes("--snapshot");
	for (const size of SIZES) {
		for (const pattern of PATTERNS) {
			const input = makePng(size, pattern);
			for (let run = 0; run < WARMUP_RUNS; run += 1)
				optimizePng(input, { mode: "auto" });
			if (snapshot) {
				const result = optimizePng(input, { mode: "auto" });
				console.log(
					[
						`${size}x${size}/${pattern}`,
						`input=${input.length}`,
						`output=${result.bytes.length}`,
						`bytesSha256=${sha256(result.bytes)}`,
						`reportSha256=${sha256(JSON.stringify(result.report))}`,
						`status=${result.report.status}`,
						`selected=${result.report.candidates.find((item) => item.selected)?.mode ?? "none"}`,
					].join(" "),
				);
				continue;
			}
			const samples: number[] = [];
			for (let run = 0; run < TIMED_RUNS; run += 1) {
				const start = performance.now();
				const result = optimizePng(input, { mode: "auto" });
				samples.push(performance.now() - start);
				if (run === 0 && result.bytes.length === 0)
					throw new Error("Empty output.");
			}
			const sorted = [...samples].sort((a, b) => a - b);
			console.log(
				[
					`${size}x${size}/${pattern}`.padEnd(24),
					`median=${median(samples).toFixed(3)}ms`,
					`min=${(sorted[0] as number).toFixed(3)}ms`,
					`max=${(sorted[sorted.length - 1] as number).toFixed(3)}ms`,
					`runs=${TIMED_RUNS}`,
				].join(" "),
			);
		}
	}
}

main();
