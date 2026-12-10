import { afterEach, describe, expect, test } from "bun:test";
import { Buffer } from "node:buffer";
import {
	copyFile,
	mkdir,
	mkdtemp,
	readFile,
	rm,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { resize } from "../../src/core/transform.ts";
import { decodePng, encodePng } from "../../src/io/png.ts";
import { TOOL_INPUT_SCHEMAS } from "../../src/mcp/schema.ts";

/**
 * MCP seven-tool stdio integration: every tool travels through a real
 * spawned `mc-asset mcp` server via the SDK client. Success paths assert
 * the frozen result shapes; error paths assert structured isError results
 * carrying the existing error codes (never a placeholder message).
 *
 * Fixtures: tests/cli/fixtures/px-8x8.png (self-made 8x8 raster),
 * sword.mcpx (self-made 4x4 pattern), tiny.grid (self-made 4x4 grid).
 */

const FIXTURES = "tests/cli/fixtures";
const PNG_8X8 = join(FIXTURES, "px-8x8.png");
const SWORD_MCPX = join(FIXTURES, "sword.mcpx");
const TINY_GRID = join(FIXTURES, "tiny.grid");

let client: Client | undefined;

afterEach(async () => {
	if (client !== undefined) {
		const current = client;
		client = undefined;
		await current.close().catch(() => undefined);
	}
});

async function connect(): Promise<Client> {
	const transport = new StdioClientTransport({
		command: "bun",
		args: ["src/cli/index.ts", "mcp"],
	});
	const next = new Client({ name: "mc-asset-tools-test", version: "0.0.0" });
	await next.connect(transport);
	client = next;
	return next;
}

interface ContentBlock {
	type: string;
	text?: string;
	data?: string;
	mimeType?: string;
}

interface ToolCall {
	isError: boolean;
	text: string;
	json: Record<string, unknown> | undefined;
	blocks: ContentBlock[];
}

async function callTool(
	connected: Client,
	name: string,
	args: Record<string, unknown>,
): Promise<ToolCall> {
	const result = await connected.callTool({ name, arguments: args });
	const blocks = result.content as ContentBlock[];
	const text = blocks[0]?.text ?? "";
	let json: Record<string, unknown> | undefined;
	try {
		json = JSON.parse(text) as Record<string, unknown>;
	} catch {
		json = undefined;
	}
	return { isError: result.isError === true, text, json, blocks };
}

function inlinePng(result: ToolCall): {
	bytes: Buffer;
	blocks: Array<{ data: string; mimeType: string }>;
} {
	const blocks = result.blocks
		.filter((block) => block.type === "image")
		.map((block) => ({
			data: block.data ?? "",
			mimeType: block.mimeType ?? "",
		}));
	expect(result.blocks[0]?.type).toBe("text");
	expect("pngBase64" in (result.json ?? {})).toBe(false);
	if (blocks.length > 0) {
		expect(blocks[0]?.mimeType).toBe("image/png");
		expect(
			pngMagic(new Uint8Array(Buffer.from(blocks[0]?.data ?? "", "base64"))),
		).toBe(true);
	}
	return { bytes: Buffer.from(blocks[0]?.data ?? "", "base64"), blocks };
}

function pngMagic(bytes: Uint8Array): boolean {
	return (
		bytes.length >= 8 &&
		bytes[0] === 0x89 &&
		bytes[1] === 0x50 &&
		bytes[2] === 0x4e &&
		bytes[3] === 0x47 &&
		bytes[4] === 0x0d &&
		bytes[5] === 0x0a &&
		bytes[6] === 0x1a &&
		bytes[7] === 0x0a
	);
}

describe("mcp seven tools over stdio", () => {
	test("analyze_asset reports dimensions for a raster input", async () => {
		const connected = await connect();
		const result = await callTool(connected, "analyze_asset", {
			path: PNG_8X8,
		});
		expect(result.isError).toBe(false);
		expect(result.json).toBeDefined();
		const dimensions = result.json?.dimensions as
			| { width: number; height: number }
			| undefined;
		expect(dimensions).toEqual({ width: 8, height: 8 });
		expect(typeof result.json?.colorCount).toBe("number");
	}, 30_000);

	test("analyze_asset on a missing file is a structured FILESYSTEM_ERROR", async () => {
		const connected = await connect();
		const result = await callTool(connected, "analyze_asset", {
			path: join(FIXTURES, "does-not-exist.png"),
		});
		expect(result.isError).toBe(true);
		expect(result.json?.code).toBe("FILESYSTEM_ERROR");
		expect(typeof result.json?.message).toBe("string");
	}, 30_000);

	test("pixelize_asset embeds PNG bytes and .mcpx text when no output path is given", async () => {
		const connected = await connect();
		const result = await callTool(connected, "pixelize_asset", {
			inputPath: PNG_8X8,
			size: "16",
		});
		expect(result.isError).toBe(false);
		expect(result.json?.width).toBe(16);
		expect(result.json?.height).toBe(16);
		const png = inlinePng(result);
		expect(png.blocks.length).toBe(1);
		expect(pngMagic(new Uint8Array(png.bytes))).toBe(true);
		const mcpxText = result.json?.mcpxText as string | undefined;
		expect(typeof mcpxText).toBe("string");
		expect((mcpxText as string).startsWith("mcpx 1")).toBe(true);
	}, 30_000);

	test("pixelize_asset rejects an .mcpx source", async () => {
		const connected = await connect();
		const result = await callTool(connected, "pixelize_asset", {
			inputPath: SWORD_MCPX,
			size: "16",
		});
		expect(result.isError).toBe(true);
		expect(result.json?.code).toBe("UNSUPPORTED_IMAGE_FORMAT");
	}, 30_000);

	test("render_pixel_asset renders inline gridText", async () => {
		const connected = await connect();
		const gridText = await readFile(TINY_GRID, "utf-8");
		const result = await callTool(connected, "render_pixel_asset", {
			gridText,
		});
		expect(result.isError).toBe(false);
		expect(result.json?.width).toBe(4);
		expect(result.json?.height).toBe(4);
		expect(inlinePng(result).blocks.length).toBe(1);
		expect(typeof result.json?.mcpxText).toBe("string");
	}, 30_000);

	test("render_pixel_asset refuses gridPath and gridText together", async () => {
		const connected = await connect();
		const gridText = await readFile(TINY_GRID, "utf-8");
		const result = await callTool(connected, "render_pixel_asset", {
			gridPath: TINY_GRID,
			gridText,
		});
		expect(result.isError).toBe(true);
		expect(result.json?.code).toBe("ARGUMENT_CONFLICT");
	}, 30_000);

	test("apply_asset_operations applies several ops in one call", async () => {
		const connected = await connect();
		const result = await callTool(connected, "apply_asset_operations", {
			sourcePath: SWORD_MCPX,
			operations: [
				{
					type: "setPixel",
					layerId: "base",
					x: 0,
					y: 0,
					color: "#FF0000FF",
				},
				{
					type: "fillRect",
					layerId: "base",
					rect: { x: 1, y: 1, width: 2, height: 2 },
					color: "#00FF00FF",
				},
			],
		});
		expect(result.isError).toBe(false);
		expect(result.json?.applied).toBe(2);
		const operations = result.json?.operations as
			| Array<{ status: string }>
			| undefined;
		expect(operations?.length).toBe(2);
		expect(operations?.every((entry) => entry.status === "applied")).toBe(true);
		expect(inlinePng(result).blocks.length).toBe(1);
		expect(typeof result.json?.mcpxText).toBe("string");
	}, 30_000);

	test("apply_asset_operations runs scoped writes stampRect and regionFromSelection", async () => {
		const connected = await connect();
		const result = await callTool(connected, "apply_asset_operations", {
			sourcePath: SWORD_MCPX,
			operations: [
				{
					type: "fillRect",
					layerId: "base",
					rect: { x: 0, y: 0, width: 4, height: 4 },
					color: "#FF0000FF",
					selection: "rect:0,0,2,2",
				},
				{
					type: "stampRect",
					layerId: "base",
					source: "rect:0,0,2,2",
					offset: { dx: 2, dy: 0 },
				},
				{
					type: "regionFromSelection",
					selection: "alpha:base",
					mode: "create",
					regionId: "body",
				},
			],
		});
		expect(result.isError).toBe(false);
		expect(result.json?.applied).toBe(3);
		expect(inlinePng(result).blocks.length).toBe(1);
		expect(typeof result.json?.mcpxText).toBe("string");
	}, 30_000);

	test("apply_asset_operations reports an empty selection without writing", async () => {
		const connected = await connect();
		const result = await callTool(connected, "apply_asset_operations", {
			sourcePath: SWORD_MCPX,
			operations: [
				{
					type: "setPixel",
					layerId: "base",
					x: 0,
					y: 0,
					color: "#FF0000FF",
					selection: {
						op: "intersect",
						operands: ["rect:0,0,1,1", "rect:3,3,1,1"],
					},
				},
			],
		});
		expect(result.isError).toBe(true);
		expect(result.json?.code).toBe("EMPTY_SELECTION");
	}, 30_000);

	test("apply_asset_operations reports an unknown operation type", async () => {
		const connected = await connect();
		const result = await callTool(connected, "apply_asset_operations", {
			sourcePath: SWORD_MCPX,
			operations: [{ type: "wigglePixels", layerId: "base" }],
		});
		expect(result.isError).toBe(true);
		expect(result.json?.code).toBe("INVALID_ARGUMENT");
	}, 30_000);

	test("recolor_asset recolors with a builtin material", async () => {
		const connected = await connect();
		const result = await callTool(connected, "recolor_asset", {
			sourcePath: SWORD_MCPX,
			material: "iron",
		});
		expect(result.isError).toBe(false);
		expect(typeof result.json?.pixelsChanged).toBe("number");
		expect(inlinePng(result).blocks.length).toBe(1);
		expect(typeof result.json?.mcpxText).toBe("string");
	}, 30_000);

	test("recolor_asset rejects an unknown material", async () => {
		const connected = await connect();
		const result = await callTool(connected, "recolor_asset", {
			sourcePath: SWORD_MCPX,
			material: "not_a_material",
		});
		expect(result.isError).toBe(true);
		expect(result.json?.code).toBe("INVALID_ARGUMENT");
	}, 30_000);

	test("create_variants fans out under an explicit output directory", async () => {
		const connected = await connect();
		const dir = await mkdtemp(join(tmpdir(), "mc-asset-mcp-var-"));
		const outDir = join(dir, "out");
		await mkdir(outDir);
		const result = await callTool(connected, "create_variants", {
			sourcePath: SWORD_MCPX,
			materials: ["iron"],
			outputDir: outDir,
		});
		expect(result.isError).toBe(false);
		const files = result.json?.files as
			| Array<{ material: string; png: string; mcpx: string }>
			| undefined;
		expect(files?.length).toBe(1);
		expect(files?.[0]?.material).toBe("iron");
		const pngBytes = new Uint8Array(await readFile(files?.[0]?.png as string));
		expect(pngMagic(pngBytes)).toBe(true);
		const mcpxText = await readFile(files?.[0]?.mcpx as string, "utf-8");
		expect(mcpxText.startsWith("mcpx 1")).toBe(true);
	}, 30_000);

	test("create_variants refuses a missing output directory", async () => {
		const connected = await connect();
		const dir = await mkdtemp(join(tmpdir(), "mc-asset-mcp-var-"));
		const result = await callTool(connected, "create_variants", {
			sourcePath: SWORD_MCPX,
			materials: ["iron"],
			outputDir: join(dir, "missing-parent", "out"),
		});
		expect(result.isError).toBe(true);
		expect(result.json?.code).toBe("FILESYSTEM_ERROR");
	}, 30_000);

	test("validate_asset passes a clean raster", async () => {
		const connected = await connect();
		const result = await callTool(connected, "validate_asset", {
			path: PNG_8X8,
		});
		expect(result.isError).toBe(false);
		expect(result.json?.verdict).toBe("pass");
		expect(result.json?.coverage).toEqual({ status: "complete", skipped: [] });
	}, 30_000);

	test("validate_asset enforces the opaque color budget when set", async () => {
		const connected = await connect();
		const result = await callTool(connected, "validate_asset", {
			path: PNG_8X8,
			maxColors: 1,
		});
		const findings = result.json?.findings as Array<{
			code: string;
			level: string;
		}>;
		expect(result.isError).toBe(false);
		expect(result.json?.verdict).toBe("fail");
		expect(typeof result.json?.opaqueColorCount).toBe("number");
		expect(
			findings.some(
				(f) => f.code === "COLOR_BUDGET_OVER" && f.level === "error",
			),
		).toBe(true);
	}, 30_000);

	test("validate_asset without a budget keeps the frozen pass", async () => {
		const connected = await connect();
		const result = await callTool(connected, "validate_asset", {
			path: PNG_8X8,
		});
		expect(result.json?.verdict).toBe("pass");
		expect(result.json?.opaqueColorCount).toBeUndefined();
	}, 30_000);

	test("animate_asset validate reports the shared LCM cycle", async () => {
		const connected = await connect();
		const dir = await mkdtemp(join(tmpdir(), "mc-asset-mcp-lcm-"));
		try {
			const sheet = join(dir, "sheet.png.mcmeta");
			await writeFile(
				sheet,
				JSON.stringify({ animation: { frametime: 2, frames: [0, 1] } }),
			);
			const result = await callTool(connected, "animate_asset", {
				mode: "validate",
				framesDir: FIXTURES,
				mcmetas: [sheet],
			});
			expect(result.isError).toBe(false);
			expect(result.json?.lcmTicks).toBe(4);
			expect(result.json?.lcmMs).toBe(200);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	}, 30_000);
	test("validate_asset reports fail as a normal result with findings", async () => {
		const connected = await connect();
		const dir = await mkdtemp(join(tmpdir(), "mc-asset-mcp-val-"));
		const renamed = join(dir, "Sword.PNG");
		await copyFile(PNG_8X8, renamed);
		const result = await callTool(connected, "validate_asset", {
			path: renamed,
			profile: "minecraft:item",
		});
		expect(result.isError).toBe(false);
		expect(result.json?.verdict).toBe("fail");
		const findings = result.json?.findings as unknown[] | undefined;
		expect((findings?.length ?? 0) > 0).toBe(true);
	}, 30_000);

	test("validate_asset on a missing file is a structured FILESYSTEM_ERROR", async () => {
		const connected = await connect();
		const result = await callTool(connected, "validate_asset", {
			path: join(FIXTURES, "does-not-exist.png"),
		});
		expect(result.isError).toBe(true);
		expect(result.json?.code).toBe("FILESYSTEM_ERROR");
	}, 30_000);

	test("explicit output paths write files; a missing parent is FILESYSTEM_ERROR", async () => {
		const connected = await connect();
		const dir = await mkdtemp(join(tmpdir(), "mc-asset-mcp-out-"));
		const missingPng = join(dir, "missing-parent", "out.png");
		const missing = await callTool(connected, "pixelize_asset", {
			inputPath: PNG_8X8,
			size: "16",
			outputPngPath: missingPng,
		});
		expect(missing.isError).toBe(true);
		expect(missing.json?.code).toBe("FILESYSTEM_ERROR");

		const outPng = join(dir, "out.png");
		const outMcpx = join(dir, "out.mcpx");
		const written = await callTool(connected, "pixelize_asset", {
			inputPath: PNG_8X8,
			size: "16",
			outputPngPath: outPng,
			outputMcpxPath: outMcpx,
		});
		expect(written.isError).toBe(false);
		expect(written.json?.output).toBe(outPng);
		expect(written.json?.source).toBe(outMcpx);
		expect("pngBase64" in (written.json ?? {})).toBe(false);
		expect("mcpxText" in (written.json ?? {})).toBe(false);
		expect(inlinePng(written).blocks.length).toBe(0);
		const pngBytes = new Uint8Array(await readFile(outPng));
		expect(pngMagic(pngBytes)).toBe(true);
		const mcpxText = await readFile(outMcpx, "utf-8");
		expect(mcpxText.startsWith("mcpx 1")).toBe(true);
	}, 30_000);

	test("pixelize repeats byte-identically (determinism)", async () => {
		const connected = await connect();
		const args = { inputPath: PNG_8X8, size: "16" };
		const first = await callTool(connected, "pixelize_asset", args);
		const second = await callTool(connected, "pixelize_asset", args);
		expect(first.isError).toBe(false);
		expect(second.isError).toBe(false);
		expect(second.text).toBe(first.text);
		expect(inlinePng(second).bytes.equals(inlinePng(first).bytes)).toBe(true);
	}, 30_000);

	test("pixelize_asset passes the per-stage report through", async () => {
		const connected = await connect();
		const result = await callTool(connected, "pixelize_asset", {
			inputPath: PNG_8X8,
			size: "16",
			preset: "item",
		});
		expect(result.isError).toBe(false);
		const stages = result.json?.stages as
			| Array<{ stage: string; status: string }>
			| undefined;
		expect(stages?.map((entry) => entry.stage)).toEqual([
			"decode",
			"crop",
			"background",
			"subject",
			"resize",
			"edge",
			"quantize",
			"cluster",
			"cleanup",
			"preset",
			"output",
		]);
		for (const entry of stages ?? []) {
			expect(["applied", "not-needed", "disabled", "unsupported"]).toContain(
				entry.status,
			);
		}
		const byStage = new Map(
			(stages ?? []).map((entry) => [entry.stage, entry.status]),
		);
		for (const stage of ["crop", "background", "subject", "edge", "cluster"]) {
			expect(byStage.get(stage)).not.toBe("disabled");
		}
	}, 30_000);

	test("variant reruns into fresh directories stay byte-identical", async () => {
		const connected = await connect();
		const dir = await mkdtemp(join(tmpdir(), "mc-asset-mcp-det-"));
		const outA = join(dir, "a");
		const outB = join(dir, "b");
		await mkdir(outA);
		await mkdir(outB);
		const argsFor = (outputDir: string): Record<string, unknown> => ({
			sourcePath: SWORD_MCPX,
			materials: ["iron", "copper"],
			outputDir,
		});
		const first = await callTool(connected, "create_variants", argsFor(outA));
		const second = await callTool(connected, "create_variants", argsFor(outB));
		expect(first.isError).toBe(false);
		expect(second.isError).toBe(false);
		for (const material of ["iron", "copper"]) {
			const pngA = new Uint8Array(
				await readFile(join(outA, `sword_${material}.png`)),
			);
			const pngB = new Uint8Array(
				await readFile(join(outB, `sword_${material}.png`)),
			);
			expect(Buffer.from(pngB).equals(Buffer.from(pngA))).toBe(true);
			const mcpxA = await readFile(
				join(outA, `sword_${material}.mcpx`),
				"utf-8",
			);
			const mcpxB = await readFile(
				join(outB, `sword_${material}.mcpx`),
				"utf-8",
			);
			expect(mcpxB).toBe(mcpxA);
		}
	}, 60_000);

	test("mcmeta wiring is honored verbatim (smoke via validate)", async () => {
		const connected = await connect();
		const dir = await mkdtemp(join(tmpdir(), "mc-asset-mcp-mcmeta-"));
		const mcmetaPath = join(dir, "anim.mcmeta");
		await writeFile(mcmetaPath, '{"animation": {"frametime": 2}}', "utf-8");
		const result = await callTool(connected, "validate_asset", {
			path: PNG_8X8,
			mcmetaPath,
		});
		expect(result.isError).toBe(false);
		expect(typeof result.json?.verdict).toBe("string");
		expect(result.json?.coverage).toEqual({ status: "complete", skipped: [] });
		const mcmeta = result.json?.mcmeta as
			| { animation?: { frametime?: number } }
			| undefined;
		expect(mcmeta?.animation?.frametime).toBe(2);
	}, 30_000);
});

describe("mcp inline image blocks over stdio", () => {
	test("a tiny inline PNG is nearest-upscaled with imageScale and source dimensions", async () => {
		const connected = await connect();
		const result = await callTool(connected, "pixelize_asset", {
			inputPath: PNG_8X8,
			size: "8",
		});
		expect(result.isError).toBe(false);
		expect(result.json?.width).toBe(8);
		expect(result.json?.height).toBe(8);
		expect(result.json?.imageScale).toBe(8);
		const png = inlinePng(result);
		expect(png.blocks.length).toBe(1);
		const decoded = decodePng(new Uint8Array(png.bytes));
		expect(decoded.canvas.width).toBe(64);
		expect(decoded.canvas.height).toBe(64);
	}, 30_000);

	test("an explicit display scale suppresses auto-upscale", async () => {
		const connected = await connect();
		const result = await callTool(connected, "preview_asset", {
			mode: "scale",
			inputPath: SWORD_MCPX,
			scale: 2,
		});
		expect(result.isError).toBe(false);
		expect(result.json?.scale).toBe(2);
		expect("imageScale" in (result.json ?? {})).toBe(false);
		const png = inlinePng(result);
		expect(png.blocks.length).toBe(1);
		const decoded = decodePng(new Uint8Array(png.bytes));
		expect(decoded.canvas.width).toBe(8);
		expect(decoded.canvas.height).toBe(8);
	}, 30_000);

	test("an output path writes the original bytes and returns no image block", async () => {
		const connected = await connect();
		const inline = await callTool(connected, "pixelize_asset", {
			inputPath: PNG_8X8,
			size: "8",
		});
		const dir = await mkdtemp(join(tmpdir(), "mc-asset-mcp-img-"));
		const target = join(dir, "out.png");
		const written = await callTool(connected, "pixelize_asset", {
			inputPath: PNG_8X8,
			size: "8",
			outputPngPath: target,
		});
		expect(written.isError).toBe(false);
		expect(inlinePng(written).blocks.length).toBe(0);
		expect("imageScale" in (written.json ?? {})).toBe(false);
		const fileBytes = new Uint8Array(await readFile(target));
		const decoded = decodePng(fileBytes);
		expect(decoded.canvas.width).toBe(8);
		expect(decoded.canvas.height).toBe(8);
		resize(decoded.canvas, 64, 64, "nearest");
		expect(
			Buffer.from(encodePng(decoded.canvas)).equals(inlinePng(inline).bytes),
		).toBe(true);
	}, 30_000);
});

describe("mcp inspect and feedback over stdio", () => {
	async function callRaw(
		connected: Client,
		name: string,
		args: Record<string, unknown>,
	): Promise<{
		isError: boolean;
		blocks: Array<{
			type: string;
			text?: string;
			data?: string;
			mimeType?: string;
		}>;
	}> {
		const result = await connected.callTool({ name, arguments: args });
		return {
			isError: result.isError === true,
			blocks: result.content as Array<{
				type: string;
				text?: string;
				data?: string;
				mimeType?: string;
			}>,
		};
	}

	test("inspect_asset structure reports the frozen layer and region shape", async () => {
		const connected = await connect();
		const result = await callTool(connected, "inspect_asset", {
			inputPath: SWORD_MCPX,
			mode: "structure",
		});
		expect(result.isError).toBe(false);
		const report = result.json as unknown as {
			mode: string;
			width: number;
			height: number;
			layers: Array<{ id: string; colorUsage: { uniqueColors: number } }>;
			regions: unknown[];
			overlaps: { layerBounds: unknown[]; regionPixels: unknown[] };
		};
		expect(report.mode).toBe("structure");
		expect(report.width).toBe(4);
		expect(report.height).toBe(4);
		expect(report.layers[0]?.id).toBe("base");
		expect(typeof report.layers[0]?.colorUsage.uniqueColors).toBe("number");
		expect(Array.isArray(report.overlaps.layerBounds)).toBe(true);
	}, 30_000);

	test("inspect_asset view returns a standard image block without duplicate bytes", async () => {
		const connected = await connect();
		const result = await callRaw(connected, "inspect_asset", {
			inputPath: PNG_8X8,
			mode: "view",
		});
		expect(result.isError).toBe(false);
		expect(result.blocks.length).toBe(2);
		const text = JSON.parse(result.blocks[0]?.text ?? "{}") as Record<
			string,
			unknown
		>;
		expect(text.mode).toBe("view");
		expect("pngBase64" in text).toBe(false);
		expect(result.blocks[1]?.type).toBe("image");
		expect(result.blocks[1]?.mimeType).toBe("image/png");
		expect(
			pngMagic(
				new Uint8Array(Buffer.from(result.blocks[1]?.data ?? "", "base64")),
			),
		).toBe(true);
	}, 30_000);

	test("apply with feedback full and summary travels over stdio", async () => {
		const connected = await connect();
		const result = await callRaw(connected, "apply_asset_operations", {
			sourcePath: SWORD_MCPX,
			operations: [
				{
					type: "setPixel",
					layerId: "base",
					x: 0,
					y: 0,
					color: "#FF0000FF",
				},
			],
			feedback: { image: "full", diff: "summary" },
		});
		expect(result.isError).toBe(false);
		expect(result.blocks.length).toBe(2);
		const text = JSON.parse(result.blocks[0]?.text ?? "{}") as {
			feedback: {
				image: string;
				imageIncluded: boolean;
				diff: { outsideSelectionUnchanged: boolean };
			};
			pngBase64?: unknown;
		};
		expect("pngBase64" in text).toBe(false);
		expect(text.feedback.image).toBe("full");
		expect(text.feedback.imageIncluded).toBe(true);
		expect(typeof text.feedback.diff.outsideSelectionUnchanged).toBe("boolean");
		expect(result.blocks[1]?.type).toBe("image");
	}, 30_000);

	test("apply without feedback returns a standard image block over stdio", async () => {
		const connected = await connect();
		const result = await callTool(connected, "apply_asset_operations", {
			sourcePath: SWORD_MCPX,
			operations: [
				{
					type: "setPixel",
					layerId: "base",
					x: 0,
					y: 0,
					color: "#FF0000FF",
				},
			],
		});
		expect(result.isError).toBe(false);
		expect(inlinePng(result).blocks.length).toBe(1);
		expect(typeof result.json?.mcpxText).toBe("string");
		expect("feedback" in (result.json ?? {})).toBe(false);
	}, 30_000);
});

describe("mcp selection descriptions expose the frozen grammar", () => {
	test("transform/quantize/cleanup selection text lists atoms and JSON AST", () => {
		const names = [
			"transform_asset",
			"quantize_asset",
			"cleanup_asset",
		] as const;
		const atoms = [
			"all",
			"rect:x,y,w,h",
			"region:id",
			"alpha[:layer]",
			"color[:layer]:r,g,b,a",
			"connected[:layer]:x,y",
		];
		const astOps = ["union", "intersect", "subtract", "invert"];
		for (const name of names) {
			const description = TOOL_INPUT_SCHEMAS[name].selection.description ?? "";
			for (const atom of atoms) {
				expect(description).toContain(atom);
			}
			for (const op of astOps) {
				expect(description).toContain(op);
			}
			expect(description).toContain("operands");
		}
		const transformDescription =
			TOOL_INPUT_SCHEMAS.transform_asset.selection.description ?? "";
		expect(transformDescription).toContain("ARGUMENT_CONFLICT");
		expect(transformDescription.toLowerCase()).toContain("geometry");
	});
});
