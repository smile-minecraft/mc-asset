import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { OutputSink, OutputStreams } from "../../src/cli/channels.ts";
import { exitCodeForMcAssetError } from "../../src/cli/exit.ts";
import { runCli } from "../../src/cli/program.ts";
import { McAssetError } from "../../src/core/errors.ts";
import { MCP_SERVER_INSTRUCTIONS } from "../../src/mcp/annotations.ts";
import { MCP_TOOL_NAMES } from "../../src/mcp/schema.ts";
import { createMcpServer } from "../../src/mcp/server.ts";
import {
	MCP_TOOL_TO_TOOLSET,
	MCP_TOOLSET_INSTRUCTION_ALL,
	MCP_TOOLSET_SUPPORTED,
	MCP_TOOLSET_TOOLS,
	MCP_TOOLSETS,
	type McpToolset,
	mcpServerInstructions,
	resolveToolsets,
	selectedToolsets,
	type ToolsetValues,
} from "../../src/mcp/toolsets.ts";

const EXPECTED: Record<McpToolset, readonly string[]> = {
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

async function listedThroughServer(values: ToolsetValues): Promise<{
	names: string[];
	instructions: string;
}> {
	const [clientTransport, serverTransport] =
		InMemoryTransport.createLinkedPair();
	const client = new Client({
		name: "mc-asset-toolsets-test",
		version: "0.0.0",
	});
	const server = createMcpServer(values);
	await Promise.all([
		client.connect(clientTransport),
		server.connect(serverTransport),
	]);
	try {
		const listed = await client.listTools();
		return {
			names: listed.tools.map((tool) => tool.name),
			instructions: client.getInstructions() ?? "",
		};
	} finally {
		await client.close();
		await server.close();
	}
}

function sink(parts: string[]): OutputSink {
	return {
		write(chunk: string | Uint8Array): void {
			parts.push(
				typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk),
			);
		},
	};
}

async function runCliCapture(argv: readonly string[]): Promise<{
	code: number;
	stdout: string;
	stderr: string;
}> {
	const stdout: string[] = [];
	const stderr: string[] = [];
	const streams: OutputStreams = { stdout: sink(stdout), stderr: sink(stderr) };
	const saved = process.exitCode;
	try {
		process.exitCode = undefined;
		const code = await runCli(["node", "mc-asset", ...argv], streams);
		return { code, stdout: stdout.join(""), stderr: stderr.join("") };
	} finally {
		process.exitCode = saved;
	}
}

