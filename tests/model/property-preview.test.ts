import { describe, expect, test } from "bun:test";
import {
	PREVIEW_PROPERTY_CASES,
	type PropertyCheck,
} from "./property-preview-cases.ts";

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

describe("model preview properties", () => {
	for (const propertyCase of PREVIEW_PROPERTY_CASES) {
		test(propertyCase.name, async () => {
			await propertyCase.run(check);
		});
	}
});
