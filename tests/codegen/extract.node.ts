import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { EXTRACT_CASES, type ExtractCaseCheck } from "./extract-cases.ts";

const check: ExtractCaseCheck = {
	equal: (actual, expected, message) =>
		assert.strictEqual(actual, expected, message ?? "check failed"),
	deepEqual: (actual, expected, message) =>
		assert.deepStrictEqual(actual, expected, message ?? "check failed"),
	ok: (value, message) => assert.ok(value, message ?? "check failed"),
	fail: (message): never => {
		throw new Error(message);
	},
};

describe("resource pack asset symbols", () => {
	for (const extractionCase of EXTRACT_CASES) {
		it(extractionCase.name, async () => {
			await extractionCase.run(check);
		});
	}
});
