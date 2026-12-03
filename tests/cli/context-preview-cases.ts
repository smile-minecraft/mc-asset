import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OutputStreams } from "../../src/cli/channels.ts";
import { type PreviewOptions, runPreview } from "../../src/cli/cmd-preview.ts";
import {
	addLayer,
	createCanvas,
	replaceLayerPixels,
} from "../../src/core/canvas.ts";
import { decodePng, encodePng } from "../../src/io/png.ts";

/** Runner-agnostic CLI assertions for the new preview modes. */

const BLACK = { r: 0, g: 0, b: 0, a: 255 };
const WHITE = { r: 255, g: 255, b: 255, a: 255 };
const RED = { r: 255, g: 0, b: 0, a: 255 };
const BLUE = { r: 0, g: 0, b: 255, a: 255 };

interface Envelope {
	success: boolean;
	result?: Record<string, unknown>;
	error?: { code?: string; message?: string };
}

interface PreviewRun {
	code: number;
	stdout: Uint8Array;
	stderr: string;
}

function captureStreams(): {
	streams: OutputStreams;
	stdout(): Uint8Array;
	stderrText(): string;
} {
	const out: Buffer[] = [];
	const err: Buffer[] = [];
	return {
		streams: {
			stdout: {
				write: (chunk) => {
					out.push(Buffer.from(chunk));
				},
			},
			stderr: {
				write: (chunk) => {
					err.push(Buffer.from(chunk));
				},
			},
		},
		stdout: () => new Uint8Array(Buffer.concat(out)),
		stderrText: () => Buffer.concat(err).toString("utf8"),
	};
}

async function preview(
	input: string | undefined,
	options: PreviewOptions,
): Promise<PreviewRun> {
	const capture = captureStreams();
	const code = await runPreview(input, options, true, capture.streams);
	return {
		code,
		stdout: capture.stdout(),
		stderr: capture.stderrText(),
	};
}

function envelope(result: PreviewRun): Envelope {
	return JSON.parse(Buffer.from(result.stdout).toString("utf8")) as Envelope;
}

function sha256(bytes: Uint8Array): string {
	return createHash("sha256").update(bytes).digest("hex");
}

function png(
	width: number,
	height: number,
	colors: readonly { r: number; g: number; b: number; a: number }[],
): Uint8Array {
	const canvas = createCanvas(width, height);
	const layer = addLayer(canvas, { id: "base" });
	const pixels = new Uint8Array(width * height * 4);
	for (let i = 0; i < colors.length; i += 1) {
		const color = colors[i] as { r: number; g: number; b: number; a: number };
		pixels[i * 4] = color.r;
		pixels[i * 4 + 1] = color.g;
		pixels[i * 4 + 2] = color.b;
		pixels[i * 4 + 3] = color.a;
	}
	replaceLayerPixels(canvas, layer.id, pixels);
	return encodePng(canvas);
}

