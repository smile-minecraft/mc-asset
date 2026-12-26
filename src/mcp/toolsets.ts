import { McAssetError } from "../core/errors.ts";
import { MCP_SERVER_INSTRUCTIONS } from "./annotations.ts";
import type { McpToolName } from "./schema.ts";

/**
 * Ordered toolset groups. The partition covers the frozen tool registry
 * exactly once; it never renames a tool or changes its input schema.
 */
export const MCP_TOOLSETS = ["core", "textures", "models", "pack"] as const;
export type McpToolset = (typeof MCP_TOOLSETS)[number];

/** `all` and the empty/default selection both mean the full registry. */
export const MCP_TOOLSET_SUPPORTED = ["all", ...MCP_TOOLSETS] as const;

export const MCP_TOOLSET_TOOLS: Readonly<
	Record<McpToolset, readonly McpToolName[]>
> = {
	core: [
		"analyze_asset",
		"validate_asset",
		"inspect_asset",
		"compare_assets",
		"optimize_asset",
		"palette_asset",
		"material_asset",
	],
	textures: [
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
		"mcmeta_asset",
		"style_asset",
	],
	models: [
		"model_asset",
		"entity_asset",
		"equipment_asset",
		"particle_asset",
		"font_asset",
	],
	pack: ["pack_asset", "validate_pack_asset", "codegen_asset"],
};

/** Reverse lookup, derived from the same partition as the group lists. */
export const MCP_TOOL_TO_TOOLSET = Object.fromEntries(
	MCP_TOOLSETS.flatMap((group) =>
		MCP_TOOLSET_TOOLS[group].map((name) => [name, group]),
	),
) as Record<McpToolName, McpToolset>;

/** Commander supplies an array; other callers can pass one string. */
export type ToolsetValues = readonly string[] | string | undefined;

export const MCP_TOOLSET_INSTRUCTION_ALL =
	"Loaded toolsets: all groups (core, textures, models, pack).";

function isToolset(value: string): value is McpToolset {
	return (MCP_TOOLSETS as readonly string[]).includes(value);
}

function invalidToolset(token: string): McAssetError {
	return new McAssetError(
		"INVALID_ARGUMENT",
		token === ""
			? "Empty MCP toolset name; supported toolsets: " +
					`${MCP_TOOLSET_SUPPORTED.join(", ")}.`
			: `Unknown MCP toolset "${token}"; supported toolsets: ` +
					`${MCP_TOOLSET_SUPPORTED.join(", ")}.`,
		{ toolset: token, supported: [...MCP_TOOLSET_SUPPORTED] },
	);
}

function toolsetTokens(values: ToolsetValues): string[] {
	if (values === undefined) {
		return [];
	}
	const entries = typeof values === "string" ? [values] : values;
	const tokens: string[] = [];
	for (const entry of entries) {
		for (const part of entry.split(",")) {
			const token = part.trim();
			if (token === "") {
				throw invalidToolset(token);
			}
			tokens.push(token);
		}
	}
	return tokens;
}

/**
 * Resolve repeated/comma-separated values to groups in first-seen order,
 * deduplicating as we go. `all` (or no values at all) selects every group.
 * Unknown and empty names are rejected here, before a server is constructed.
 */
export function selectedToolsets(values: ToolsetValues): McpToolset[] {
	const tokens = toolsetTokens(values);
	const groups: McpToolset[] = [];
	const seen = new Set<McpToolset>();
	let all = false;
	for (const token of tokens) {
		if (token === "all") {
			all = true;
			continue;
		}
		if (!isToolset(token)) {
			throw invalidToolset(token);
		}
		if (!seen.has(token)) {
			seen.add(token);
			groups.push(token);
		}
	}
	return all || groups.length === 0 ? [...MCP_TOOLSETS] : groups;
}

/** The frozen tool names that belong to the selected groups. */
export function resolveToolsets(values: ToolsetValues): Set<McpToolName> {
	const names = new Set<McpToolName>();
	for (const group of selectedToolsets(values)) {
		for (const name of MCP_TOOLSET_TOOLS[group]) {
			names.add(name);
		}
	}
	return names;
}

/**
 * Initialize instructions always include the frozen workflow guidance and a
 * final line naming the loaded groups, or stating that all groups are loaded.
 */
export function mcpServerInstructions(values: ToolsetValues): string {
	const groups = selectedToolsets(values);
	const loaded =
		groups.length === MCP_TOOLSETS.length
			? MCP_TOOLSET_INSTRUCTION_ALL
			: `Loaded toolsets: ${groups.join(", ")}.`;
	return `${MCP_SERVER_INSTRUCTIONS}\n${loaded}`;
}
