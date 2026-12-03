import { afterEach, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { MCP_SERVER_INSTRUCTIONS } from "../../src/mcp/annotations.ts";
import {
	MCP_TOOLSET_TOOLS,
	MCP_TOOLSETS,
	type McpToolset,
} from "../../src/mcp/toolsets.ts";
import { toolsetCases } from "./toolsets-cases.ts";

let client: Client | undefined;

afterEach(async () => {
	if (client !== undefined) {
		const current = client;
		client = undefined;
		await current.close().catch(() => undefined);
	}
});

describe("mcp toolsets", () => {
	for (const entry of toolsetCases) {
		test(entry.name, entry.run, 30_000);
	}

	test("bun CLI --toolsets core exposes exactly the core tools", async () => {
		const transport = new StdioClientTransport({
			command: "bun",
			args: ["src/cli/index.ts", "mcp", "--toolsets", "core"],
		});
		client = new Client({ name: "mc-asset-toolsets-probe", version: "0.0.0" });
		await client.connect(transport);
		const listed = await client.listTools();
		expect(listed.tools.map((tool) => tool.name).sort()).toEqual(
			[...MCP_TOOLSET_TOOLS.core].sort(),
		);
		expect(listed.tools).toHaveLength(7);
		expect(client.getInstructions()).toBe(
			`${MCP_SERVER_INSTRUCTIONS}\nLoaded toolsets: core.`,
		);
	}, 30_000);

	test("bun CLI repeated and comma-separated groups dedupe in a real handshake", async () => {
		const transport = new StdioClientTransport({
			command: "bun",
			args: [
				"src/cli/index.ts",
				"mcp",
				"--toolsets",
				"core,pack",
				"--toolsets",
				"pack,models",
			],
		});
		client = new Client({ name: "mc-asset-toolsets-probe", version: "0.0.0" });
		await client.connect(transport);
		const listed = await client.listTools();
		const expected = (["core", "pack", "models"] as McpToolset[]).flatMap(
			(group) => [...MCP_TOOLSET_TOOLS[group]],
		);
		expect(listed.tools.map((tool) => tool.name).sort()).toEqual(
			[...expected].sort(),
		);
		expect(client.getInstructions()).toBe(
			`${MCP_SERVER_INSTRUCTIONS}\nLoaded toolsets: core, pack, models.`,
		);
	}, 30_000);

	test("bun CLI --toolsets all keeps the full 31-tool surface", async () => {
		const transport = new StdioClientTransport({
			command: "bun",
			args: ["src/cli/index.ts", "mcp", "--toolsets", "all"],
		});
		client = new Client({ name: "mc-asset-toolsets-probe", version: "0.0.0" });
		await client.connect(transport);
		const listed = await client.listTools();
		expect(listed.tools).toHaveLength(31);
		expect(MCP_TOOLSETS).toHaveLength(4);
	}, 30_000);
});
