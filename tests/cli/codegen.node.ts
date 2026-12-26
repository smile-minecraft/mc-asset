import assert from "node:assert/strict";
import { it } from "node:test";
import { McAssetError } from "../../src/core/errors.ts";
import type { CaseCheck } from "./cli-cases.ts";
import { CODEGEN_CASES } from "./codegen-cases.ts";

const check: CaseCheck = {
	equal: (actual, expected, message) =>
		assert.strictEqual(actual, expected, message ?? "check failed"),
	deepEqual: (actual, expected, message) =>
		assert.deepStrictEqual(actual, expected, message ?? "check failed"),
	ok: (value, message) => assert.ok(value, message ?? "check failed"),
	fail: (message): never => {
		throw new Error(message);
	},
	throwsCode: (fn, code, message) => {
		assert.throws(
			fn,
			(error: unknown) => error instanceof McAssetError && error.code === code,
			message ?? `expected McAssetError(${code})`,
		);
	},
};

for (const codegenCase of CODEGEN_CASES) {
	it(codegenCase.name, async () => {
		await codegenCase.run(check);
	});
}
