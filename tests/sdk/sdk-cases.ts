import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
	addLayer,
	createCanvas,
	replaceLayerPixels,
} from "../../src/core/canvas.ts";
import { McAssetError } from "../../src/core/errors.ts";
import { encodePng } from "../../src/io/png.ts";
import {
	createMemoryModelContext,
	decodePng,
	parseMcpx,
	renderGrid,
	renderModelPreview,
	renderTile,
	scaleGuiSprite,
	serializeCanvasMcpx,
} from "../../src/sdk/browser.ts";
import { PNG_VECTORS } from "../io/png-cases.ts";

/** Runner-agnostic assertion surface adapted by bun:test and node:test. */
export interface SdkCheck {
	equal(actual: unknown, expected: unknown, message?: string): void;
	deepEqual(actual: unknown, expected: unknown, message?: string): void;
	ok(value: unknown, message?: string): void;
	fail(message: string): never;
}

export interface SdkCase {
	readonly name: string;
	run(check: SdkCheck): void | Promise<void>;
}

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

const GRID = `[palette]
. = transparent
R = #ff0000ff role=base
B = #0000ffff role=accent

[grid]
RR
RB
`;

const OPERATIONS = JSON.stringify([
	{ type: "setPixel", x: 0, y: 1, color: "#00ff00ff" },
]);

function solidTexture(r: number, g: number, b: number): Uint8Array {
	const canvas = createCanvas(16, 16);
	const layer = addLayer(canvas, { id: "base" });
	const pixels = new Uint8Array(16 * 16 * 4);
	for (let index = 0; index < 16 * 16; index += 1) {
		pixels[index * 4] = r;
		pixels[index * 4 + 1] = g;
		pixels[index * 4 + 2] = b;
		pixels[index * 4 + 3] = 255;
	}
	replaceLayerPixels(canvas, layer.id, pixels);
	return encodePng(canvas);
}

function patternCanvas(
	width: number,
	height: number,
): ReturnType<typeof createCanvas> {
	const canvas = createCanvas(width, height);
	const layer = addLayer(canvas, { id: "base" });
	const pixels = new Uint8Array(width * height * 4);
	for (let y = 0; y < height; y += 1) {
		for (let x = 0; x < width; x += 1) {
			const offset = (y * width + x) * 4;
			pixels[offset] = (x * 16) % 256;
			pixels[offset + 1] = (y * 16) % 256;
			pixels[offset + 2] = (x + y) % 256;
			pixels[offset + 3] = 255;
		}
	}
	replaceLayerPixels(canvas, layer.id, pixels);
	return canvas;
}

interface CliJson {
	readonly success: boolean;
	readonly result?: Record<string, unknown>;
	readonly error?: Record<string, unknown>;
}

interface CliResult {
	readonly code: number;
	readonly stdout: Uint8Array;
	readonly stderr: string;
}

/** Spawn the real CLI so both Bun and Node entries compare against it. */
function runCli(args: readonly string[]): CliResult {
	const result = spawnSync("bun", ["src/cli/index.ts", ...args], {
		cwd: ROOT,
	});
	if (result.error !== undefined) {
		throw result.error;
	}
	return {
		code: result.status ?? 1,
		stdout: new Uint8Array(result.stdout ?? []),
		stderr: (result.stderr ?? Buffer.alloc(0)).toString("utf-8"),
	};
}

function cliJson(result: CliResult): CliJson {
	return JSON.parse(result.stderr) as CliJson;
}

async function makeTemp(): Promise<string> {
	return await mkdtemp(join(tmpdir(), "mc-asset-sdk-"));
}

