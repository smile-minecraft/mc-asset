import { describe, expect, test } from "bun:test";
import { STUDIO_TOOLS_CASES, type StudioCheck } from "./studio-tools-cases.ts";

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

describe("studio pixel tools", () => {
	for (const studioCase of STUDIO_TOOLS_CASES) {
		test(studioCase.name, async () => {
			await studioCase.run(check);
		}, 20000);
	}
});
