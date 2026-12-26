import process from "node:process";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { VERSION } from "../index.ts";
import { TOOL_ANNOTATIONS } from "./annotations.ts";
import {
	handleAnalyzeAsset,
	handleAnimateAsset,
	handleApplyAssetOperations,
	handleBuildAsset,
	handleCleanupAsset,
	handleCodegenAsset,
	handleCompareAssets,
	handleCreateVariants,
	handleEntityAsset,
	handleEquipmentAsset,
	handleFontAsset,
	handleGenerateAsset,
	handleImportAsset,
	handleInspectAsset,
	handleMaterialAsset,
	handleMcmetaAsset,
	handleModelAsset,
	handleOptimizeAsset,
	handlePackAsset,
	handlePaletteAsset,
	handleParticleAsset,
	handlePixelizeAsset,
	handlePreviewAsset,
	handleQuantizeAsset,
	handleRecolorAsset,
	handleRenderPixelAsset,
	handleScaleGuiAsset,
	handleStyleAsset,
	handleTileAsset,
	handleTransformAsset,
	handleValidateAsset,
	handleValidatePackAsset,
} from "./handlers.ts";
import { type McpToolName, TOOL_INPUT_SCHEMAS } from "./schema.ts";
import { MCP_TOOLS } from "./tools.ts";
import {
	mcpServerInstructions,
	resolveToolsets,
	type ToolsetValues,
} from "./toolsets.ts";

export const MCP_SERVER_NAME = "mc-asset";

function toolDescription(name: McpToolName): string {
	const found = MCP_TOOLS.find((tool) => tool.name === name);
	if (found === undefined) {
		throw new Error(`Unknown MCP tool: ${name}.`);
	}
	return found.description;
}

/**
 * Build the stdio MCP server: the frozen tool surface hangs directly off
 * Core through the handlers module (no reimplemented image logic). Each
 * tool is registered explicitly so the handler argument type always
 * matches its input schema.
 */
