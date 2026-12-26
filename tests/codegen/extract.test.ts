import { describe, expect, test } from "bun:test";
import { EXTRACT_CASES, type ExtractCaseCheck } from "./extract-cases.ts";

const check: ExtractCaseCheck = {
	equal: (actual, expected, message) => expect(actual, message).toBe(expected),
	deepEqual: (actual, expected, message) =>
		expect(actual, message).toEqual(expected),
	ok: (value, message) => expect(value, message).toBeTruthy(),
	fail: (message): never => {
		throw new Error(message);
	},
};

describe("resource pack asset symbols", () => {
	for (const extractionCase of EXTRACT_CASES) {
		test(extractionCase.name, async () => {
			await extractionCase.run(check);
		});
	}
});
