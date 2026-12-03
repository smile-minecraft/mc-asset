import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureMcpxText } from "../../src/cli/artifacts.ts";
import {
	addLayer,
	createCanvas,
	replaceLayerPixels,
} from "../../src/core/canvas.ts";
import type { RGBA } from "../../src/core/types.ts";
import { apngCrc32, parseApngChunks } from "../io/apng-cases.ts";
import { runCliInProcess } from "../support/cli-runner.ts";

/**
 * Shared APNG preview cases: the assertions live here and both the bun:test
 * and node:test wrappers run them, so the CLI surface is covered twice.
 */

interface CliResult {
	code: number;
	stdout: Uint8Array;
	stderr: string;
}

interface Envelope {
	success: boolean;
	result?: Record<string, unknown>;
	error?: { code?: string; details?: unknown };
}

const RED: RGBA = { r: 255, g: 0, b: 0, a: 255 };
const GREEN: RGBA = { r: 0, g: 255, b: 0, a: 255 };
const BLUE: RGBA = { r: 0, g: 0, b: 255, a: 255 };

function frameMcpx(color: RGBA, size = 2): string {
	const canvas = createCanvas(size, size);
	const layer = addLayer(canvas, { id: "base" });
	const pixels = new Uint8Array(size * size * 4);
	for (let index = 0; index < size * size; index += 1) {
		pixels[index * 4] = color.r;
		pixels[index * 4 + 1] = color.g;
		pixels[index * 4 + 2] = color.b;
		pixels[index * 4 + 3] = color.a;
	}
	replaceLayerPixels(canvas, layer.id, pixels);
	return ensureMcpxText(canvas, () => {});
}

