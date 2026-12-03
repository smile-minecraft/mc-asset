import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FIX_CASES } from "./fix-cases.ts";

describe("safe resource pack fixes", () => {
	for (const entry of FIX_CASES) {
		it(entry.name, async () => {
			await entry.run();
		});
	}
	assert.ok(FIX_CASES.length > 0);
});
