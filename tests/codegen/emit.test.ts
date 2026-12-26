import { describe, expect, test } from "bun:test";
import { EMIT_CASES, type EmitCaseCheck } from "./emit-cases.ts";

const check: EmitCaseCheck = {
	equal: (actual, expected, message) => expect(actual, message).toBe(expected),
	deepEqual: (actual, expected, message) =>
		expect(actual, message).toEqual(expected),
	ok: (value, message) => expect(value, message).toBeTruthy(),
	fail: (message): never => {
		throw new Error(message);
	},
};

describe("code generation targets", () => {
	for (const emitCase of EMIT_CASES) {
		test(emitCase.name, async () => {
			await emitCase.run(check);
		});
	}
});
