import { describe, expect, test } from "bun:test";
import {
	CLIENT_BUNDLE_CASES,
	type StudioCheck,
} from "./client-bundle-cases.ts";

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

describe("studio client bundle", () => {
	for (const studioCase of CLIENT_BUNDLE_CASES) {
		test(studioCase.name, async () => {
			await studioCase.run(check);
		}, 20000);
	}
});
