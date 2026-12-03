import { describe, expect, test } from "bun:test";
import { McAssetError } from "../../src/core/errors.ts";
import { APNG_CASES, type CaseCheck } from "./apng-cases.ts";

const check: CaseCheck = {
	equal: (actual, expected, _message) => expect(actual).toBe(expected),
	deepEqual: (actual, expected, _message) => expect(actual).toEqual(expected),
	ok: (value, _message) => expect(value).toBeTruthy(),
	fail: (message): never => {
		throw new Error(message);
	},
	throwsCode: (fn, code, _message) => {
		try {
			fn();
		} catch (error) {
			expect(error).toBeInstanceOf(McAssetError);
			expect((error as McAssetError).code as string).toBe(code);
			return;
		}
		throw new Error(`expected McAssetError(${code}) but nothing was thrown`);
	},
};

describe("apng codec", () => {
	for (const apngCase of APNG_CASES) {
		test(apngCase.name, () => {
			apngCase.run(check);
		});
	}
});
