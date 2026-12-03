import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	STUDIO_PREVIEW_CASES,
	type StudioCheck,
} from "./studio-preview-cases.ts";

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

describe("studio previews: models, sequences, compare, markdown", () => {
	for (const clientCase of STUDIO_PREVIEW_CASES) {
		it(clientCase.name, async () => {
			await clientCase.run(check);
		});
	}
});
