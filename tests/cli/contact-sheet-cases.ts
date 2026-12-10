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

/** Runner-agnostic contact-sheet assertions shared by bun:test and node:test. */

const DARK_BG = { r: 0x37, g: 0x37, b: 0x37, a: 255 };
const LIGHT_BG = { r: 0xc6, g: 0xc6, b: 0xc6, a: 255 };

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
	color: { r: number; g: number; b: number; a: number },
): Uint8Array {
	const canvas = createCanvas(width, height);
	const layer = addLayer(canvas, { id: "base" });
	const pixels = new Uint8Array(width * height * 4);
	for (let i = 0; i < width * height; i += 1) {
		pixels[i * 4] = color.r;
		pixels[i * 4 + 1] = color.g;
		pixels[i * 4 + 2] = color.b;
		pixels[i * 4 + 3] = color.a;
	}
	replaceLayerPixels(canvas, layer.id, pixels);
	return encodePng(canvas);
}

function pixelAt(
	canvasBytes: Uint8Array,
	x: number,
	y: number,
): { r: number; g: number; b: number; a: number } {
	const decoded = decodePng(canvasBytes);
	const pixels = decoded.canvas.layers[0]?.pixels;
	assert.ok(pixels !== undefined);
	const offset = (y * decoded.canvas.width + x) * 4;
	return {
		r: pixels[offset] as number,
		g: pixels[offset + 1] as number,
		b: pixels[offset + 2] as number,
		a: pixels[offset + 3] as number,
	};
}

