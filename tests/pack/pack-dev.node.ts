import assert from "node:assert/strict";
import { test } from "node:test";
import { McAssetError } from "../../src/core/errors.ts";
import type { CaseCheck } from "../cli/cli-cases.ts";
import { PACK_DEV_CASES } from "./pack-dev-cases.ts";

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

for (const packDevCase of PACK_DEV_CASES) {
	test(packDevCase.name, () => packDevCase.run(check));
}
