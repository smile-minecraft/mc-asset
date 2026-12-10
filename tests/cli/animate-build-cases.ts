import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	addLayer,
	createCanvas,
	replaceLayerPixels,
} from "../../src/core/canvas.ts";
import { encodePng } from "../../src/io/png.ts";

import { runCliInProcess } from "../support/cli-runner.ts";

/**
 * Shared Phase 2 pipeline cases: sheet+mcmeta APNG preview, animate build,
 * and mcmeta auto frame-size. Both bun:test and node:test wrappers run them.
 */

function parseChunks(
	bytes: Uint8Array,
): Array<{ type: string; data: Uint8Array }> {
	const out = [];
	let off = 8;
	while (off + 8 <= bytes.length) {
		const len =
			(bytes[off] << 24) |
			(bytes[off + 1] << 16) |
			(bytes[off + 2] << 8) |
			bytes[off + 3];
		const type = String.fromCharCode(
			bytes[off + 4],
			bytes[off + 5],
			bytes[off + 6],
			bytes[off + 7],
		);
		out.push({ type, data: bytes.subarray(off + 8, off + 8 + len) });
		off += 8 + len + 4;
	}
	return out;
}

interface CliResult {
	code: number;
	stdout: Uint8Array;
	stderr: string;
}

const RED = { r: 255, g: 0, b: 0, a: 255 };
const GREEN = { r: 0, g: 255, b: 0, a: 255 };
const BLUE = { r: 0, g: 0, b: 255, a: 255 };

function run(args: string[]): Promise<CliResult> {
	return runCliInProcess(args);
}

function envelope(result: CliResult): {
	success: boolean;
	result?: Record<string, unknown>;
	error?: { code?: string };
} {
	return JSON.parse(Buffer.from(result.stdout).toString("utf8").trim()) as {
		success: boolean;
		result?: Record<string, unknown>;
		error?: { code?: string };
	};
}

function solidPng(color: typeof RED, size = 2): Uint8Array {
	const canvas = createCanvas(size, size);
	const layer = addLayer(canvas, { id: "base" });
	const pixels = new Uint8Array(size * size * 4);
	for (let i = 0; i < size * size; i += 1) {
		pixels[i * 4] = color.r;
		pixels[i * 4 + 1] = color.g;
		pixels[i * 4 + 2] = color.b;
		pixels[i * 4 + 3] = color.a;
	}
	replaceLayerPixels(canvas, layer.id, pixels);
	return encodePng(canvas);
}

const GRID_RED = `[palette]
R = #FF0000FF

[grid]
RR
RR
`;
const GRID_GREEN = `[palette]
G = #00FF00FF

[grid]
GG
GG
`;

