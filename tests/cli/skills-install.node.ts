import assert from "node:assert/strict";
import { it } from "node:test";
import { McAssetError } from "../../src/core/errors.ts";
import type { CaseCheck } from "./cli-cases.ts";
import { SKILLS_INSTALL_CASES } from "./skills-install-cases.ts";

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

for (const cliCase of SKILLS_INSTALL_CASES) {
	it(cliCase.name, async () => {
		await cliCase.run(check);
	});
}
