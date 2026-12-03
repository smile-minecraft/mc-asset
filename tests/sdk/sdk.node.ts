import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SDK_CASES, type SdkCheck } from "./sdk-cases.ts";

const check: SdkCheck = {
	equal: (actual, expected, message) =>
		assert.strictEqual(actual, expected, message ?? "check failed"),
	deepEqual: (actual, expected, message) =>
		assert.deepStrictEqual(actual, expected, message ?? "check failed"),
	ok: (value, message) => assert.ok(value, message ?? "check failed"),
	fail: (message): never => {
		throw new Error(message);
	},
};

describe("programmatic SDK", () => {
	for (const sdkCase of SDK_CASES) {
		it(sdkCase.name, async () => {
			await sdkCase.run(check);
		});
	}
});
