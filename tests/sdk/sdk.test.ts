import { describe, expect, test } from "bun:test";
import { SDK_CASES, type SdkCheck } from "./sdk-cases.ts";

const check: SdkCheck = {
	equal: (actual, expected, message) =>
		expect(actual, message ?? "check failed").toBe(expected),
	deepEqual: (actual, expected, message) =>
		expect(actual, message ?? "check failed").toEqual(expected),
	ok: (value, message) => expect(value, message ?? "check failed").toBeTruthy(),
	fail: (message): never => {
		throw new Error(message);
	},
};

describe("programmatic SDK", () => {
	for (const sdkCase of SDK_CASES) {
		test(sdkCase.name, async () => {
			await sdkCase.run(check);
		});
	}
});
