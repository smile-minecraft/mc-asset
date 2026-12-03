import { describe, expect, test } from "bun:test";
import { STUDIO_CASES, type StudioCheck } from "./studio-cases.ts";

const check: StudioCheck = {
	equal: (actual, expected, message) =>
		expect(actual, message ?? "check failed").toBe(expected),
	deepEqual: (actual, expected, message) =>
		expect(actual, message ?? "check failed").toEqual(expected),
	ok: (value, message) => expect(value, message ?? "check failed").toBeTruthy(),
	fail: (message): never => {
		throw new Error(message);
	},
};

describe("studio server", () => {
	for (const studioCase of STUDIO_CASES) {
		test(studioCase.name, async () => {
			await studioCase.run(check);
		}, 20000);
	}
});
