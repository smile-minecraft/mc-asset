import { describe, expect, test } from "bun:test";
import {
	STUDIO_PREVIEW_CASES,
	type StudioCheck,
} from "./studio-preview-cases.ts";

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

describe("studio previews: models, sequences, compare, markdown", () => {
	for (const clientCase of STUDIO_PREVIEW_CASES) {
		test(clientCase.name, async () => {
			await clientCase.run(check);
		}, 20000);
	}
});
