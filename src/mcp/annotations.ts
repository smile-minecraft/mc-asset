import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { MCP_TOOL_NAMES, type McpToolName } from "./schema.ts";

/**
 * The only tools that never write a file. Every other tool can emit bytes
 * when an explicit output path is supplied, so it must not be advertised
 * as read-only. Validation and inspection still report findings inline.
 */
export const MCP_READ_ONLY_TOOL_NAMES = [
	"analyze_asset",
	"inspect_asset",
	"validate_asset",
	"validate_pack_asset",
	"palette_asset",
	"material_asset",
] as const satisfies readonly McpToolName[];

const READ_ONLY = new Set<string>(MCP_READ_ONLY_TOOL_NAMES);

/**
 * Hints exposed in tools/list. Derived from the frozen tool registry so a
 * new tool cannot silently ship without annotations. Nothing here changes
 * a schema or a handler; these are advisory hints for MCP clients.
 */
export const TOOL_ANNOTATIONS: Record<McpToolName, ToolAnnotations> =
	Object.fromEntries(
		MCP_TOOL_NAMES.map((name) => [
			name,
			{
				readOnlyHint: READ_ONLY.has(name),
				destructiveHint: false,
				idempotentHint: READ_ONLY.has(name),
				openWorldHint: false,
			} satisfies ToolAnnotations,
		]),
	) as Record<McpToolName, ToolAnnotations>;

/**
 * Server-level guidance returned in the initialize response. Kept in sync
 * with the documented workflow: no per-pixel tool, grid/batch first,
 * inspect before and after, explicit outputs, and registry error codes.
 */
export const MCP_SERVER_INSTRUCTIONS = [
	"Prefer grid and batch tools (render_pixel_asset, apply_asset_operations) over per-pixel calls; there is no set_pixel tool.",
	"Inspect or analyze an asset before editing it, then inspect or validate again to confirm the change.",
	"Pass explicit output paths for writes; omitted paths embed the artifact inline instead of writing a file.",
	"An existing output path is refused by default; some write tools accept force for a deliberate replacement, otherwise pick a new path.",
	"Use a fixed seed for procedural tools so identical inputs produce byte-identical output.",
	"Do not invent tool names or fields: the tool surface is frozen, so read each tool description first.",
	"Rely on the documented error codes (INVALID_ARGUMENT, ARGUMENT_CONFLICT, OUTPUT_EXISTS, FILESYSTEM_ERROR, ...) rather than message text.",
].join("\n");
