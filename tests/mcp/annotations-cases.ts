import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
	MCP_READ_ONLY_TOOL_NAMES,
	MCP_SERVER_INSTRUCTIONS,
	TOOL_ANNOTATIONS,
} from "../../src/mcp/annotations.ts";
import { MCP_TOOL_NAMES, type McpToolName } from "../../src/mcp/schema.ts";
import { createMcpServer } from "../../src/mcp/server.ts";
import { MCP_TOOLSET_INSTRUCTION_ALL } from "../../src/mcp/toolsets.ts";

const EXPECTED_READ_ONLY = [
	"analyze_asset",
	"inspect_asset",
	"validate_asset",
	"validate_pack_asset",
	"palette_asset",
	"material_asset",
] as const;

export const annotationCases = [
	{
		name: "every frozen tool name has a complete annotation entry",
		async run() {
			assert.equal(MCP_TOOL_NAMES.length, 31);
			assert.deepEqual(
				Object.keys(TOOL_ANNOTATIONS).sort(),
				[...MCP_TOOL_NAMES].sort(),
			);
			for (const name of MCP_TOOL_NAMES) {
				const annotations = TOOL_ANNOTATIONS[name];
				assert.ok(annotations, `missing annotations for ${name}`);
				assert.equal(typeof annotations.readOnlyHint, "boolean", name);
				assert.equal(typeof annotations.destructiveHint, "boolean", name);
				assert.equal(typeof annotations.idempotentHint, "boolean", name);
				assert.equal(typeof annotations.openWorldHint, "boolean", name);
			}
		},
	},
	{
		name: "exactly six tools are read-only and idempotent, none is destructive or open-world",
		async run() {
			assert.deepEqual(
				[...MCP_READ_ONLY_TOOL_NAMES].sort(),
				[...EXPECTED_READ_ONLY].sort(),
			);
			const readOnly = MCP_TOOL_NAMES.filter(
				(name) => TOOL_ANNOTATIONS[name].readOnlyHint === true,
			);
			assert.deepEqual(readOnly.sort(), [...EXPECTED_READ_ONLY].sort());
			const readOnlySet = new Set<string>(MCP_READ_ONLY_TOOL_NAMES);
			for (const name of MCP_TOOL_NAMES) {
				const annotations = TOOL_ANNOTATIONS[name];
				assert.equal(annotations.destructiveHint, false, name);
				assert.equal(annotations.openWorldHint, false, name);
				assert.equal(annotations.idempotentHint, readOnlySet.has(name), name);
			}
		},
	},
	{
		name: "initialize carries non-empty instructions and tools/list exposes the hints",
		async run() {
			const [clientTransport, serverTransport] =
				InMemoryTransport.createLinkedPair();
			const client = new Client({
				name: "mc-asset-annotations-test",
				version: "0.0.0",
			});
			const server = createMcpServer();
			await Promise.all([
				client.connect(clientTransport),
				server.connect(serverTransport),
			]);
			try {
				const instructions = client.getInstructions();
				assert.equal(typeof instructions, "string");
				assert.equal(
					instructions,
					`${MCP_SERVER_INSTRUCTIONS}\n${MCP_TOOLSET_INSTRUCTION_ALL}`,
				);
				const text = instructions ?? "";
				assert.ok(text.trim().length > 0);
				const lines = text.split("\n");
				assert.ok(lines.length >= 5 && lines.length <= 8);
				for (const phrase of [
					"grid",
					"batch",
					"per-pixel",
					"Inspect",
					"validate",
					"output paths",
					"error codes",
				]) {
					assert.ok(text.includes(phrase), `instructions miss ${phrase}`);
				}

				const listed = await client.listTools();
				assert.equal(listed.tools.length, 31);
				for (const tool of listed.tools) {
					const expected = TOOL_ANNOTATIONS[tool.name as McpToolName];
					assert.ok(expected, `unexpected tool ${tool.name}`);
					assert.ok(tool.annotations, `missing wire hints for ${tool.name}`);
					assert.equal(
						tool.annotations?.readOnlyHint,
						expected.readOnlyHint,
						tool.name,
					);
					assert.equal(tool.annotations?.destructiveHint, false, tool.name);
					assert.equal(
						tool.annotations?.idempotentHint,
						expected.idempotentHint,
						tool.name,
					);
					assert.equal(tool.annotations?.openWorldHint, false, tool.name);
				}
			} finally {
				await client.close();
				await server.close();
			}
		},
	},
];
