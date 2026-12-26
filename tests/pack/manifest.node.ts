import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MANIFEST_CASES } from "./manifest-cases.ts";

describe("pack manifest", () => {
	for (const entry of MANIFEST_CASES) {
		it(entry.name, async () => {
			await entry.run();
		});
	}
	assert.ok(MANIFEST_CASES.length > 0);
});
