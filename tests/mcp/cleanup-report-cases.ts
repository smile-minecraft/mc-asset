import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLEANUP_CLASSES } from "../../src/core/cleanup.ts";
import {
	type CleanupAssetInput,
	handleCleanupAsset,
	type McpTextResult,
} from "../../src/mcp/handlers.ts";
import { MCP_TOOL_NAMES, TOOL_INPUT_SCHEMAS } from "../../src/mcp/schema.ts";

const PNG_INPUT = join("tests", "cli", "fixtures", "px-8x8.png");

type Json = Record<string, unknown>;

function bodyOf(result: McpTextResult): Json {
	const block = result.content[0];
	assert.equal(block?.type, "text", "first content block must be text");
	assert.ok(block?.type === "text");
	return JSON.parse(block.text) as Json;
}

function expectOk(result: McpTextResult): Json {
	assert.notEqual(result.isError, true, JSON.stringify(result.content));
	return bodyOf(result);
}

function expectCode(result: McpTextResult, code: string): void {
	assert.equal(result.isError, true, JSON.stringify(result.content));
	const body = bodyOf(result);
	assert.equal(body.code, code, JSON.stringify(body));
}

function zeroCounts(): Record<string, number> {
	const counts: Record<string, number> = {};
	for (const name of CLEANUP_CLASSES) {
		counts[name] = 0;
	}
	return counts;
}

function assertCountShape(value: unknown, label: string): void {
	assert.equal(typeof value, "object", label + " must be an object");
	assert.notEqual(value, null, label + " must not be null");
	const record = value as Record<string, unknown>;
	assert.deepEqual(
		Object.keys(record).sort(),
		[...CLEANUP_CLASSES].sort(),
		label + " must key every cleanup class",
	);
	for (const name of CLEANUP_CLASSES) {
		assert.equal(
			typeof record[name],
			"number",
			label + "." + name + " must be a number",
		);
		assert.ok(
			(record[name] as number) >= 0,
			label + "." + name + " must be non-negative",
		);
	}
}

async function withInput<T>(
	run: (dir: string, input: string) => Promise<T>,
): Promise<T> {
	const dir = await mkdtemp(join(tmpdir(), "mc-asset-cleanup-mcp-"));
	try {
		const input = join(dir, "input.png");
		await writeFile(input, await readFile(PNG_INPUT));
		return await run(dir, input);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

const writeSideConflicts: { name: string; args: Record<string, unknown> }[] = [
	{ name: "fix", args: { fix: "outlier" } },
	{ name: "outputPngPath", args: { outputPngPath: "out.png" } },
	{ name: "outputMcpxPath", args: { outputMcpxPath: "out.mcpx" } },
	{ name: "force", args: { force: true } },
	{ name: "mkdir", args: { mkdir: true } },
];

export const cleanupReportMcpCases = [
	{
		name: "cleanup_asset schema exposes optional boolean reportOnly and keeps 31 tool names",
		async run() {
			assert.equal(MCP_TOOL_NAMES.length, 31);
			assert.ok(
				(MCP_TOOL_NAMES as readonly string[]).includes("cleanup_asset"),
			);
			const field = TOOL_INPUT_SCHEMAS.cleanup_asset.reportOnly;
			assert.ok(field !== undefined, "reportOnly field must exist");
			assert.equal(field.parse(true), true);
			assert.equal(field.parse(false), false);
			assert.equal(field.parse(undefined), undefined);
			assert.throws(() => field.parse("yes"));
		},
	},
	{
		name: "cleanup_asset reportOnly returns counts with no image block and no writes",
		async run() {
			await withInput(async (dir, input) => {
				const before = (await readdir(dir)).sort();
				const result = await handleCleanupAsset({
					inputPath: input,
					reportOnly: true,
				});
				const body = expectOk(result);
				assertCountShape(body.detected, "detected");
				assertCountShape(body.fixed, "fixed");
				assert.deepEqual(body.fixed, zeroCounts());
				assert.equal(body.modifiedPixels, 0);
				assert.equal(body.output, undefined);
				assert.equal(body.source, undefined);
				assert.equal(
					result.content.some((block) => block.type === "image"),
					false,
					"reportOnly must not return an image block",
				);
				assert.equal(
					Object.hasOwn(body, "mcpxText"),
					false,
					"reportOnly must not embed mcpx text",
				);
				assert.deepEqual((await readdir(dir)).sort(), before);
			});
		},
	},
	{
		name: "cleanup_asset without reportOnly still returns an image block",
		async run() {
			await withInput(async (_dir, input) => {
				const result = await handleCleanupAsset({ inputPath: input });
				const body = expectOk(result);
				assertCountShape(body.detected, "detected");
				assert.equal(
					result.content.some((block) => block.type === "image"),
					true,
					"legacy calls must keep returning an image block",
				);
			});
		},
	},
	{
		name: "cleanup_asset reportOnly false keeps legacy image behavior",
		async run() {
			await withInput(async (_dir, input) => {
				const result = await handleCleanupAsset({
					inputPath: input,
					reportOnly: false,
				});
				expectOk(result);
				assert.equal(
					result.content.some((block) => block.type === "image"),
					true,
					"reportOnly false must keep returning an image block",
				);
			});
		},
	},
	...writeSideConflicts.map((conflict) => ({
		name:
			"cleanup_asset reportOnly rejects " +
			conflict.name +
			" with ARGUMENT_CONFLICT",
		async run() {
			await withInput(async (dir, input) => {
				const before = (await readdir(dir)).sort();
				const args = {
					inputPath: input,
					reportOnly: true,
					...conflict.args,
				} as CleanupAssetInput;
				const result = await handleCleanupAsset(args);
				expectCode(result, "ARGUMENT_CONFLICT");
				assert.deepEqual((await readdir(dir)).sort(), before);
			});
		},
	})),
];