async function withRoot(body: (root: string) => Promise<void>): Promise<void> {
	const root = await mkdtemp(join(tmpdir(), "mc-asset-phase2-"));
	try {
		await body(root);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}

export interface Phase2Case {
	name: string;
	run(): Promise<void>;
}

export const PHASE2_CASES: Phase2Case[] = [
	{
		name: "animate preview <sheet> --mcmeta --format apng infers square frames",
		async run() {
			await withRoot(async (root) => {
				const sheet = join(root, "sheet.png");
				// 2x4 sheet: two 2x2 frames stacked (red over green)
				const canvas = createCanvas(2, 4);
				const layer = addLayer(canvas, { id: "base" });
				const pixels = new Uint8Array(2 * 4 * 4);
				for (let i = 0; i < 4; i += 1) {
					pixels[i * 4] = RED.r;
					pixels[i * 4 + 1] = RED.g;
					pixels[i * 4 + 2] = RED.b;
					pixels[i * 4 + 3] = RED.a;
				}
				for (let i = 4; i < 8; i += 1) {
					pixels[i * 4] = GREEN.r;
					pixels[i * 4 + 1] = GREEN.g;
					pixels[i * 4 + 2] = GREEN.b;
					pixels[i * 4 + 3] = GREEN.a;
				}
				replaceLayerPixels(canvas, layer.id, pixels);
				await writeFile(sheet, encodePng(canvas));
				const mcmeta = join(root, "animation.mcmeta");
				await writeFile(
					mcmeta,
					'{"animation":{"frametime":2,"frames":[1,0]}}\n',
				);
				const out = join(root, "preview.png");
				const result = await run([
					"--json",
					"animate",
					"preview",
					sheet,
					"--mcmeta",
					mcmeta,
					"--format",
					"apng",
					"--output",
					out,
				]);
				assert.strictEqual(
					result.code,
					0,
					Buffer.from(result.stdout).toString() + result.stderr,
				);
				const bytes = await readFile(out);
				const chunks = parseChunks(bytes);
				const acTL = chunks.find((c) => c.type === "acTL");
				assert.ok(acTL !== undefined, "acTL present");
				assert.strictEqual(
					((acTL.data[0] ?? 0) << 24) |
						((acTL.data[1] ?? 0) << 16) |
						((acTL.data[2] ?? 0) << 8) |
						(acTL.data[3] ?? 0),
					2,
				);
				assert.ok(chunks.some((c) => c.type === "fcTL"));
			});
		},
	},
	{
		name: "animate preview <sheet> respects mcmeta width/height",
		async run() {
			await withRoot(async (root) => {
				const sheet = join(root, "sheet.png");
				const canvas = createCanvas(2, 4);
				const layer = addLayer(canvas, { id: "base" });
				const pixels = new Uint8Array(2 * 4 * 4);
				pixels.fill(255);
				replaceLayerPixels(canvas, layer.id, pixels);
				await writeFile(sheet, encodePng(canvas));
				const mcmeta = join(root, "animation.mcmeta");
				await writeFile(
					mcmeta,
					'{"animation":{"width":2,"height":2,"frametime":1}}\n',
				);
				const out = join(root, "o.png");
				const result = await run([
					"--json",
					"animate",
					"preview",
					sheet,
					"--mcmeta",
					mcmeta,
					"--format",
					"apng",
					"--output",
					out,
				]);
				assert.strictEqual(
					result.code,
					0,
					Buffer.from(result.stdout).toString() + result.stderr,
				);
				assert.strictEqual(envelope(result).result?.frameCount, 2);
			});
		},
	},
	{
		name: "animate build --grids writes sheet, mcmeta, and APNG",
		async run() {
			await withRoot(async (root) => {
				const g1 = join(root, "a.grid");
				const g2 = join(root, "b.grid");
				await writeFile(g1, GRID_RED);
				await writeFile(g2, GRID_GREEN);
				const sheetOut = join(root, "sheet.png");
				const mcmetaOut = join(root, "sheet.png.mcmeta");
				const apngOut = join(root, "preview.png");
				const result = await run([
					"--json",
					"animate",
					"build",
					"--grids",
					g1,
					"--grids",
					g2,
					"--output",
					sheetOut,
					"--output-mcmeta",
					mcmetaOut,
					"--output-apng",
					apngOut,
					"--frametime",
					"3",
				]);

				assert.strictEqual(result.code, 0, result.stderr);
				const doc = JSON.parse(await readFile(mcmetaOut, "utf8")) as {
					animation: { frametime: number; frames: number[] };
				};
				assert.strictEqual(doc.animation.frametime, 3);
				assert.deepStrictEqual(doc.animation.frames, [0, 1]);
				const apng = parseChunks(await readFile(apngOut));
				assert.ok(apng.some((c) => c.type === "acTL"));
				// OUTPUT_EXISTS without --force
				const again = await run([
					"--json",
					"animate",
					"build",
					"--grids",
					g1,
					"--grids",
					g2,
					"--output",
					sheetOut,
					"--output-mcmeta",
					mcmetaOut,
				]);
				assert.notStrictEqual(again.code, 0, again.stderr);
			});
		},
	},
	{
		name: "animate build --frames-dir natural order mixes .png",
		async run() {
			await withRoot(async (root) => {
				const dir = join(root, "frames");
				await mkdir(dir, { recursive: true });
				await writeFile(join(dir, "frame10.png"), solidPng(BLUE));
				await writeFile(join(dir, "frame2.png"), solidPng(GREEN));
				await writeFile(join(dir, "frame1.grid"), GRID_RED);
				const sheetOut = join(root, "sheet.png");
				const mcmetaOut = join(root, "m.mcmeta");
				const result = await run([
					"--json",
					"animate",
					"build",
					"--frames-dir",
					dir,
					"--output",
					sheetOut,
					"--output-mcmeta",
					mcmetaOut,
				]);
				assert.strictEqual(result.code, 0, result.stderr);
				const report = envelope(result).result;
				assert.strictEqual(report?.frameCount, 3);
				const doc = JSON.parse(await readFile(mcmetaOut, "utf8")) as {
					animation: { frames: number[] };
				};
				assert.deepStrictEqual(doc.animation.frames, [0, 1, 2]);
			});
		},
	},
	{
		name: "mcmeta animation without --frame-size infers square frames and errors otherwise",
		async run() {
			await withRoot(async (root) => {
				const tall = createCanvas(4, 8);
				const tl = addLayer(tall, { id: "base" });
				replaceLayerPixels(tall, tl.id, new Uint8Array(4 * 8 * 4).fill(128));
				await writeFile(join(root, "tall.png"), encodePng(tall));
				const good = await run([
					"--json",
					"mcmeta",
					"animation",
					join(root, "tall.png"),
					"--stdout",
				]);
				assert.strictEqual(good.code, 0, good.stderr);
				const badCanvas = createCanvas(4, 6);
				const bl = addLayer(badCanvas, { id: "base" });
				replaceLayerPixels(
					badCanvas,
					bl.id,
					new Uint8Array(4 * 6 * 4).fill(64),
				);
				await writeFile(join(root, "bad.png"), encodePng(badCanvas));
				const bad = await run([
					"--json",
					"mcmeta",
					"animation",
					join(root, "bad.png"),
					"--stdout",
				]);
				assert.notStrictEqual(bad.code, 0, bad.stderr);
			});
		},
	},
];