async function withFrames(
	body: (framesDir: string, mcmeta: string, root: string) => Promise<void>,
): Promise<void> {
	const root = await mkdtemp(join(tmpdir(), "mc-asset-apng-preview-"));
	try {
		const framesDir = join(root, "frames");
		await mkdir(framesDir, { recursive: true });
		const colors = [RED, GREEN, BLUE];
		for (let index = 0; index < colors.length; index += 1) {
			const color = colors[index] as RGBA;
			await writeFile(join(framesDir, `frame_${index}.mcpx`), frameMcpx(color));
		}
		const mcmeta = join(root, "animation.mcmeta");
		await writeFile(
			mcmeta,
			'{"animation":{"frametime":2,"interpolate":true,"frames":[2,0]}}\n',
		);
		await body(framesDir, mcmeta, root);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}

function cli(args: string[]): Promise<CliResult> {
	return runCliInProcess(args);
}

function envelope(result: CliResult): Envelope {
	return JSON.parse(
		Buffer.from(result.stdout).toString("utf8").trim(),
	) as Envelope;
}

function sha256(bytes: Uint8Array): string {
	return createHash("sha256").update(bytes).digest("hex");
}

function readUInt16BE(bytes: Uint8Array, offset: number): number {
	return ((bytes[offset] as number) << 8) | (bytes[offset + 1] as number);
}

function readUInt32BE(bytes: Uint8Array, offset: number): number {
	return (
		(bytes[offset] as number) * 0x1000000 +
		((bytes[offset + 1] as number) << 16) +
		((bytes[offset + 2] as number) << 8) +
		(bytes[offset + 3] as number)
	);
}

export interface AnimateApngCase {
	name: string;
	run(): Promise<void>;
}

export const ANIMATE_APNG_CASES: AnimateApngCase[] = [
	{
		name: "animate preview --format apng writes an exact, replayable APNG",
		async run() {
			await withFrames(async (framesDir, mcmeta, root) => {
				const output = join(root, "preview.png");
				const byteArgs = [
					"animate",
					"preview",
					"--frames-dir",
					framesDir,
					"--format",
					"apng",
					"--scale",
					"2",
					"--mcmeta",
					mcmeta,
				];
				const args = ["--json", ...byteArgs, "--output", output];
				const first = await cli(args);
				assert.strictEqual(first.code, 0, first.stderr);
				const report = envelope(first).result;
				assert.ok(report !== undefined);
				assert.strictEqual(report.format, "apng");
				assert.strictEqual(report.scale, 2);
				assert.strictEqual(report.frameCount, 3);
				assert.strictEqual(report.apngWidth, 4);
				assert.strictEqual(report.apngHeight, 4);
				assert.strictEqual(report.apngFrameCount, 4);
				const steps = report.apng as Array<{
					sourceIndex: number;
					blendIndex?: number;
					blendStep: number;
					timeTicks: number;
					delayNum: number;
					delayDen: number;
				}>;
				assert.deepStrictEqual(
					steps.map((step) => [
						step.sourceIndex,
						step.blendIndex,
						step.blendStep,
						step.timeTicks,
						step.delayNum,
						step.delayDen,
					]),
					[
						[2, undefined, 0, 2, 1, 20],
						[2, 0, 1, 1, 1, 20],
						[0, undefined, 0, 2, 1, 20],
						[0, 2, 1, 1, 1, 20],
					],
				);
				assert.deepStrictEqual(
					Object.keys(report).includes("layout") ||
						Object.keys(report).includes("sheetWidth"),
					false,
					"APNG must not report a packed-sheet layout",
				);
				const bytes = new Uint8Array(await readFile(output));
				const chunks = parseApngChunks(
					{
						equal: (actual, expected, message) =>
							assert.strictEqual(actual, expected, message ?? "check failed"),
						deepEqual: (actual, expected, message) =>
							assert.deepStrictEqual(
								actual,
								expected,
								message ?? "check failed",
							),
						ok: (value, message) => assert.ok(value, message ?? "check failed"),
						fail: (message): never => {
							throw new Error(message);
						},
						throwsCode: () => {},
					},
					bytes,
				);
				assert.deepStrictEqual(
					chunks.map((chunk) => chunk.type),
					[
						"IHDR",
						"acTL",
						"fcTL",
						"IDAT",
						"fcTL",
						"fdAT",
						"fcTL",
						"fdAT",
						"fcTL",
						"fdAT",
						"IEND",
					],
				);
				const actl = chunks[1] as { data: Uint8Array };
				assert.strictEqual(readUInt32BE(actl.data, 0), 4);
				assert.strictEqual(readUInt32BE(actl.data, 4), 0);
				const ihdr = chunks[0] as { data: Uint8Array };
				assert.strictEqual(readUInt32BE(ihdr.data, 0), 4);
				assert.strictEqual(readUInt32BE(ihdr.data, 4), 4);
				for (const chunk of chunks) {
					assert.strictEqual(
						readUInt32BE(bytes, (chunk as { crcEnd: number }).crcEnd),
						apngCrc32(
							bytes,
							(chunk as { crcStart: number }).crcStart,
							(chunk as { crcEnd: number }).crcEnd,
						),
					);
				}
				const delays = chunks
					.filter((chunk) => chunk.type === "fcTL")
					.map((chunk) => [
						readUInt16BE(chunk.data, 20),
						readUInt16BE(chunk.data, 22),
					]);
				assert.deepStrictEqual(delays, [
					[1, 20],
					[1, 20],
					[1, 20],
					[1, 20],
				]);
				const stdout = await cli(byteArgs);
				assert.strictEqual(stdout.code, 0, stdout.stderr);
				assert.strictEqual(sha256(stdout.stdout), sha256(bytes));
				const again = join(root, "again.png");
				const second = await cli([
					"--json",
					...byteArgs,
					"--output",
					again,
					"--force",
				]);
				assert.strictEqual(second.code, 0, second.stderr);
				assert.strictEqual(
					sha256(new Uint8Array(await readFile(again))),
					sha256(bytes),
				);
			});
		},
	},
	{
		name: "animate preview refuses bad --format and out-of-range --scale",
		async run() {
			await withFrames(async (framesDir, mcmeta, root) => {
				const base = [
					"--json",
					"animate",
					"preview",
					"--frames-dir",
					framesDir,
					"--format",
					"apng",
				];
				for (const scale of ["0", "17", "abc"]) {
					const result = await cli([
						...base,
						"--scale",
						scale,
						"--mcmeta",
						mcmeta,
					]);
					assert.strictEqual(result.code, 2, scale);
					assert.strictEqual(envelope(result).error?.code, "INVALID_ARGUMENT");
				}
				const unknown = await cli([
					"--json",
					"animate",
					"preview",
					"--frames-dir",
					framesDir,
					"--layout",
					"vertical",
					"--format",
					"gif",
				]);
				assert.strictEqual(unknown.code, 2);
				assert.strictEqual(envelope(unknown).error?.code, "INVALID_ARGUMENT");
				const maxScale = await cli([
					...base,
					"--scale",
					"16",
					"--mcmeta",
					mcmeta,
				]);
				assert.strictEqual(maxScale.code, 0, maxScale.stderr);
				const bigFrames = join(root, "big-frames");
				await mkdir(bigFrames, { recursive: true });
				await writeFile(join(bigFrames, "frame_0.mcpx"), frameMcpx(RED, 300));
				const oversized = await cli([
					"--json",
					"animate",
					"preview",
					"--frames-dir",
					bigFrames,
					"--format",
					"apng",
					"--scale",
					"16",
				]);
				assert.strictEqual(oversized.code, 2);
				assert.strictEqual(
					envelope(oversized).error?.code,
					"INVALID_DIMENSION",
				);
				const files = await readFile(join(root, "animation.mcmeta"), "utf8");
				assert.ok(files.includes("frametime"));
			});
		},
	},
	{
		name: "animate preview rejects --ascii with APNG and needs no sheet layout",
		async run() {
			await withFrames(async (framesDir, mcmeta) => {
				const args = [
					"--json",
					"animate",
					"preview",
					"--frames-dir",
					framesDir,
					"--ascii",
					"--format",
					"apng",
					"--mcmeta",
					mcmeta,
				];
				const conflict = await cli(args);
				assert.strictEqual(conflict.code, 2);
				assert.strictEqual(envelope(conflict).error?.code, "ARGUMENT_CONFLICT");
				const withLayout = await cli([...args, "--layout", "vertical"]);
				assert.strictEqual(withLayout.code, 2);
				assert.strictEqual(
					envelope(withLayout).error?.code,
					"ARGUMENT_CONFLICT",
				);
				const human = await cli(args.slice(1));
				assert.strictEqual(human.code, 2);
				assert.ok(
					human.stderr.includes("error [ARGUMENT_CONFLICT]"),
					"human output reports the conflict code",
				);
				const gridWithoutColumns = await cli([
					"--json",
					"animate",
					"preview",
					"--frames-dir",
					framesDir,
					"--layout",
					"grid",
					"--format",
					"apng",
					"--mcmeta",
					mcmeta,
				]);
				assert.strictEqual(
					gridWithoutColumns.code,
					0,
					gridWithoutColumns.stderr,
				);
				const sheetWithoutLayout = await cli([
					"--json",
					"animate",
					"preview",
					"--frames-dir",
					framesDir,
				]);
				assert.strictEqual(sheetWithoutLayout.code, 2);
				assert.strictEqual(
					envelope(sheetWithoutLayout).error?.code,
					"INVALID_ARGUMENT",
				);
			});
		},
	},
	{
		name: "animate preview keeps the historical report, ASCII, and sheet bytes",
		async run() {
			await withFrames(async (framesDir, _mcmeta, root) => {
				const base = [
					"--json",
					"animate",
					"preview",
					"--frames-dir",
					framesDir,
					"--layout",
					"horizontal",
				];
				const first = await cli(base);
				const second = await cli(base);
				assert.strictEqual(first.code, 0, first.stderr);
				assert.strictEqual(sha256(first.stdout), sha256(second.stdout));
				assert.strictEqual(
					sha256(first.stdout),
					"ae215b76b3c2fdfe9c185c1785fc1d987a14d01ba32670042ab236c70093dc1e",
					"the historical JSON envelope must not change",
				);
				const ascii = await cli(base.slice(1).concat("--ascii"));
				assert.strictEqual(ascii.code, 0, ascii.stderr);
				assert.strictEqual(
					sha256(ascii.stdout),
					"60dcfdd8403004209faba220817e6f79c36c096ad8128c7305506b292a6fca67",
					"the historical ASCII document must not change",
				);
				const sheet = join(root, "sheet.png");
				const packed = join(root, "packed.png");
				assert.strictEqual(
					(await cli([...base.slice(1), "--output", sheet])).code,
					0,
				);
				assert.strictEqual(
					(
						await cli([
							"animate",
							"pack",
							"--frames-dir",
							framesDir,
							"--layout",
							"horizontal",
							"--output",
							packed,
						])
					).code,
					0,
				);
				assert.strictEqual(
					sha256(new Uint8Array(await readFile(sheet))),
					sha256(new Uint8Array(await readFile(packed))),
				);
			});
		},
	},
];
