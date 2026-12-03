import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	MCPX_PROPERTY_CASES,
	type McpxPropertyCheck,
} from "./property-mcpx-cases.ts";

const check: McpxPropertyCheck = {
	equal: (actual, expected, message) =>
		assert.strictEqual(actual, expected, message ?? "check failed"),
	deepEqual: (actual, expected, message) =>
		assert.deepStrictEqual(actual, expected, message ?? "check failed"),
	ok: (value, message) => assert.ok(value, message ?? "check failed"),
	fail: (message): never => {
		throw new Error(message);
	},
};

describe("mcpx document state machine properties", () => {
	for (const propertyCase of MCPX_PROPERTY_CASES) {
		it(propertyCase.name, () => {
			propertyCase.run(check);
		});
	}
});
