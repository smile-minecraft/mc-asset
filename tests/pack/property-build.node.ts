import assert from "node:assert/strict";
import { test } from "node:test";
import {
	PACK_PROPERTY_CASES,
	type PackPropertyCheck,
} from "./property-build-cases.ts";

const check: PackPropertyCheck = {
	equal: (actual, expected, message) =>
		assert.strictEqual(actual, expected, message ?? "check failed"),
	deepEqual: (actual, expected, message) =>
		assert.deepStrictEqual(actual, expected, message ?? "check failed"),
	ok: (value, message) => assert.ok(value, message ?? "check failed"),
	fail: (message): never => {
		throw new Error(message);
	},
};

for (const propertyCase of PACK_PROPERTY_CASES)
	test(propertyCase.name, { timeout: 60_000 }, () => propertyCase.run(check));