export const toolsetCases: Array<{
	name: string;
	run(): void | Promise<void>;
}> = [
	{
		name: "four groups partition the frozen 32 tools exactly once",
		run() {
			assert.deepEqual(
				[...MCP_TOOLSETS],
				["core", "textures", "models", "pack"],
			);
			assert.equal(MCP_TOOL_NAMES.length, 32);
			for (const group of MCP_TOOLSETS) {
				assert.deepEqual(
					[...MCP_TOOLSET_TOOLS[group]],
					EXPECTED[group],
					`${group} members`,
				);
			}
			const partitioned = MCP_TOOLSETS.flatMap((group) => [
				...MCP_TOOLSET_TOOLS[group],
			]);
			assert.equal(partitioned.length, 32, "every group member counted once");
			assert.equal(new Set(partitioned).size, 32, "no duplicate membership");
			assert.deepEqual([...partitioned].sort(), [...MCP_TOOL_NAMES].sort());
			assert.deepEqual(
				Object.keys(MCP_TOOL_TO_TOOLSET).sort(),
				[...MCP_TOOL_NAMES].sort(),
			);
			for (const name of MCP_TOOL_NAMES) {
				const owner = MCP_TOOLSETS.find((group) =>
					(MCP_TOOLSET_TOOLS[group] as readonly string[]).includes(name),
				);
				assert.ok(owner !== undefined, `${name} belongs to a group`);
				assert.equal(
					MCP_TOOL_TO_TOOLSET[name],
					owner,
					`${name} reverse lookup`,
				);
			}
		},
	},
	{
		name: "no value and all select every tool",
		run() {
			for (const values of [
				undefined,
				[],
				"all",
				["all"],
				["core", "all"],
			] as ToolsetValues[]) {
				const names = resolveToolsets(values);
				assert.equal(names.size, 32, "all tools selected");
				assert.deepEqual([...names].sort(), [...MCP_TOOL_NAMES].sort());
				assert.deepEqual(selectedToolsets(values), [...MCP_TOOLSETS]);
				assert.equal(
					mcpServerInstructions(values),
					`${MCP_SERVER_INSTRUCTIONS}\n${MCP_TOOLSET_INSTRUCTION_ALL}`,
				);
			}
		},
	},
	{
		name: "createMcpServer registers each single group and names it in instructions",
		async run() {
			for (const group of MCP_TOOLSETS) {
				const listed = await listedThroughServer([group]);
				assert.deepEqual(
					[...listed.names].sort(),
					[...EXPECTED[group]].sort(),
					`${group} tools/list`,
				);
				assert.equal(
					listed.instructions,
					`${MCP_SERVER_INSTRUCTIONS}\nLoaded toolsets: ${group}.`,
					`${group} instructions`,
				);
			}
		},
	},
	{
		name: "comma-separated and repeated values dedupe, keep order, and union tools",
		async run() {
			const values = ["core,pack", "models", "core"];
			assert.deepEqual(selectedToolsets(values), ["core", "pack", "models"]);
			const selected = resolveToolsets(values);
			const union = new Set(
				["core", "pack", "models"].flatMap((group) => [
					...MCP_TOOLSET_TOOLS[group as McpToolset],
				]),
			);
			assert.deepEqual([...selected].sort(), [...union].sort());
			assert.deepEqual(selectedToolsets(["core", "core"]), ["core"]);
			assert.equal(resolveToolsets(["core", "core"]).size, 7);
			const listed = await listedThroughServer(values);
			assert.deepEqual(
				listed.names,
				MCP_TOOL_NAMES.filter((name) => selected.has(name)),
				"frozen registration order preserved",
			);
			assert.ok(
				listed.instructions.endsWith("\nLoaded toolsets: core, pack, models."),
				"instructions name the selected groups in order",
			);
		},
	},
	{
		name: "unknown and empty groups raise INVALID_ARGUMENT with the supported list",
		run() {
			for (const values of [
				["bogus"],
				[""],
				["core,"],
				[",core"],
				["core, "],
				"nope",
			] as ToolsetValues[]) {
				let caught: unknown;
				try {
					resolveToolsets(values);
				} catch (error) {
					caught = error;
				}
				assert.ok(
					caught instanceof McAssetError,
					`McAssetError for ${JSON.stringify(values)}`,
				);
				if (!(caught instanceof McAssetError)) continue;
				assert.equal(caught.code, "INVALID_ARGUMENT");
				assert.equal(exitCodeForMcAssetError(caught), 2);
				const details = caught.details as
					| { toolset?: unknown; supported?: unknown }
					| undefined;
				assert.deepEqual(
					details?.supported,
					[...MCP_TOOLSET_SUPPORTED],
					"supported groups in error details",
				);
				assert.equal(typeof details?.toolset, "string");
				assert.ok(
					caught.message.includes(MCP_TOOLSET_SUPPORTED.join(", ")),
					"message lists supported groups",
				);
				assert.throws(
					() => createMcpServer(values),
					(error: unknown) =>
						error instanceof McAssetError && error.code === "INVALID_ARGUMENT",
					"server construction refuses bad groups",
				);
			}
		},
	},
	{
		name: "CLI rejects bad groups on plain and --json paths before starting stdio",
		async run() {
			const plain = await runCliCapture(["mcp", "--toolsets", "bogus"]);
			assert.equal(plain.code, 2, "plain exit code");
			assert.ok(
				plain.stdout.includes("[INVALID_ARGUMENT]"),
				"plain error line",
			);
			assert.ok(
				plain.stdout.includes(MCP_TOOLSET_SUPPORTED.join(", ")),
				"plain error names supported groups",
			);
			assert.equal(plain.stderr, "", "no diagnostics on stderr");

			const json = await runCliCapture([
				"mcp",
				"--toolsets",
				"core,",
				"--json",
			]);
			assert.equal(json.code, 2, "json exit code");
			const envelope = JSON.parse(json.stdout) as {
				success?: unknown;
				error?: {
					code?: unknown;
					message?: unknown;
					details?: {
						toolset?: unknown;
						supported?: unknown;
					};
				};
				result?: unknown;
			};
			assert.equal(envelope.success, false, "failure envelope");
			assert.equal(envelope.error?.code, "INVALID_ARGUMENT");
			assert.equal(envelope.error?.details?.toolset, "");
			assert.deepEqual(envelope.error?.details?.supported, [
				...MCP_TOOLSET_SUPPORTED,
			]);
			assert.equal(envelope.result, undefined, "no result envelope");
			assert.equal(json.stderr, "", "envelope stays on stdout");
		},
	},
];
