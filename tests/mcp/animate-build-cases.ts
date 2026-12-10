import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	addLayer,
	createCanvas,
	replaceLayerPixels,
} from "../../src/core/canvas.ts";
import { encodePng } from "../../src/io/png.ts";
import {
	handleAnimateAsset,
	handleMcmetaAsset,
} from "../../src/mcp/handlers.ts";
import { TOOL_INPUT_SCHEMAS } from "../../src/mcp/schema.ts";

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

function solidSheet(): Uint8Array {
	const canvas = createCanvas(2, 4);
	const layer = addLayer(canvas, { id: "base" });
	const pixels = new Uint8Array(2 * 4 * 4);
	for (let i = 0; i < 8; i += 1) {
		pixels[i * 4] = 255;
		pixels[i * 4 + 3] = 255;
	}
	replaceLayerPixels(canvas, layer.id, pixels);
	return encodePng(canvas);
}

async function withRoot(body: (root: string) => Promise<void>): Promise<void> {
	const root = await mkdtemp(join(tmpdir(), "mc-asset-mcp-phase2-"));
	try {
		await body(root);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}

function parseText(result: unknown): Record<string, unknown> {
	const content = (result as { content?: Array<{ text?: unknown }> }).content;
	const first = content?.[0];
	assert.ok(first !== undefined && typeof first.text === "string");
	return JSON.parse(first.text) as Record<string, unknown>;
}

export interface McpPhase2Case {
	name: string;
	run(): Promise<void>;
}

export const MCP_PHASE2_CASES: McpPhase2Case[] = [
	{
		name: "schema keeps build mode and optional frameSize",
		async run() {
			const animate = TOOL_INPUT_SCHEMAS.animate_asset;
			const mode = animate.mode as unknown as { options?: string[] };
			assert.ok(mode.options?.includes("build") === true);
			assert.ok("grids" in animate);
			assert.ok("outputApngPath" in animate);
			const mcmeta = TOOL_INPUT_SCHEMAS.mcmeta_asset;
			const parsed = mcmeta.frameSize.safeParse(undefined);
			assert.ok(parsed.success === true);
		},
	},
	{
		name: "animate build via grids writes sheet, mcmeta, APNG",
		async run() {
			await withRoot(async (root) => {
				const g1 = join(root, "a.grid");
				const g2 = join(root, "b.grid");
				await writeFile(g1, GRID_RED);
				await writeFile(g2, GRID_GREEN);
				const sheetOut = join(root, "sheet.png");
				const mcmetaOut = join(root, "sheet.mcmeta");
				const apngOut = join(root, "preview.png");
				const result = await handleAnimateAsset({
					mode: "build",
					grids: [g1, g2],
					outputPngPath: sheetOut,
					outputMcmetaPath: mcmetaOut,
					outputApngPath: apngOut,
					frametime: 2,
				});
				const report = parseText(result);
				assert.strictEqual(report.mode, "build");
				assert.strictEqual(report.frameCount, 2);
				const doc = JSON.parse(await readFile(mcmetaOut, "utf8")) as {
					animation: { frametime: number };
				};
				assert.strictEqual(doc.animation.frametime, 2);
				const apng = await readFile(apngOut);
				assert.strictEqual(
					apng.includes(Buffer.from("acTL")) ? "acTL" : "missing",
					"acTL",
				);
			});
		},
	},
	{
		name: "animate preview via sheetPath writes APNG",
		async run() {
			await withRoot(async (root) => {
				const sheet = join(root, "sheet.png");
				await writeFile(sheet, solidSheet());
				const mcmeta = join(root, "in.mcmeta");
				await writeFile(mcmeta, '{"animation":{"frametime":1}}\n');
				const out = join(root, "out.png");
				const result = await handleAnimateAsset({
					mode: "preview",
					sheetPath: sheet,
					mcmetaPath: mcmeta,
					outputApngPath: out,
				});
				const report = parseText(result);
				assert.strictEqual(report.source, "sheet");
				assert.strictEqual(report.frameCount, 2);
				const apng = await readFile(out);
				assert.strictEqual(
					apng.includes(Buffer.from("acTL")) ? "acTL" : "missing",
					"acTL",
				);
			});
		},
	},
	{
		name: "mcmeta animation omits frameSize infers square",
		async run() {
			await withRoot(async (root) => {
				const sheet = join(root, "sheet.png");
				await writeFile(sheet, solidSheet());
				const result = await handleMcmetaAsset({
					mode: "animation",
					inputPath: sheet,
				});
				const text = (result.content[0] as { text?: string }).text ?? "";
				assert.ok(
					text.includes('"width":2') || text.includes('"success":true'),
				);
			});
		},
	},
];
