import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { resize } from "../../src/core/transform.ts";
import { decodePng, encodePng } from "../../src/io/png.ts";
import {
	handleCreateVariants,
	handlePixelizeAsset,
	handleQuantizeAsset,
	type McpTextResult,
} from "../../src/mcp/handlers.ts";
import { handleEntityAsset } from "../../src/mcp/handlers-entity.ts";
import {
	handleModelAsset,
	handleOptimizeAsset,
} from "../../src/mcp/handlers-model-optimize.ts";
import { MCP_TOOL_NAMES, TOOL_INPUT_SCHEMAS } from "../../src/mcp/schema.ts";
import { PNG_VECTORS } from "../io/png-cases.ts";

const PNG_8X8 = join("tests", "cli", "fixtures", "px-8x8.png");
const ONE_PIXEL =
	"mcpx 1\n[canvas]\nwidth = 1\nheight = 1\n[palette]\nR = #FF0000FF\n[layer base]\n[grid]\nR\n";

const WRITING_TOOLS = [
	"pixelize_asset",
	"render_pixel_asset",
	"apply_asset_operations",
	"recolor_asset",
	"create_variants",
	"import_asset",
	"build_asset",
	"transform_asset",
	"quantize_asset",
	"cleanup_asset",
	"tile_asset",
	"generate_asset",
	"preview_asset",
	"animate_asset",
	"scale_gui_asset",
	"optimize_asset",
	"model_asset",
	"mcmeta_asset",
	"compare_assets",
	"style_asset",
	"pack_asset",
	"font_asset",
	"entity_asset",
	"equipment_asset",
	"particle_asset",
	"codegen_asset",
] as const;

const READ_ONLY_TOOLS = [
	"analyze_asset",
	"validate_asset",
	"palette_asset",
	"material_asset",
	"validate_pack_asset",
	"inspect_asset",
] as const;

type Json = Record<string, unknown>;

function bodyOf(result: McpTextResult): Json {
	const block = result.content[0];
	assert.equal(block?.type, "text");
	return JSON.parse(block?.text ?? "{}") as Json;
}

function expectOk(result: McpTextResult): Json {
	assert.notEqual(result.isError, true, JSON.stringify(bodyOf(result)));
	return bodyOf(result);
}

function expectCode(result: McpTextResult, code: string): Json {
	assert.equal(result.isError, true);
	const body = bodyOf(result);
	assert.equal(body.code, code, JSON.stringify(body));
	return body;
}

function embeddedPng(result: McpTextResult): Buffer {
	const block = result.content[1];
	assert.equal(block?.type, "image");
	assert.equal(block.mimeType, "image/png");
	return Buffer.from(block.data, "base64");
}

/** An inline preview is the written artifact nearest-upscaled by imageScale. */
function assertPreviewMatchesFile(
	inline: McpTextResult,
	file: Uint8Array,
): void {
	const scale = (bodyOf(inline).imageScale as number | undefined) ?? 1;
	const canvas = decodePng(file).canvas;
	if (scale > 1) {
		resize(canvas, canvas.width * scale, canvas.height * scale, "nearest");
	}
	assert.deepEqual(
		new Uint8Array(encodePng(canvas)),
		new Uint8Array(embeddedPng(inline)),
	);
}

