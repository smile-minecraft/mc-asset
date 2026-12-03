import { describe, expect, test } from "bun:test";
import { type CaseCheck, HELP_CASES } from "./help-cases.ts";

const check: CaseCheck = {
	equal: (actual, expected, _message) => expect(actual).toBe(expected),
	deepEqual: (actual, expected, _message) => expect(actual).toEqual(expected),
	ok: (value, _message) => expect(value).toBeTruthy(),
	fail: (message): never => {
		throw new Error(message);
	},
};

describe("cli help groups and examples", () => {
	for (const helpCase of HELP_CASES) {
		test(helpCase.name, () => {
			helpCase.run(check);
		});
	}
});
