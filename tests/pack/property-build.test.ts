import { expect, test } from "bun:test";
import {
	PACK_PROPERTY_CASES,
	type PackPropertyCheck,
} from "./property-build-cases.ts";

const check: PackPropertyCheck = {
	equal: (actual, expected, message) =>
		expect(actual, message ?? "check failed").toBe(expected),
	deepEqual: (actual, expected, message) =>
		expect(actual, message ?? "check failed").toEqual(expected),
	ok: (value, message) => expect(value, message ?? "check failed").toBeTruthy(),
	fail: (message): never => {
		throw new Error(message);
	},
};

for (const propertyCase of PACK_PROPERTY_CASES)
	test(propertyCase.name, () => propertyCase.run(check), 60_000);
