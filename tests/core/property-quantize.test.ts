import { describe, expect, test } from "bun:test";
import { McAssetError } from "../../src/core/errors.ts";
import type { CaseCheck } from "./model-cases.ts";
import { PROPERTY_QUANTIZE_CASES } from "./property-quantize-cases.ts";

const check: CaseCheck = {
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
			expect(error, message ?? "expected McAssetError").toBeInstanceOf(
				McAssetError,
			);
			expect(
				String((error as McAssetError).code),
				message ?? "wrong error code",
			).toBe(code);
			return;
		}
		throw new Error(
			message ?? `expected McAssetError(${code}) but nothing was thrown`,
		);
	},
};

describe("quantizer/palette property invariants", () => {
	for (const propertyCase of PROPERTY_QUANTIZE_CASES) {
		test(propertyCase.name, () => {
			propertyCase.run(check);
		});
	}
});
