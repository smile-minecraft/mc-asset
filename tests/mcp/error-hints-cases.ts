import assert from "node:assert/strict";
import { McAssetError } from "../../src/core/errors.ts";
import { errorResult } from "../../src/mcp/handlers.ts";

type ErrorJson = Record<string, unknown>;

function errorJson(error: unknown): ErrorJson {
	const result = errorResult(error);
	assert.equal(result.isError, true);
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
];