async function fixture(
	body: (root: string, paths: Record<string, string>) => Promise<void>,
): Promise<void> {
	const root = await mkdtemp(join(tmpdir(), "mc-asset-contact-sheet-"));
	const paths: Record<string, string> = {
		a: join(root, "a.png"),
		b: join(root, "b.png"),
		output: join(root, "sheet.png"),
		second: join(root, "sheet2.png"),
	};
	try {
		await writeFile(paths.a, png(2, 2, { r: 255, g: 0, b: 0, a: 255 }));
		await writeFile(paths.b, png(2, 2, { r: 0, g: 0, b: 255, a: 255 }));
		await body(root, paths);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}

export const CONTACT_SHEET_CLI_CASES = [
	{
		name: "preview --contact-sheet --scale 4 writes a scaled sheet to --output",
		async run() {
			await fixture(async (_root, paths) => {
				const result = await preview("contact-sheet", {
					contactSheet: true,
					inputs: [paths.a],
					scale: "4",
					output: paths.output,
				});
				assert.equal(result.code, 0);
				const body = envelope(result).result;
				assert.ok(body !== undefined);
				assert.equal(body.mode, "contact-sheet");
				assert.equal(body.pageCount, 1);
				assert.deepEqual(body.files, [paths.output]);
				const bytes = new Uint8Array(await readFile(paths.output));
				const decoded = decodePng(bytes);
				assert.equal(decoded.canvas.width, 8);
				assert.equal(decoded.canvas.height, 40);
				const again = await preview("contact-sheet", {
					contactSheet: true,
					inputs: [paths.a],
					scale: "4",
					output: paths.second,
				});
				assert.equal(again.code, 0);
				assert.equal(
					sha256(bytes),
					sha256(new Uint8Array(await readFile(paths.second))),
					"same scale produces identical bytes",
				);
			});
		},
	},
	{
		name: "preview --contact-sheet --columns and --background combine with --scale",
		async run() {
			await fixture(async (_root, paths) => {
				const result = await preview("contact-sheet", {
					contactSheet: true,
					inputs: [paths.a, paths.b],
					scale: "2",
					columns: "1",
					background: "light",
					output: paths.output,
				});
				assert.equal(result.code, 0);
				const body = envelope(result).result;
				assert.ok(body !== undefined);
				assert.equal(body.pageCount, 1);
				const bytes = new Uint8Array(await readFile(paths.output));
				const decoded = decodePng(bytes);
				assert.equal(decoded.canvas.width, 4);
				assert.equal(decoded.canvas.height, 40);
				assert.deepEqual(pixelAt(bytes, 0, 4), LIGHT_BG);
			});
		},
	},
	{
		name: "preview --contact-sheet --pair-mode sequential combines with --scale",
		async run() {
			await fixture(async (_root, paths) => {
				const result = await preview("contact-sheet", {
					contactSheet: true,
					inputs: [paths.a, paths.b],
					scale: "2",
					pairMode: "sequential",
					output: paths.output,
				});
				assert.equal(result.code, 0);
				const bytes = new Uint8Array(await readFile(paths.output));
				const decoded = decodePng(bytes);
				assert.equal(decoded.canvas.width, 8);
				assert.equal(decoded.canvas.height, 20);
				assert.deepEqual(pixelAt(bytes, 0, 0), {
					r: 255,
					g: 0,
					b: 0,
					a: 255,
				});
				assert.deepEqual(pixelAt(bytes, 4, 0), {
					r: 0,
					g: 0,
					b: 255,
					a: 255,
				});
			});
		},
	},
	{
		name: "preview --contact-sheet multi-page --output/{page} combines with --scale",
		async run() {
			await fixture(async (root, _paths) => {
				const inputs: string[] = [];
				for (let i = 0; i < 60; i += 1) {
					const p = join(root, `f${i}.png`);
					await writeFile(p, png(16, 16, { r: 255, g: 0, b: 0, a: 255 }));
					inputs.push(p);
				}
				const templated = join(root, "sheet-{page}.png");
				const result = await preview("contact-sheet", {
					contactSheet: true,
					inputs,
					scale: "4",
					columns: "2",
					output: templated,
				});
				assert.equal(result.code, 0);
				const body = envelope(result).result;
				assert.ok(body !== undefined);
				assert.equal(body.pageCount, 3);
				assert.deepEqual(body.files, [
					join(root, "sheet-1.png"),
					join(root, "sheet-2.png"),
					join(root, "sheet-3.png"),
				]);
				for (const page of [1, 2, 3]) {
					const decoded = decodePng(
						new Uint8Array(await readFile(join(root, `sheet-${page}.png`))),
					);
					assert.equal(decoded.canvas.width, 128);
					assert.equal(decoded.canvas.height, 960);
				}
			});
		},
	},
	{
		name: "preview modes other than contact-sheet still conflict with --scale",
		async run() {
			await fixture(async (_root, paths) => {
				const conflicts: PreviewOptions[] = [
					{ ascii: true, scale: "2" },
					{ paletteMap: true, scale: "2" },
					{ nineSlice: true, scale: "2" },
					{ context: "block", scale: "2", output: paths.output },
					{ compareWith: paths.b, scale: "2", output: paths.output },
					{
						contactSheet: true,
						inputs: [paths.a],
						ascii: true,
						scale: "2",
						output: paths.output,
					},
				];
				for (const conflict of conflicts) {
					const input =
						conflict.contactSheet === true ? "contact-sheet" : paths.a;
					const result = await preview(input, conflict);
					assert.equal(result.code, 2);
					assert.equal(envelope(result).error?.code, "ARGUMENT_CONFLICT");
				}

				const scaled = await preview(paths.a, {
					scale: "2",
					output: paths.output,
				});
				assert.equal(scaled.code, 0);
				assert.equal(envelope(scaled).result?.mode, "scale");
				const decoded = decodePng(new Uint8Array(await readFile(paths.output)));
				assert.equal(decoded.canvas.width, 4);
				assert.equal(decoded.canvas.height, 4);
			});
		},
	},
	{
		name: "preview --contact-sheet --scale keeps the dark background by default",
		async run() {
			await fixture(async (_root, paths) => {
				const result = await preview("contact-sheet", {
					contactSheet: true,
					inputs: [paths.a],
					scale: "2",
					output: paths.output,
				});
				assert.equal(result.code, 0);
				const bytes = new Uint8Array(await readFile(paths.output));
				assert.deepEqual(pixelAt(bytes, 0, 4), DARK_BG);
			});
		},
	},
];