export const outputPolicyCases = [
	{
		name: "every writing tool exposes force and mkdir; read-only tools do not",
		async run() {
			assert.equal(MCP_TOOL_NAMES.length, 32);
			assert.deepEqual(
				[...WRITING_TOOLS, ...READ_ONLY_TOOLS].sort(),
				[...MCP_TOOL_NAMES].sort(),
			);
			for (const name of MCP_TOOL_NAMES) {
				const shape = TOOL_INPUT_SCHEMAS[name];
				const writing = (WRITING_TOOLS as readonly string[]).includes(name);
				assert.equal("force" in shape, writing, `${name} force`);
				assert.equal("mkdir" in shape, writing, `${name} mkdir`);
			}
		},
	},
	{
		name: "output policy fields are optional booleans with no baked-in default",
		async run() {
			for (const name of WRITING_TOOLS) {
				const schema = z.object(TOOL_INPUT_SCHEMAS[name]);
				const empty = schema.safeParse({});
				// Required inputs vary by tool; only assert the flag fields when
				// the minimal object already parses.
				if (empty.success) {
					assert.equal(empty.data.force, undefined, `${name} force default`);
					assert.equal(empty.data.mkdir, undefined, `${name} mkdir default`);
				}
				const withFlags = schema.safeParse({ force: true, mkdir: true });
				if (withFlags.success) {
					assert.equal(withFlags.data.force, true, `${name} force=true`);
					assert.equal(withFlags.data.mkdir, true, `${name} mkdir=true`);
				}
			}
			const pixelize = z
				.object(TOOL_INPUT_SCHEMAS.pixelize_asset)
				.parse({ inputPath: PNG_8X8 });
			assert.equal(pixelize.force, undefined);
			assert.equal(pixelize.mkdir, undefined);
			assert.equal(
				z
					.object(TOOL_INPUT_SCHEMAS.analyze_asset)
					.safeParse({ path: PNG_8X8, force: true }).success,
				true,
			);
			assert.equal("force" in TOOL_INPUT_SCHEMAS.analyze_asset, false);
		},
	},
	{
		name: "pixelize default refuses an occupied path with the frozen message",
		async run() {
			const root = await mkdtemp(join(tmpdir(), "mcp-policy-exists-"));
			try {
				const target = join(root, "taken.png");
				await writeFile(target, "old bytes", "utf8");
				const body = expectCode(
					await handlePixelizeAsset({
						inputPath: PNG_8X8,
						size: "16",
						outputPngPath: target,
					}),
					"OUTPUT_EXISTS",
				);
				assert.deepEqual(Object.keys(body), ["code", "message", "hint"]);
				assert.equal(body.message, `Output exists: ${target}.`);
				assert.equal(
					body.hint,
					"Use a different outputPath or remove the existing file.",
				);
				assert.equal(await readFile(target, "utf8"), "old bytes");
			} finally {
				await rm(root, { recursive: true, force: true });
			}
		},
	},
	{
		name: "pixelize default refuses a missing parent with the frozen message",
		async run() {
			const root = await mkdtemp(join(tmpdir(), "mcp-policy-parent-"));
			try {
				const parent = join(root, "not-created");
				const target = join(parent, "out.png");
				const body = expectCode(
					await handlePixelizeAsset({
						inputPath: PNG_8X8,
						size: "16",
						outputPngPath: target,
					}),
					"FILESYSTEM_ERROR",
				);
				assert.deepEqual(Object.keys(body), ["code", "message", "hint"]);
				assert.equal(body.message, `Parent directory is missing: ${parent}.`);
				assert.equal(body.hint, "Create the parent directory first.");
				await assert.rejects(() => readdir(parent));
			} finally {
				await rm(root, { recursive: true, force: true });
			}
		},
	},
	{
		name: "pixelize force overwrites atomically with exact bytes",
		async run() {
			const root = await mkdtemp(join(tmpdir(), "mcp-policy-force-"));
			try {
				const inlineResult = await handlePixelizeAsset({
					inputPath: PNG_8X8,
					size: "16",
				});
				expectOk(inlineResult);
				const target = join(root, "out.png");
				await writeFile(target, "old bytes", "utf8");
				const written = await handlePixelizeAsset({
					inputPath: PNG_8X8,
					size: "16",
					outputPngPath: target,
					force: true,
				});
				const body = expectOk(written);
				assert.equal(written.content.length, 1);
				assert.equal(body.output, target);
				assert.equal("pngBase64" in body, false);
				assertPreviewMatchesFile(
					inlineResult,
					new Uint8Array(await readFile(target)),
				);
			} finally {
				await rm(root, { recursive: true, force: true });
			}
		},
	},
	{
		name: "pixelize mkdir creates parents and still writes only the explicit path",
		async run() {
			const root = await mkdtemp(join(tmpdir(), "mcp-policy-mkdir-"));
			try {
				const inlineResult = await handlePixelizeAsset({
					inputPath: PNG_8X8,
					size: "16",
				});
				expectOk(inlineResult);
				const target = join(root, "a", "b", "out.png");
				const body = expectOk(
					await handlePixelizeAsset({
						inputPath: PNG_8X8,
						size: "16",
						outputPngPath: target,
						mkdir: true,
					}),
				);
				assert.equal(body.output, target);
				assertPreviewMatchesFile(
					inlineResult,
					new Uint8Array(await readFile(target)),
				);
				assert.deepEqual((await readdir(root)).sort(), ["a"]);
			} finally {
				await rm(root, { recursive: true, force: true });
			}
		},
	},
	{
		name: "quantize batch write uses force and mkdir from the request",
		async run() {
			const root = await mkdtemp(join(tmpdir(), "mcp-policy-quantize-"));
			try {
				const input = join(root, "chip.mcpx");
				await writeFile(input, ONE_PIXEL, "utf8");
				const inlineResult = await handleQuantizeAsset({
					inputPath: input,
					colors: 1,
				});
				expectOk(inlineResult);
				const occupied = join(root, "taken.png");
				await writeFile(occupied, "old bytes", "utf8");
				const refused = expectCode(
					await handleQuantizeAsset({
						inputPath: input,
						colors: 1,
						outputPngPath: occupied,
					}),
					"OUTPUT_EXISTS",
				);
				assert.equal(refused.message, `Output exists: ${occupied}.`);
				expectOk(
					await handleQuantizeAsset({
						inputPath: input,
						colors: 1,
						outputPngPath: occupied,
						force: true,
					}),
				);
				assertPreviewMatchesFile(
					inlineResult,
					new Uint8Array(await readFile(occupied)),
				);
				const target = join(root, "deep", "nested", "q.png");
				expectCode(
					await handleQuantizeAsset({
						inputPath: input,
						colors: 1,
						outputPngPath: target,
					}),
					"FILESYSTEM_ERROR",
				);
				expectOk(
					await handleQuantizeAsset({
						inputPath: input,
						colors: 1,
						outputPngPath: target,
						mkdir: true,
					}),
				);
				assertPreviewMatchesFile(
					inlineResult,
					new Uint8Array(await readFile(target)),
				);
			} finally {
				await rm(root, { recursive: true, force: true });
			}
		},
	},
	{
		name: "create_variants honours mkdir for its required directory and force for files",
		async run() {
			const root = await mkdtemp(join(tmpdir(), "mcp-policy-variants-"));
			try {
				const input = join(root, "chip.mcpx");
				await writeFile(input, ONE_PIXEL, "utf8");
				const missing = join(root, "variants");
				const refused = expectCode(
					await handleCreateVariants({
						sourcePath: input,
						materials: ["iron"],
						outputDir: missing,
					}),
					"FILESYSTEM_ERROR",
				);
				assert.equal(
					refused.message,
					`Output directory is missing: ${missing}.`,
				);
				expectOk(
					await handleCreateVariants({
						sourcePath: input,
						materials: ["iron"],
						outputDir: missing,
						mkdir: true,
					}),
				);
				const target = join(missing, "chip_iron.png");
				const first = new Uint8Array(await readFile(target));
				await writeFile(target, "old bytes", "utf8");
				expectCode(
					await handleCreateVariants({
						sourcePath: input,
						materials: ["iron"],
						outputDir: missing,
					}),
					"OUTPUT_EXISTS",
				);
				expectOk(
					await handleCreateVariants({
						sourcePath: input,
						materials: ["iron"],
						outputDir: missing,
						force: true,
					}),
				);
				assert.deepEqual(new Uint8Array(await readFile(target)), first);
			} finally {
				await rm(root, { recursive: true, force: true });
			}
		},
	},
	{
		name: "optimize and model handlers thread force and mkdir into their own writers",
		async run() {
			const root = await mkdtemp(join(tmpdir(), "mcp-policy-shared-"));
			try {
				const input = join(root, "a.png");
				await writeFile(
					input,
					Buffer.from(PNG_VECTORS.V_PATTERN_2X2, "base64"),
				);
				const inlineResult = await handleOptimizeAsset({
					inputPaths: [input],
				});
				expectOk(inlineResult);
				const occupied = join(root, "optimized.png");
				await writeFile(occupied, "old bytes", "utf8");
				expectCode(
					await handleOptimizeAsset({
						inputPaths: [input],
						outputPath: occupied,
					}),
					"OUTPUT_EXISTS",
				);
				expectOk(
					await handleOptimizeAsset({
						inputPaths: [input],
						outputPath: occupied,
						force: true,
					}),
				);
				assertPreviewMatchesFile(
					inlineResult,
					new Uint8Array(await readFile(occupied)),
				);
				const nested = join(root, "new", "b.png");
				expectCode(
					await handleOptimizeAsset({
						inputPaths: [input],
						outputPath: nested,
					}),
					"FILESYSTEM_ERROR",
				);
				expectOk(
					await handleOptimizeAsset({
						inputPaths: [input],
						outputPath: nested,
						mkdir: true,
					}),
				);
				assertPreviewMatchesFile(
					inlineResult,
					new Uint8Array(await readFile(nested)),
				);

				const spec = { textures: { all: "test:block/a" } };
				const modelTarget = join(root, "model.json");
				await writeFile(modelTarget, "old bytes", "utf8");
				expectCode(
					await handleModelAsset({
						mode: "create",
						spec,
						outputPath: modelTarget,
					}),
					"OUTPUT_EXISTS",
				);
				expectOk(
					await handleModelAsset({
						mode: "create",
						spec,
						outputPath: modelTarget,
						force: true,
					}),
				);
				assert.notEqual(await readFile(modelTarget, "utf8"), "old bytes");

				const entityTarget = join(root, "entity.mcpx");
				await writeFile(entityTarget, "old bytes", "utf8");
				expectCode(
					await handleEntityAsset({
						mode: "template",
						outputMcpxPath: entityTarget,
					}),
					"OUTPUT_EXISTS",
				);
				expectOk(
					await handleEntityAsset({
						mode: "template",
						outputMcpxPath: entityTarget,
						force: true,
					}),
				);
				assert.notEqual(await readFile(entityTarget, "utf8"), "old bytes");
			} finally {
				await rm(root, { recursive: true, force: true });
			}
		},
	},
];
