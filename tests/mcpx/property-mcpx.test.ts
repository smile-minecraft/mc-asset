import { describe, expect, test } from "bun:test";
import {
	MCPX_PROPERTY_CASES,
	type McpxPropertyCheck,
} from "./property-mcpx-cases.ts";

const check: McpxPropertyCheck = {
	equal: (actual, expected, message) =>
		expect(actual, message ?? "check failed").toBe(expected),
	deepEqual: (actual, expected, message) =>
		expect(actual, message ?? "check failed").toEqual(expected),
	ok: (value, message) => expect(value, message ?? "check failed").toBeTruthy(),
	fail: (message): never => {
		throw new Error(message);
	},
};

describe("mcpx document state machine properties", () => {
	for (const propertyCase of MCPX_PROPERTY_CASES) {
		test(propertyCase.name, () => {
			propertyCase.run(check);
		});
	}
});
