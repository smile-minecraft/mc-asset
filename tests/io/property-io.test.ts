import { describe, expect, test } from "bun:test";
import {
	IO_PROPERTY_CASES,
	type IoPropertyCheck,
} from "./property-io-cases.ts";

const check: IoPropertyCheck = {
	equal: (actual, expected, message) =>
		expect(actual, message ?? "check failed").toBe(expected),
	deepEqual: (actual, expected, message) =>
		expect(actual, message ?? "check failed").toEqual(expected),
	ok: (value, message) => expect(value, message ?? "check failed").toBeTruthy(),
	fail: (message): never => {
		throw new Error(message);
	},
};

describe("io property invariants", () => {
	for (const propertyCase of IO_PROPERTY_CASES) {
		test(propertyCase.name, () => {
			propertyCase.run(check);
		});
	}
});
