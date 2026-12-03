import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type CaseCheck, HELP_CASES } from "./help-cases.ts";

const check: CaseCheck = {
	equal: (actual, expected, message) =>
		assert.strictEqual(actual, expected, message ?? "check failed"),
	deepEqual: (actual, expected, message) =>
		assert.deepStrictEqual(actual, expected, message ?? "check failed"),
	ok: (value, message) => assert.ok(value, message ?? "check failed"),
	fail: (message): never => {
		throw new Error(message);
	},
};

describe("cli help groups and examples", () => {
	for (const helpCase of HELP_CASES) {
		it(helpCase.name, () => {
			helpCase.run(check);
		});
	}
});
