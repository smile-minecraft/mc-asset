import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MIGRATE_CASES } from "./migrate-cases.ts";

describe("resource pack migration", () => {
	for (const entry of MIGRATE_CASES) {
		it(entry.name, async () => {
			await entry.run();
		});
	}
	assert.ok(MIGRATE_CASES.length > 0);
});
