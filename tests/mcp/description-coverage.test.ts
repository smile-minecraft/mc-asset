import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type McpToolName, TOOL_INPUT_SCHEMAS } from "../../src/mcp/schema.ts";
import { MCP_TOOLS } from "../../src/mcp/tools.ts";

interface SchemaDef {
	typeName?: string;
	values?: unknown[];
	innerType?: SchemaField;
}

interface SchemaField {
	_def?: SchemaDef;
}

/** Zod 3 keeps enum members in `._def.values`, optionally behind a wrapper. */
function unwrap(field: unknown): SchemaField | null {
	let current = field as SchemaField | null;
	while (current?._def !== undefined) {
		const def = current._def;
		if (
			(def.typeName === "ZodOptional" ||
				def.typeName === "ZodNullable" ||
				def.typeName === "ZodDefault" ||
				def.typeName === "ZodBranded") &&
			def.innerType !== undefined
		) {
			current = def.innerType;
			continue;
		}
		return current;
	}
	return null;
}

function modeValues(tool: McpToolName): string[] | null {
	const shape = TOOL_INPUT_SCHEMAS[tool] as unknown as Record<string, unknown>;
	const field = unwrap(shape.mode);
	const def = field?._def;
	if (def?.typeName !== "ZodEnum" || !Array.isArray(def.values)) return null;
	return def.values.filter(
		(value): value is string => typeof value === "string",
	);
}

function appearsAsWord(text: string, value: string): boolean {
	const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	return new RegExp(`(^|[^a-z0-9])${escaped}($|[^a-z0-9])`, "i").test(text);
}

function requireTool(name: McpToolName) {
	const tool = MCP_TOOLS.find((entry) => entry.name === name);
	if (tool === undefined) throw new Error(`missing tool ${name}`);
	return tool;
}

const MODE_TOOLS = [
	"optimize_asset",
	"model_asset",
	"entity_asset",
	"mcmeta_asset",
	"palette_asset",
	"material_asset",
	"preview_asset",
	"animate_asset",
	"inspect_asset",
	"style_asset",
	"pack_asset",
	"compare_assets",
] as const satisfies readonly McpToolName[];

describe("MCP tool description coverage", () => {
	test("every mode enum value is named in its tool description", () => {
		const covered: string[] = [];
		for (const tool of MCP_TOOLS) {
			const values = modeValues(tool.name);
			if (values === null) continue;
			covered.push(tool.name);
			for (const value of values) {
				expect(
					appearsAsWord(tool.description, value),
					`${tool.name} description must name mode "${value}"`,
				).toBe(true);
			}
		}
		// Guard against a vacuous pass if the mode fields ever disappear.
		expect([...covered].sort()).toEqual([...MODE_TOOLS].sort());
	});

	test("optimize_asset names its input selectors and output controls", () => {
		const tool = requireTool("optimize_asset");
		for (const field of [
			"inputPaths",
			"inputDir",
			"recursive",
			"dryRun",
			"outputPath",
			"outputDir",
		]) {
			expect(
				appearsAsWord(tool.description, field),
				`optimize_asset description must name ${field}`,
			).toBe(true);
		}
	});

	test("recolor_asset accepts editable sources and flat PNGs", () => {
		const tool = requireTool("recolor_asset");
		expect(appearsAsWord(tool.description, ".mcpx")).toBe(true);
		expect(appearsAsWord(tool.description, "PNG")).toBe(true);
		expect(appearsAsWord(tool.description, "flat")).toBe(true);
	});

	test("README lists 31 tools and no longer claims twenty-five", () => {
		const readmePath = fileURLToPath(
			new URL("../../README.md", import.meta.url),
		);
		const readme = readFileSync(readmePath, "utf8");
		expect(readme.includes("twenty-five")).toBe(false);
		const section =
			readme.split("### Exposed MCP Tools")[1]?.split("\n### ")[0] ?? "";
		const rows = section
			.split("\n")
			.filter((line) => /^\|\s*`[a-z_]+`\s*\|/.test(line));
		expect(rows).toHaveLength(31);
	});
});
