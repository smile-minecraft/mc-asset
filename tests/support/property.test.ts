import { describe, expect, test } from "bun:test";
import { PROPERTY_CASES, type PropertyCheck } from "./property-cases.ts";

const check: PropertyCheck = {
	equal: (actual, expected, message) =>
		expect(actual, message ?? "check failed").toBe(expected),
	deepEqual: (actual, expected, message) =>
		expect(actual, message ?? "check failed").toEqual(expected),
	ok: (value, message) => expect(value, message ?? "check failed").toBeTruthy(),
	fail: (message): never => {
		throw new Error(message);
	},
};

describe("property helpers", () => {
	for (const propertyCase of PROPERTY_CASES) {
		test(propertyCase.name, () => {
			propertyCase.run(check);
		});
	}
});