export const SDK_CASES: SdkCase[] = [
	{
		name: "browser bundle has no Node or Bun runtime dependency and runs as plain ESM",
		run: async (check) => {
			const dir = await makeTemp();
			try {
				const build = spawnSync(
					"bun",
					[
						"build",
						join(ROOT, "src", "sdk", "browser.ts"),
						"--target",
						"browser",
						"--format",
						"esm",
						"--outdir",
						dir,
					],
					{ cwd: ROOT, encoding: "utf-8" },
				);
				check.equal(build.status, 0, `browser build failed: ${build.stderr}`);
				const bundlePath = join(dir, "browser.js");
				const raw = await readFile(bundlePath, "utf-8");
				// Bun labels its inlined polyfills with `// node:<builtin>`.
				// Those labels are not imports; the built artifact relabels
				// them. Strip them so this check sees actual dependencies.
				const code = raw.replace(/^\/\/ node:[a-z/]+$/gm, "");
				for (const token of ["node:fs", "node:path", "node:os", "Bun."]) {
					check.ok(!code.includes(token), `browser bundle contains ${token}`);
				}
				const importPattern =
					/(?:from\s*|require\(\s*|import\s*\(\s*|import\s*)["']node:[^"']+["']/;
				check.ok(
					!importPattern.test(code),
					"browser bundle imports a Node builtin",
				);
				const browser = (await import(pathToFileURL(bundlePath).href)) as {
					createCanvas?: (width: number, height: number) => unknown;
					addLayer?: (canvas: unknown, options: { id: string }) => unknown;
					replaceLayerPixels?: (
						canvas: unknown,
						id: string,
						pixels: Uint8Array,
					) => void;
					encodePng?: (canvas: unknown) => Uint8Array;
					renderModelPreview?: unknown;
					loadEditableCanvas?: unknown;
				};
				check.ok(
					typeof browser.renderModelPreview === "function",
					"model preview exported",
				);
				check.equal(
					browser.loadEditableCanvas,
					undefined,
					"no fs helper in browser entry",
				);
				check.ok(
					typeof browser.encodePng === "function",
					"PNG encoder exported",
				);
				const canvas = browser.createCanvas?.(2, 2);
				browser.addLayer?.(canvas, { id: "base" });
				const pixels = new Uint8Array([
					255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 1, 2, 3, 255,
				]);
				browser.replaceLayerPixels?.(canvas, "base", pixels);
				check.deepEqual(
					browser.encodePng?.(canvas),
					encodePng(canvas as ReturnType<typeof createCanvas>),
					"browser bundle encodes the same PNG bytes as the source",
				);
			} finally {
				await rm(dir, { recursive: true, force: true });
			}
		},
	},
	{
		name: "grid render, batch operations and mcpx round-trip match CLI bytes",
		run: async (check) => {
			const dir = await makeTemp();
			try {
				const gridPath = join(dir, "sprite.grid");
				const opsPath = join(dir, "ops.json");
				const mcpxPath = join(dir, "sprite.mcpx");
				await writeFile(gridPath, GRID);
				await writeFile(opsPath, OPERATIONS);
				const sdk = renderGrid(GRID, OPERATIONS);
				const cli = runCli([
					"--json",
					"render",
					gridPath,
					"--stdout",
					"--operations",
					opsPath,
				]);
				check.equal(cli.code, 0, "CLI render failed");
				check.deepEqual(cli.stdout, sdk.png, "render PNG bytes");
				check.equal(cliJson(cli).result?.applied, 1, "batch applied count");

				const source = runCli([
					"--json",
					"render",
					gridPath,
					"--source",
					mcpxPath,
					"--operations",
					opsPath,
				]);
				check.equal(source.code, 0, "CLI render --source failed");
				const mcpxText = await readFile(mcpxPath, "utf-8");
				check.equal(
					mcpxText,
					serializeCanvasMcpx(sdk.canvas),
					"canonical mcpx text",
				);
				check.deepEqual(
					encodePng(parseMcpx(mcpxText)),
					sdk.png,
					"mcpx round-trip PNG bytes",
				);
				const rebuilt = runCli(["--json", "build", mcpxPath, "--stdout"]);
				check.equal(rebuilt.code, 0, "CLI build failed");
				check.deepEqual(rebuilt.stdout, sdk.png, "CLI build PNG bytes");
			} finally {
				await rm(dir, { recursive: true, force: true });
			}
		},
	},
	{
		name: "tile corrections and repeat preview match CLI bytes and report",
		run: async (check) => {
			const dir = await makeTemp();
			try {
				const input = join(dir, "tile.png");
				const canvas = patternCanvas(4, 4);
				await writeFile(input, encodePng(canvas));
				const sdk = renderTile(canvas, {
					edgeMatch: "both",
					brightnessMatch: "both",
					preview: "2x2",
				});
				const cli = runCli([
					"--json",
					"tile",
					input,
					"--stdout",
					"--edge-match",
					"both",
					"--brightness-match",
					"both",
					"--preview",
					"2x2",
				]);
				check.equal(cli.code, 0, "CLI tile failed");
				check.deepEqual(cli.stdout, sdk.png, "tile PNG bytes");
				const result = cliJson(cli).result ?? {};
				check.deepEqual(result.seam, sdk.seam, "tile seam report");
				check.deepEqual(result.repeat, sdk.repeat, "tile repeat report");
				check.deepEqual(
					result.corrections,
					[...sdk.corrections],
					"tile corrections",
				);
				check.deepEqual(result.corrected, sdk.corrected, "corrected report");
			} finally {
				await rm(dir, { recursive: true, force: true });
			}
		},
	},
	{
		name: "gui-scale nine-slice output matches CLI bytes and gating warning",
		run: async (check) => {
			const dir = await makeTemp();
			try {
				const input = join(dir, "sprite.png");
				const mcmeta = join(dir, "sprite.mcmeta");
				const canvas = patternCanvas(8, 8);
				const mcmetaText = JSON.stringify({
					gui: {
						scaling: {
							type: "nine_slice",
							width: 8,
							height: 8,
							border: 2,
							stretch_inner: true,
						},
					},
				});
				await writeFile(input, encodePng(canvas));
				await writeFile(mcmeta, mcmetaText);
				const sdk = scaleGuiSprite(canvas, mcmetaText, "16x16", {
					packFormat: "40.0",
				});
				const cli = runCli([
					"--json",
					"gui-scale",
					input,
					"--size",
					"16x16",
					"--mcmeta",
					mcmeta,
					"--resource-pack-version",
					"40",
					"--stdout",
				]);
				check.equal(cli.code, 0, "CLI gui-scale failed");
				check.deepEqual(cli.stdout, sdk.png, "gui-scale PNG bytes");
				const result = cliJson(cli).result ?? {};
				check.deepEqual(
					result.warnings,
					[...sdk.warnings],
					"stretch_inner warning",
				);
				check.deepEqual(
					result.scaling,
					{ type: sdk.scaling.kind },
					"scaling type",
				);
			} finally {
				await rm(dir, { recursive: true, force: true });
			}
		},
	},
	{
		name: "model preview matches CLI with standalone and in-memory contexts",
		run: async (check) => {
			const dir = await makeTemp();
			try {
				const modelPath = join(dir, "probe.json");
				const modelText = JSON.stringify({
					elements: [
						{
							from: [0, 0, 0],
							to: [8, 8, 8],
							faces: {
								north: { texture: "#all" },
								south: { texture: "#all" },
							},
						},
					],
				});
				await writeFile(modelPath, modelText);
				const sdk = await renderModelPreview(modelText, {
					path: modelPath,
					size: 64,
				});
				const cli = runCli([
					"--json",
					"model",
					"preview",
					modelPath,
					"--stdout",
					"--size",
					"64",
				]);
				check.equal(cli.code, 0, "CLI model preview failed");
				check.deepEqual(cli.stdout, sdk.png, "standalone preview PNG bytes");
				const result = cliJson(cli).result ?? {};
				check.deepEqual(result, sdk.report, "standalone preview report");

				const packRoot = join(dir, "pack");
				const inPackModel = join(
					packRoot,
					"assets",
					"demo",
					"models",
					"item",
					"probe.json",
				);
				const textureRel = "assets/demo/textures/probe.png";
				await mkdir(dirname(inPackModel), { recursive: true });
				await mkdir(join(packRoot, "assets", "demo", "textures"), {
					recursive: true,
				});
				await writeFile(
					inPackModel,
					JSON.stringify({
						textures: { all: "demo:probe" },
						elements: [
							{
								from: [0, 0, 0],
								to: [8, 8, 8],
								rotation: { origin: [0, 0, 0], axis: "y", angle: 22.5 },
								faces: { north: { texture: "#all" } },
							},
						],
					}),
				);
				await writeFile(
					join(packRoot, "assets", "demo", "textures", "probe.png"),
					solidTexture(180, 40, 90),
				);
				const packCli = runCli([
					"--json",
					"model",
					"preview",
					inPackModel,
					"--pack",
					packRoot,
					"--view",
					"isometric",
					"--size",
					"64",
					"--stdout",
				]);
				check.equal(packCli.code, 0, "CLI isometric preview failed");
				const packModelText = await readFile(inPackModel, "utf-8");
				const sdkPack = await renderModelPreview(packModelText, {
					path: "assets/demo/models/item/probe.json",
					modelId: "demo:item/probe",
					size: 64,
					view: { kind: "isometric", direction: "south-east" },
					context: createMemoryModelContext({
						[textureRel]: solidTexture(180, 40, 90),
					}),
				});
				check.deepEqual(
					packCli.stdout,
					sdkPack.png,
					"isometric preview PNG bytes",
				);
				check.deepEqual(
					cliJson(packCli).result ?? {},
					sdkPack.report,
					"isometric preview report",
				);
			} finally {
				await rm(dir, { recursive: true, force: true });
			}
		},
	},
	{
		name: "decodePng normalizes encoded, fixture, and codec-vector PNG bytes",
		run: async (check) => {
			const hiddenRgb = [
				255, 0, 0, 0, 0, 255, 0, 128, 0, 0, 255, 255, 17, 34, 51, 0, 1, 2, 3,
				255, 9, 8, 7, 0,
			];
			const canvas = createCanvas(3, 2);
			const layer = addLayer(canvas, { id: "base" });
			replaceLayerPixels(canvas, layer.id, Uint8Array.from(hiddenRgb));
			const encoded = decodePng(encodePng(canvas));
			check.deepEqual(
				encoded.canvas.layers[0]?.pixels,
				Uint8Array.from(hiddenRgb),
				"encoded output round-trips with hidden RGB verbatim",
			);
			check.deepEqual(encoded.warnings, [], "plain PNG carries no warnings");

			const fixture = new Uint8Array(
				await readFile(join(ROOT, "tests", "cli", "fixtures", "px-8x8.png")),
			);
			const decodedFixture = decodePng(fixture);
			check.equal(decodedFixture.canvas.width, 8, "fixture width");
			check.equal(decodedFixture.canvas.height, 8, "fixture height");
			const fixturePixels = decodedFixture.canvas.layers[0]?.pixels;
			check.deepEqual(
				fixturePixels?.subarray(0, 4),
				Uint8Array.of(200, 10, 90, 0),
				"fixture hidden-RGB probe",
			);
			check.deepEqual(
				fixturePixels?.subarray(8 * 7 * 4 + 7 * 4, 8 * 7 * 4 + 8 * 4),
				Uint8Array.of(30, 60, 120, 128),
				"fixture translucent probe",
			);

			const fromBase64 = (literal: string): Uint8Array =>
				Uint8Array.from(Buffer.from(literal, "base64"));
			check.deepEqual(
				decodePng(fromBase64(PNG_VECTORS.V_PALETTE_TRNS_2X1)).canvas.layers[0]
					?.pixels,
				Uint8Array.of(255, 0, 0, 255, 0, 255, 0, 0),
				"palette plus tRNS expands to RGBA8",
			);
			check.deepEqual(
				decodePng(fromBase64(PNG_VECTORS.V_16BIT_2X1)).canvas.layers[0]?.pixels,
				Uint8Array.of(18, 52, 0, 255, 255, 0, 128, 128),
				"16-bit input keeps the high 8 bits",
			);
			check.deepEqual(
				decodePng(fromBase64(PNG_VECTORS.V_INTERLACED_1X1)).canvas.layers[0]
					?.pixels,
				Uint8Array.of(9, 8, 7, 0),
				"Adam7 input decodes as plain RGBA8",
			);
			const gamma = decodePng(fromBase64(PNG_VECTORS.V_GAMA_1X1));
			check.ok(
				gamma.warnings.some((warning) => warning.code === "GAMMA_IGNORED"),
				"gAMA warning is reported",
			);

			const truncated = fixture.subarray(0, 20);
			let failure: unknown;
			try {
				decodePng(truncated);
			} catch (error) {
				failure = error;
			}
			check.ok(
				failure instanceof McAssetError &&
					failure.code === "UNSUPPORTED_IMAGE_FORMAT",
				"truncated input is UNSUPPORTED_IMAGE_FORMAT",
			);
		},
	},
];
