import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	IO_PROPERTY_CASES,
	type IoPropertyCheck,
} from "./property-io-cases.ts";

const check: IoPropertyCheck = {
	equal: (actual, expected, message) =>
		assert.strictEqual(actual, expected, message ?? "check failed"),
	deepEqual: (actual, expected, message) =>
		assert.deepStrictEqual(actual, expected, message ?? "check failed"),
	ok: (value, message) => assert.ok(value, message ?? "check failed"),
	fail: (message): never => {
		throw new Error(message);
	},
};

describe("io property invariants", () => {
	for (const propertyCase of IO_PROPERTY_CASES) {
		it(propertyCase.name, () => {
			propertyCase.run(check);
		});
	}
});