async function fixture(
	body: (root: string, paths: Record<string, string>) => Promise<void>,
): Promise<void> {
	const root = await mkdtemp(join(tmpdir(), "mc-asset-context-"));
	const paths: Record<string, string> = {
		target: join(root, "target.png"),
		neighbor: join(root, "neighbor.png"),
		reference: join(root, "reference.png"),
		output: join(root, "out.png"),
		second: join(root, "second.png"),
	};
	try {
		await writeFile(paths.target, png(2, 2, [BLACK, WHITE, RED, BLUE]));
		await writeFile(paths.neighbor, png(2, 2, [RED, RED, RED, RED]));
		await writeFile(paths.reference, png(2, 2, [BLACK, WHITE, BLACK, WHITE]));
		await body(root, paths);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}

export const CONTEXT_PREVIEW_CLI_CASES = [
	{
		name: "preview --context block writes a deterministic PNG with a JSON report",
		async run() {
			await fixture(async (_root, paths) => {
				const options: PreviewOptions = {
					context: "block",
					contextBackfill: "procedural",
					seed: "7",
					viewScale: "2",
					output: paths.output,
				};
				const first = await preview(paths.target, options);
				assert.equal(first.code, 0);
				const body = envelope(first).result;
				assert.ok(body !== undefined);
				assert.equal(body.mode, "context-block");
				assert.equal(body.width, 12);
				assert.equal(body.height, 12);
				assert.equal(body.output, paths.output);
				const context = body.context as Record<string, unknown>;
				assert.equal(context.backfill, "procedural");
				assert.equal(context.seed, 7);
				assert.equal(context.scale, 2);
				const bytes = new Uint8Array(await readFile(paths.output));
				const decoded = decodePng(bytes);
				assert.equal(decoded.canvas.width, 12);
				assert.equal(decoded.canvas.height, 12);
				const again = await preview(paths.target, {
					...options,
					output: paths.second,
				});
				assert.equal(again.code, 0);
				assert.equal(
					sha256(bytes),
					sha256(new Uint8Array(await readFile(paths.second))),
					"same inputs and seed produce identical bytes",
				);
			});
		},
	},
	{
		name: "preview --context inventory mounts the slot report and PNG",
		async run() {
			await fixture(async (_root, paths) => {
				const result = await preview(paths.target, {
					context: "inventory",
					viewScale: "2",
					output: paths.output,
				});
				assert.equal(result.code, 0);
				const body = envelope(result).result;
				assert.ok(body !== undefined);
				assert.equal(body.mode, "context-inventory");
				assert.equal(body.width, 36);
				assert.equal(body.height, 36);
				const context = body.context as Record<string, unknown>;
				assert.equal(context.slotOuter, 18);
				assert.equal(context.slotInner, 16);
				assert.deepEqual(context.neighborSlots, []);
			});
		},
	},
	{
		name: "preview --compare-with writes a side-by-side PNG and unified metrics",
		async run() {
			await fixture(async (_root, paths) => {
				const result = await preview(paths.target, {
					compareWith: paths.reference,
					viewScale: "2",
					output: paths.output,
				});
				assert.equal(result.code, 0);
				const body = envelope(result).result;
				assert.ok(body !== undefined);
				assert.equal(body.mode, "compare");
				assert.equal(body.compareWith, "reference.png");
				assert.equal(body.width, 16);
				assert.equal(body.height, 4);
				const colors = body.colorCount as Record<string, unknown>;
				assert.equal(colors.reference, 2);
				assert.equal(colors.candidate, 4);
				const luminance = body.luminance as Record<string, unknown>;
				assert.equal(
					(luminance.reference as Record<string, unknown>).mean,
					"127.500",
				);
				const diff = body.pixelDiff as Record<string, unknown>;
				assert.equal(diff.total, 4);
				assert.equal(diff.differing, 2);
				assert.equal(diff.ratio, "0.500000");
				const decoded = decodePng(new Uint8Array(await readFile(paths.output)));
				assert.equal(decoded.canvas.width, 16);
				assert.equal(decoded.canvas.height, 4);
			});
		},
	},
	{
		name: "preview --compare-with compares translucent pixels by their raw RGBA",
		async run() {
			await fixture(async (_root, paths) => {
				const half = { r: 200, g: 100, b: 50, a: 128 };
				const dim = { r: 10, g: 20, b: 30, a: 64 };
				await writeFile(paths.target, png(2, 2, [half, dim, dim, half]));
				const first = await preview(paths.target, {
					compareWith: paths.target,
					output: paths.output,
				});
				assert.equal(first.code, 0);
				const body = envelope(first).result;
				assert.ok(body !== undefined);
				const diff = body.pixelDiff as Record<string, unknown>;
				assert.equal(diff.differing, 0);
				const colors = body.colorCount as Record<string, unknown>;
				assert.equal(colors.reference, colors.candidate);
				const second = await preview(paths.target, {
					compareWith: paths.target,
					output: paths.second,
				});
				assert.equal(second.code, 0);
				assert.equal(
					sha256(new Uint8Array(await readFile(paths.output))),
					sha256(new Uint8Array(await readFile(paths.second))),
					"same translucent input produces identical PNG bytes",
				);
			});
		},
	},
	{
		name: "preview --compare-with refuses context-only flags instead of ignoring them",
		async run() {
			await fixture(async (_root, paths) => {
				const conflicts: PreviewOptions[] = [
					{ compareWith: paths.reference, neighbors: [paths.neighbor] },
					{ compareWith: paths.reference, contextBackfill: "procedural" },
					{ compareWith: paths.reference, seed: "7" },
				];
				for (const conflict of conflicts) {
					const result = await preview(paths.target, {
						...conflict,
						output: paths.output,
					});
					assert.equal(result.code, 2);
					assert.equal(envelope(result).error?.code, "ARGUMENT_CONFLICT");
				}
			});
		},
	},
	{
		name: "preview --neighbor fills explicit ring slots before backfill",
		async run() {
			await fixture(async (_root, paths) => {
				const result = await preview(paths.target, {
					context: "block",
					neighbors: [paths.neighbor, paths.neighbor],
					output: paths.output,
				});
				assert.equal(result.code, 0);
				const body = envelope(result).result;
				assert.ok(body !== undefined);
				const context = body.context as Record<string, unknown>;
				const slots = context.neighborSlots as Array<Record<string, unknown>>;
				assert.equal(slots.length, 8);
				assert.deepEqual(
					slots.map((entry) => entry.source),
					["image", "image", "gray", "gray", "gray", "gray", "gray", "gray"],
				);
			});
		},
	},
	{
		name: "new preview modes refuse conflicts, missing channels and bad options",
		async run() {
			await fixture(async (_root, paths) => {
				const conflict = await preview(paths.target, {
					context: "block",
					compareWith: paths.reference,
					output: paths.output,
				});
				assert.equal(conflict.code, 2);
				assert.equal(envelope(conflict).error?.code, "ARGUMENT_CONFLICT");

				const neighborConflict = await preview(paths.target, {
					context: "inventory",
					neighbors: [paths.neighbor],
					output: paths.output,
				});
				assert.equal(neighborConflict.code, 2);
				assert.equal(
					envelope(neighborConflict).error?.code,
					"ARGUMENT_CONFLICT",
				);

				const noChannel = await preview(paths.target, {
					context: "block",
				});
				assert.equal(noChannel.code, 2);
				assert.equal(envelope(noChannel).error?.code, "OUTPUT_REQUIRED");

				const badMode = await preview(paths.target, {
					context: "scene",
					output: paths.output,
				});
				assert.equal(badMode.code, 2);
				assert.equal(envelope(badMode).error?.code, "INVALID_ARGUMENT");

				const refused = await preview(paths.target, {
					context: "block",
					neighbors: Array.from({ length: 9 }, () => paths.neighbor),
					output: paths.output,
				});
				assert.equal(refused.code, 2);
				assert.equal(envelope(refused).error?.code, "INVALID_ARGUMENT");
			});
		},
	},
	{
		name: "existing preview modes keep their envelopes and PNG bytes",
		async run() {
			await fixture(async (_root, paths) => {
				const fixturePng = join("tests", "cli", "fixtures", "px-8x8.png");
				const ascii = await preview(fixturePng, { ascii: true });
				assert.equal(ascii.code, 0);
				const asciiBody = envelope(ascii).result;
				assert.ok(asciiBody !== undefined);
				assert.equal(asciiBody.mode, "ascii");
				assert.ok(Array.isArray(asciiBody.ascii));

				const palette = await preview(fixturePng, { paletteMap: true });
				assert.equal(palette.code, 0);
				const paletteBody = envelope(palette).result;
				assert.ok(paletteBody !== undefined);
				assert.equal(paletteBody.mode, "palette-map");
				assert.equal(paletteBody.width, 8);
				assert.equal(paletteBody.height, 8);

				const scaled = await preview(fixturePng, {
					scale: "2",
					output: paths.output,
				});
				assert.equal(scaled.code, 0);
				assert.equal(envelope(scaled).result?.mode, "scale");
				assert.equal(
					decodePng(new Uint8Array(await readFile(paths.output))).canvas.width,
					16,
				);

				const nineSlice = await preview(fixturePng, {
					nineSlice: true,
					mcmeta: join("tests", "cli", "fixtures", "v04-nine-slice.mcmeta"),
				});
				assert.equal(nineSlice.code, 0);
				assert.equal(envelope(nineSlice).result?.mode, "nine-slice");
			});
		},
	},
];
