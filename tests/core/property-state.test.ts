import { describe, expect, test } from "bun:test";
import {
	PROPERTY_STATE_CASES,
	type PropertyCheck,
} from "./property-state-cases.ts";

const check: PropertyCheck = {
	equal: (actual, expected, message) =>
		expect(actual, message ?? "check failed").toBe(expected),
	deepEqual: (actual, expected, message) =>
		expect(actual, message ?? "check failed").toEqual(expected),
	ok: (value, message) => expect(value, message ?? "check failed").toBeTruthy(),
	fail: (message): never => {
		throw new Error(message);
	},
	throwsCode: (fn, code, message) => {
		try {
			fn();
		} catch (error) {
			expect(
				(error as { code?: unknown } | null)?.code,
				message ?? "wrong error code",
			).toBe(code);
			return;
		}
		throw new Error(
			message ?? `expected McAssetError(${code}) but nothing was thrown`,
		);
	},
};

describe("canvas state machine properties", () => {
	for (const propertyCase of PROPERTY_STATE_CASES) {
		test(propertyCase.name, () => {
			propertyCase.run(check);
		});
	}
});
