import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { McAssetError } from "../../src/core/errors.ts";
import { ERROR_HINTS, errorHint } from "../../src/mcp/error-hints.ts";
import { errorResult } from "../../src/mcp/handlers.ts";
import { handleEntityAsset } from "../../src/mcp/handlers-entity.ts";
import {
	handleModelAsset,
	handleOptimizeAsset,
} from "../../src/mcp/handlers-model-optimize.ts";
import { PNG_VECTORS } from "../io/png-cases.ts";

type ErrorJson = Record<string, unknown>;

function errorJson(error: unknown): ErrorJson {
	const result = errorResult(error);
	assert.equal(result.isError, true);
	const block = result.content[0];
	assert.equal(block?.type, "text");
	return JSON.parse(block?.text ?? "{}") as ErrorJson;
}

function resultJson(result: {
	content: Array<{ type: string; text?: string }>;
}): ErrorJson {
	const block = result.content[0];
	assert.equal(block?.type, "text");
	return JSON.parse(block?.text ?? "{}") as ErrorJson;
}

/**
 * The hint is additive: code, message, and details keep their exact bytes
 * and order, and hint is appended only where the next step is unambiguous.
 * No hint ever echoes a path or a CLI-only flag.
 */
export const errorHintCases = [
	{
		name: "OUTPUT_EXISTS appends a path-free hint and keeps its message",
		async run() {
			const json = errorJson(
				new McAssetError(
					"OUTPUT_EXISTS",
					"Output exists: /private/secret/out.png. Pass --force to overwrite.",
				),
			);
			assert.deepEqual(Object.keys(json), ["code", "message", "hint"]);
			assert.equal(json.code, "OUTPUT_EXISTS");
			assert.equal(json.message, "Output exists: /private/secret/out.png.");
			assert.equal(
				json.hint,
				"Use a different outputPath or remove the existing file.",
			);
			assert.equal(String(json.hint).includes("/private/secret"), false);
			assert.equal(String(json.hint).includes("--force"), false);
		},
	},
	{
		name: "EMPTY_SELECTION appends a hint and keeps the full refusal message",
		async run() {
			const message =
				"Selection matched no pixels, so the write was refused with no changes. Widen the read scope (rect, region, alpha, color, connected, or expression operands); source decides the read scope while selection only clips the write.";
			const json = errorJson(
				new McAssetError("EMPTY_SELECTION", message, {
					path: "operations[0].selection",
				}),
			);
			assert.deepEqual(Object.keys(json), [
				"code",
				"message",
				"details",
				"hint",
			]);
			assert.equal(json.code, "EMPTY_SELECTION");
			assert.equal(json.message, message);
			assert.deepEqual(json.details, { path: "operations[0].selection" });
			assert.equal(json.hint, "Widen the selection expression or omit it.");
		},
	},
	{
		name: "PACK_BUILD_CONFLICT appends a hint and preserves conflicting details",
		async run() {
			const details = {
				conflicts: [{ path: "assets/block/x.png", reason: "foreign" }],
				recipeId: "demo",
			};
			const json = errorJson(
				new McAssetError(
					"PACK_BUILD_CONFLICT",
					"pack build found 1 conflicting output.",
					details,
				),
			);
			assert.deepEqual(Object.keys(json), [
				"code",
				"message",
				"details",
				"hint",
			]);
			assert.equal(json.code, "PACK_BUILD_CONFLICT");
			assert.equal(json.message, "pack build found 1 conflicting output.");
			assert.deepEqual(json.details, details);
			assert.equal(
				json.hint,
				"Run pack check and resolve the conflicting paths.",
			);
		},
	},
	{
		name: "RESOURCE_LIMIT_EXCEEDED for an image edge appends a crop/scale hint",
		async run() {
			const messages = [
				"View output 2048x2048 exceeds the 1024px edge limit; pass a smaller crop to stay within it.",
				"Diff image longest edge must not exceed 1024 pixels.",
			];
			for (const message of messages) {
				const json = errorJson(
					new McAssetError("RESOURCE_LIMIT_EXCEEDED", message, {
						limit: 1024,
					}),
				);
				assert.deepEqual(Object.keys(json), [
					"code",
					"message",
					"details",
					"hint",
				]);
				assert.equal(json.message, message);
				assert.equal(json.hint, "Use crop/scale, or a smaller preview size.");
			}
		},
	},
	{
		name: "RESOURCE_LIMIT_EXCEEDED for a non-image budget has no hint",
		async run() {
			const messages = [
				"Polygon needs at most 4096 points; split the shape instead.",
				"Planned outputs (5000) exceed budget of 4096.",
				"Input exceeds 268435456 bytes: /private/secret/in.png.",
			];
			for (const message of messages) {
				const json = errorJson(
					new McAssetError("RESOURCE_LIMIT_EXCEEDED", message),
				);
				assert.deepEqual(Object.keys(json), ["code", "message"]);
				assert.equal(json.code, "RESOURCE_LIMIT_EXCEEDED");
				assert.equal(json.message, message);
				assert.equal("hint" in json, false);
			}
		},
	},
	{
		name: "FILESYSTEM_ERROR for a missing parent or output directory appends a hint",
		async run() {
			const cases = [
				{
					original:
						"Parent directory is missing: /private/secret/no-dir. Pass --mkdir to create it.",
					message: "Parent directory is missing: /private/secret/no-dir.",
					details: undefined,
				},
				{
					original: "Output directory is missing: /private/secret/out-dir.",
					message: "Output directory is missing: /private/secret/out-dir.",
					details: { path: "/private/secret/out-dir" },
				},
			];
			for (const entry of cases) {
				const json = errorJson(
					new McAssetError("FILESYSTEM_ERROR", entry.original, entry.details),
				);
				assert.equal(json.code, "FILESYSTEM_ERROR");
				assert.equal(json.message, entry.message);
				assert.equal(json.hint, "Create the parent directory first.");
				assert.equal(String(json.hint).includes("/private/secret"), false);
				assert.equal(String(json.hint).includes("--mkdir"), false);
				assert.deepEqual(Object.keys(json), [
					"code",
					"message",
					...(entry.details === undefined ? [] : ["details"]),
					"hint",
				]);
			}
		},
	},
	{
		name: "FILESYSTEM_ERROR for other I/O failures has no hint",
		async run() {
			const messages = [
				"Cannot read input: /private/secret/in.png.",
				"Cannot write output: /private/secret/out.png.",
				"Output directory is not a directory: /private/secret/file.",
			];
			for (const message of messages) {
				const json = errorJson(new McAssetError("FILESYSTEM_ERROR", message));
				assert.deepEqual(Object.keys(json), ["code", "message"]);
				assert.equal(json.message, message);
				assert.equal("hint" in json, false);
			}
		},
	},
	{
		name: "all other error shapes stay byte-identical and hint-free",
		async run() {
			const errors: unknown[] = [
				new McAssetError(
					"INVALID_ARGUMENT",
					"One of gridPath and gridText is required.",
				),
				new McAssetError(
					"ARGUMENT_CONFLICT",
					"selection cannot be combined with geometry operations.",
				),
				new McAssetError("INTERNAL_ERROR", "unexpected failure", {
					step: "encode",
				}),
				new Error("unexpected failure"),
				"unexpected failure",
			];
			for (const error of errors) {
				const json = errorJson(error);
				assert.equal("hint" in json, false);
			}
			const conflict = errorJson(
				new McAssetError(
					"ARGUMENT_CONFLICT",
					"colors and palette cannot be combined.",
					{},
				),
			);
			assert.deepEqual(Object.keys(conflict), ["code", "message", "details"]);
			const internal = errorJson(new Error("unexpected failure"));
			assert.deepEqual(Object.keys(internal), ["code", "message"]);
			assert.equal(internal.code, "INTERNAL_ERROR");
			assert.equal(internal.message, "unexpected failure");
		},
	},
	{
		name: "the shared hint table and conditional rules are canonical",
		async run() {
			assert.deepEqual(ERROR_HINTS, {
				OUTPUT_EXISTS:
					"Use a different outputPath or remove the existing file.",
				EMPTY_SELECTION: "Widen the selection expression or omit it.",
				PACK_BUILD_CONFLICT:
					"Run pack check and resolve the conflicting paths.",
			});
			for (const [code, hint] of Object.entries(ERROR_HINTS)) {
				assert.equal(errorHint(code, "any message"), hint);
			}
			const missingDir = "Create the parent directory first.";
			assert.equal(
				errorHint("FILESYSTEM_ERROR", "Parent directory is missing: /secret."),
				missingDir,
			);
			assert.equal(
				errorHint("FILESYSTEM_ERROR", "Output directory is missing: /secret."),
				missingDir,
			);
			assert.equal(
				errorHint("FILESYSTEM_ERROR", "Cannot read input: /secret."),
				undefined,
			);
			assert.equal(
				errorHint(
					"FILESYSTEM_ERROR",
					"Output directory is not a directory: /secret/file.",
				),
				undefined,
			);
			const edge = "Use crop/scale, or a smaller preview size.";
			assert.equal(
				errorHint("RESOURCE_LIMIT_EXCEEDED", "View edge limit 2048 exceeded."),
				edge,
			);
			assert.equal(
				errorHint(
					"RESOURCE_LIMIT_EXCEEDED",
					"Diff image longest edge must not exceed 1024 pixels.",
				),
				edge,
			);
			assert.equal(
				errorHint(
					"RESOURCE_LIMIT_EXCEEDED",
					"Polygon needs at most 4096 points; split the shape instead.",
				),
				undefined,
			);
			assert.equal(errorHint("INVALID_ARGUMENT", "bad input"), undefined);
		},
	},
	{
		name: "optimize_asset OUTPUT_EXISTS carries the shared hint with unchanged shape",
		async run() {
			const root = await mkdtemp(join(tmpdir(), "mcp-hint-opt-"));
			try {
				const input = join(root, "a.png");
				await writeFile(
					input,
					Buffer.from(PNG_VECTORS.V_PATTERN_2X2, "base64"),
				);
				const existing = join(root, "taken.png");
				await writeFile(existing, "taken", "utf8");
				const result = await handleOptimizeAsset({
					inputPaths: [input],
					outputPath: existing,
				});
				assert.equal(result.isError, true);
				const json = resultJson(result);
				assert.deepEqual(Object.keys(json), [
					"code",
					"message",
					"details",
					"hint",
				]);
				assert.equal(json.code, "OUTPUT_EXISTS");
				assert.equal(json.message, `Output exists: ${existing}.`);
				assert.deepEqual(json.details, { path: existing });
				assert.equal(json.hint, ERROR_HINTS.OUTPUT_EXISTS);
				assert.equal(String(json.hint).includes(existing), false);
				assert.equal(String(json.hint).includes("--force"), false);
			} finally {
				await rm(root, { recursive: true, force: true });
			}
		},
	},
	{
		name: "model_asset OUTPUT_EXISTS carries the shared hint with unchanged shape",
		async run() {
			const root = await mkdtemp(join(tmpdir(), "mcp-hint-model-"));
			try {
				const existing = join(root, "taken.json");
				await writeFile(existing, "taken", "utf8");
				const result = await handleModelAsset({
					mode: "create",
					spec: { textures: { all: "test:block/a" } },
					outputPath: existing,
				});
				assert.equal(result.isError, true);
				const json = resultJson(result);
				assert.deepEqual(Object.keys(json), [
					"code",
					"message",
					"details",
					"hint",
				]);
				assert.equal(json.code, "OUTPUT_EXISTS");
				assert.equal(json.message, `Output exists: ${existing}.`);
				assert.deepEqual(json.details, { path: existing });
				assert.equal(json.hint, ERROR_HINTS.OUTPUT_EXISTS);
				assert.equal(String(json.hint).includes(existing), false);
			} finally {
				await rm(root, { recursive: true, force: true });
			}
		},
	},
	{
		name: "entity_asset OUTPUT_EXISTS carries the shared hint with unchanged shape",
		async run() {
			const root = await mkdtemp(join(tmpdir(), "mcp-hint-entity-"));
			try {
				const existing = join(root, "taken.png");
				await writeFile(existing, "taken", "utf8");
				const result = await handleEntityAsset({
					mode: "template",
					outputPngPath: existing,
				});
				assert.equal(result.isError, true);
				const json = resultJson(result);
				assert.deepEqual(Object.keys(json), [
					"code",
					"message",
					"details",
					"hint",
				]);
				assert.equal(json.code, "OUTPUT_EXISTS");
				assert.equal(json.message, `Output exists: ${existing}.`);
				assert.deepEqual(json.details, { path: existing });
				assert.equal(json.hint, ERROR_HINTS.OUTPUT_EXISTS);
				assert.equal(String(json.hint).includes(existing), false);
			} finally {
				await rm(root, { recursive: true, force: true });
			}
		},
	},
	{
		name: "no-hint failures on the new surfaces keep their exact shapes",
		async run() {
			const expected = [
				{
					result: await handleModelAsset({ mode: "inspect" }),
					keys: ["code", "message", "details"],
				},
				{
					result: await handleOptimizeAsset({ inputPaths: [] }),
					keys: ["code", "message"],
				},
				{
					result: await handleEntityAsset({ mode: "validate" }),
					keys: ["code", "message", "details"],
				},
			];
			for (const entry of expected) {
				assert.equal(entry.result.isError, true);
				const json = resultJson(entry.result);
				assert.deepEqual(Object.keys(json), entry.keys);
				assert.equal(json.code, "INVALID_ARGUMENT");
				assert.equal("hint" in json, false);
			}
		},
	},
];