export function createMcpServer(toolsets?: ToolsetValues): McpServer {
	const selected = resolveToolsets(toolsets);
	const server = new McpServer(
		{ name: MCP_SERVER_NAME, version: VERSION },
		{ instructions: mcpServerInstructions(toolsets) },
	);
	// Keep the frozen registration order; each name is registered at most once.
	const register = (name: McpToolName, add: () => void): void => {
		if (selected.has(name)) {
			add();
		}
	};
	register("analyze_asset", () => {
		server.registerTool(
			"analyze_asset",
			{
				description: toolDescription("analyze_asset"),
				inputSchema: TOOL_INPUT_SCHEMAS.analyze_asset,
				annotations: TOOL_ANNOTATIONS.analyze_asset,
			},
			handleAnalyzeAsset,
		);
	});
	register("pixelize_asset", () => {
		server.registerTool(
			"pixelize_asset",
			{
				description: toolDescription("pixelize_asset"),
				inputSchema: TOOL_INPUT_SCHEMAS.pixelize_asset,
				annotations: TOOL_ANNOTATIONS.pixelize_asset,
			},
			handlePixelizeAsset,
		);
	});
	register("render_pixel_asset", () => {
		server.registerTool(
			"render_pixel_asset",
			{
				description: toolDescription("render_pixel_asset"),
				inputSchema: TOOL_INPUT_SCHEMAS.render_pixel_asset,
				annotations: TOOL_ANNOTATIONS.render_pixel_asset,
			},
			handleRenderPixelAsset,
		);
	});
	register("apply_asset_operations", () => {
		server.registerTool(
			"apply_asset_operations",
			{
				description: toolDescription("apply_asset_operations"),
				inputSchema: TOOL_INPUT_SCHEMAS.apply_asset_operations,
				annotations: TOOL_ANNOTATIONS.apply_asset_operations,
			},
			handleApplyAssetOperations,
		);
	});
	register("recolor_asset", () => {
		server.registerTool(
			"recolor_asset",
			{
				description: toolDescription("recolor_asset"),
				inputSchema: TOOL_INPUT_SCHEMAS.recolor_asset,
				annotations: TOOL_ANNOTATIONS.recolor_asset,
			},
			handleRecolorAsset,
		);
	});
	register("create_variants", () => {
		server.registerTool(
			"create_variants",
			{
				description: toolDescription("create_variants"),
				inputSchema: TOOL_INPUT_SCHEMAS.create_variants,
				annotations: TOOL_ANNOTATIONS.create_variants,
			},
			handleCreateVariants,
		);
	});
	register("validate_asset", () => {
		server.registerTool(
			"validate_asset",
			{
				description: toolDescription("validate_asset"),
				inputSchema: TOOL_INPUT_SCHEMAS.validate_asset,
				annotations: TOOL_ANNOTATIONS.validate_asset,
			},
			handleValidateAsset,
		);
	});
	register("import_asset", () => {
		server.registerTool(
			"import_asset",
			{
				description: toolDescription("import_asset"),
				inputSchema: TOOL_INPUT_SCHEMAS.import_asset,
				annotations: TOOL_ANNOTATIONS.import_asset,
			},
			handleImportAsset,
		);
	});
	register("build_asset", () => {
		server.registerTool(
			"build_asset",
			{
				description: toolDescription("build_asset"),
				inputSchema: TOOL_INPUT_SCHEMAS.build_asset,
				annotations: TOOL_ANNOTATIONS.build_asset,
			},
			handleBuildAsset,
		);
	});
	register("transform_asset", () => {
		server.registerTool(
			"transform_asset",
			{
				description: toolDescription("transform_asset"),
				inputSchema: TOOL_INPUT_SCHEMAS.transform_asset,
				annotations: TOOL_ANNOTATIONS.transform_asset,
			},
			handleTransformAsset,
		);
	});
	register("quantize_asset", () => {
		server.registerTool(
			"quantize_asset",
			{
				description: toolDescription("quantize_asset"),
				inputSchema: TOOL_INPUT_SCHEMAS.quantize_asset,
				annotations: TOOL_ANNOTATIONS.quantize_asset,
			},
			handleQuantizeAsset,
		);
	});
	register("cleanup_asset", () => {
		server.registerTool(
			"cleanup_asset",
			{
				description: toolDescription("cleanup_asset"),
				inputSchema: TOOL_INPUT_SCHEMAS.cleanup_asset,
				annotations: TOOL_ANNOTATIONS.cleanup_asset,
			},
			handleCleanupAsset,
		);
	});
	register("palette_asset", () => {
		server.registerTool(
			"palette_asset",
			{
				description: toolDescription("palette_asset"),
				inputSchema: TOOL_INPUT_SCHEMAS.palette_asset,
				annotations: TOOL_ANNOTATIONS.palette_asset,
			},
			handlePaletteAsset,
		);
	});
	register("material_asset", () => {
		server.registerTool(
			"material_asset",
			{
				description: toolDescription("material_asset"),
				inputSchema: TOOL_INPUT_SCHEMAS.material_asset,
				annotations: TOOL_ANNOTATIONS.material_asset,
			},
			handleMaterialAsset,
		);
	});
	register("tile_asset", () => {
		server.registerTool(
			"tile_asset",
			{
				description: toolDescription("tile_asset"),
				inputSchema: TOOL_INPUT_SCHEMAS.tile_asset,
				annotations: TOOL_ANNOTATIONS.tile_asset,
			},
			handleTileAsset,
		);
	});
	register("generate_asset", () => {
		server.registerTool(
			"generate_asset",
			{
				description: toolDescription("generate_asset"),
				inputSchema: TOOL_INPUT_SCHEMAS.generate_asset,
				annotations: TOOL_ANNOTATIONS.generate_asset,
			},
			handleGenerateAsset,
		);
	});
	register("preview_asset", () => {
		server.registerTool(
			"preview_asset",
			{
				description: toolDescription("preview_asset"),
				inputSchema: TOOL_INPUT_SCHEMAS.preview_asset,
				annotations: TOOL_ANNOTATIONS.preview_asset,
			},
			handlePreviewAsset,
		);
	});
	register("animate_asset", () => {
		server.registerTool(
			"animate_asset",
			{
				description: toolDescription("animate_asset"),
				inputSchema: TOOL_INPUT_SCHEMAS.animate_asset,
				annotations: TOOL_ANNOTATIONS.animate_asset,
			},
			handleAnimateAsset,
		);
	});
	register("validate_pack_asset", () => {
		server.registerTool(
			"validate_pack_asset",
			{
				description: toolDescription("validate_pack_asset"),
				inputSchema: TOOL_INPUT_SCHEMAS.validate_pack_asset,
				annotations: TOOL_ANNOTATIONS.validate_pack_asset,
			},
			handleValidatePackAsset,
		);
	});
	register("scale_gui_asset", () => {
		server.registerTool(
			"scale_gui_asset",
			{
				description: toolDescription("scale_gui_asset"),
				inputSchema: TOOL_INPUT_SCHEMAS.scale_gui_asset,
				annotations: TOOL_ANNOTATIONS.scale_gui_asset,
			},
			handleScaleGuiAsset,
		);
	});
	register("inspect_asset", () => {
		server.registerTool(
			"inspect_asset",
			{
				description: toolDescription("inspect_asset"),
				inputSchema: TOOL_INPUT_SCHEMAS.inspect_asset,
				annotations: TOOL_ANNOTATIONS.inspect_asset,
			},
			handleInspectAsset,
		);
	});
	register("optimize_asset", () => {
		server.registerTool(
			"optimize_asset",
			{
				description: toolDescription("optimize_asset"),
				inputSchema: TOOL_INPUT_SCHEMAS.optimize_asset,
				annotations: TOOL_ANNOTATIONS.optimize_asset,
			},
			handleOptimizeAsset,
		);
	});
	register("model_asset", () => {
		server.registerTool(
			"model_asset",
			{
				description: toolDescription("model_asset"),
				inputSchema: TOOL_INPUT_SCHEMAS.model_asset,
				annotations: TOOL_ANNOTATIONS.model_asset,
			},
			handleModelAsset,
		);
	});
	register("mcmeta_asset", () => {
		server.registerTool(
			"mcmeta_asset",
			{
				description: toolDescription("mcmeta_asset"),
				inputSchema: TOOL_INPUT_SCHEMAS.mcmeta_asset,
				annotations: TOOL_ANNOTATIONS.mcmeta_asset,
			},
			handleMcmetaAsset,
		);
	});
	register("compare_assets", () => {
		server.registerTool(
			"compare_assets",
			{
				description: toolDescription("compare_assets"),
				inputSchema: TOOL_INPUT_SCHEMAS.compare_assets,
				annotations: TOOL_ANNOTATIONS.compare_assets,
			},
			handleCompareAssets,
		);
	});
	register("style_asset", () => {
		server.registerTool(
			"style_asset",
			{
				description: toolDescription("style_asset"),
				inputSchema: TOOL_INPUT_SCHEMAS.style_asset,
				annotations: TOOL_ANNOTATIONS.style_asset,
			},
			handleStyleAsset,
		);
	});
	register("pack_asset", () => {
		server.registerTool(
			"pack_asset",
			{
				description: toolDescription("pack_asset"),
				inputSchema: TOOL_INPUT_SCHEMAS.pack_asset,
				annotations: TOOL_ANNOTATIONS.pack_asset,
			},
			handlePackAsset,
		);
	});
	register("particle_asset", () => {
		server.registerTool(
			"particle_asset",
			{
				description: toolDescription("particle_asset"),
				inputSchema: TOOL_INPUT_SCHEMAS.particle_asset,
				annotations: TOOL_ANNOTATIONS.particle_asset,
			},
			handleParticleAsset,
		);
	});
	register("font_asset", () => {
		server.registerTool(
			"font_asset",
			{
				description: toolDescription("font_asset"),
				inputSchema: TOOL_INPUT_SCHEMAS.font_asset,
				annotations: TOOL_ANNOTATIONS.font_asset,
			},
			handleFontAsset,
		);
	});
	register("entity_asset", () => {
		server.registerTool(
			"entity_asset",
			{
				description: toolDescription("entity_asset"),
				inputSchema: TOOL_INPUT_SCHEMAS.entity_asset,
				annotations: TOOL_ANNOTATIONS.entity_asset,
			},
			handleEntityAsset,
		);
	});
	register("equipment_asset", () => {
		server.registerTool(
			"equipment_asset",
			{
				description: toolDescription("equipment_asset"),
				inputSchema: TOOL_INPUT_SCHEMAS.equipment_asset,
				annotations: TOOL_ANNOTATIONS.equipment_asset,
			},
			handleEquipmentAsset,
		);
	});
	register("codegen_asset", () => {
		server.registerTool(
			"codegen_asset",
			{
				description: toolDescription("codegen_asset"),
				inputSchema: TOOL_INPUT_SCHEMAS.codegen_asset,
				annotations: TOOL_ANNOTATIONS.codegen_asset,
			},
			handleCodegenAsset,
		);
	});
	return server;
}

/**
 * Serve MCP over stdio: stdout carries only MCP JSON-RPC, diagnostics go
 * to stderr, and the process ends when stdin closes. Uses only node:
 * imports on this path, so the bundled dist runs under plain Node.
 */
export async function runMcpServer(toolsets?: ToolsetValues): Promise<number> {
	// A bad toolset must throw before the stdio transport is connected.
	const server = createMcpServer(toolsets);
	try {
		await server.connect(new StdioServerTransport());
		return 0;
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		process.stderr.write(
			`error [INTERNAL_ERROR] mcp server failed: ${message}\n`,
		);
		return 1;
	}
}
