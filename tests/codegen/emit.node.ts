import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { EMIT_CASES, type EmitCaseCheck } from "./emit-cases.ts";

const check: EmitCaseCheck = {
	equal: (actual, expected, message) =>
		assert.strictEqual(actual, expected, message ?? "check failed"),
	deepEqual: (actual, expected, message) =>
		assert.deepStrictEqual(actual, expected, message ?? "check failed"),
	ok: (value, message) => assert.ok(value, message ?? "check failed"),
	fail: (message): never => {
		throw new Error(message);
	},
};

describe("code generation targets", () => {
	for (const emitCase of EMIT_CASES) {
		it(emitCase.name, async () => {
			await emitCase.run(check);
		});
	}
});
