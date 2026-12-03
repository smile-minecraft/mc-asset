import { expect, test } from "bun:test";
import { McAssetError } from "../../src/core/errors.ts";
import type { CaseCheck } from "./cli-cases.ts";
import { COMPLETION_CASES } from "./completion-cases.ts";

const check: CaseCheck = {
	equal: (actual, expected, _message) => expect(actual).toBe(expected),
	deepEqual: (actual, expected, _message) => expect(actual).toEqual(expected),
	ok: (value, _message) => expect(value).toBeTruthy(),
	fail: (message): never => {
		throw new Error(message);
	},
	throwsCode: (fn, code, _message) => {
		let caught: unknown;
		try {
			fn();
		} catch (error) {
			caught = error;
		}
		expect(caught).toBeInstanceOf(McAssetError);
		expect(String((caught as McAssetError | undefined)?.code)).toBe(code);
	},
};

for (const cliCase of COMPLETION_CASES) {
	test(cliCase.name, async () => {
		await cliCase.run(check);
	});
}
