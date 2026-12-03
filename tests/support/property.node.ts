import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PROPERTY_CASES, type PropertyCheck } from "./property-cases.ts";

const check: PropertyCheck = {
	equal: (actual, expected, message) =>
		assert.strictEqual(actual, expected, message ?? "check failed"),
	deepEqual: (actual, expected, message) =>
		assert.deepStrictEqual(actual, expected, message ?? "check failed"),
	ok: (value, message) => assert.ok(value, message ?? "check failed"),
	fail: (message): never => {
		throw new Error(message);
	},
};

describe("property helpers", () => {
	for (const propertyCase of PROPERTY_CASES) {
		it(propertyCase.name, () => {
			propertyCase.run(check);
		});
	}
});
