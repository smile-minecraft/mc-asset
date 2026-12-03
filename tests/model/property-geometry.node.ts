import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	GEOMETRY_PROPERTY_CASES,
	type PropertyCheck,
} from "./property-geometry-cases.ts";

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

describe("model geometry properties", () => {
	for (const propertyCase of GEOMETRY_PROPERTY_CASES) {
		it(propertyCase.name, async () => {
			await propertyCase.run(check);
		});
	}
});
