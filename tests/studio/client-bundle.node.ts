import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	CLIENT_BUNDLE_CASES,
	type StudioCheck,
} from "./client-bundle-cases.ts";

const check: StudioCheck = {
	equal: (actual, expected, message) =>
		assert.strictEqual(actual, expected, message ?? "check failed"),
	deepEqual: (actual, expected, message) =>
		assert.deepStrictEqual(actual, expected, message ?? "check failed"),
	ok: (value, message) => assert.ok(value, message ?? "check failed"),
	fail: (message): never => {
		throw new Error(message);
	},
};

describe("studio client bundle", () => {
	for (const studioCase of CLIENT_BUNDLE_CASES) {
		it(studioCase.name, async () => {
			await studioCase.run(check);
		});
	}
});
