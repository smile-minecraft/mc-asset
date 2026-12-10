import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { PHASE2_CASES } from "./animate-build-cases.ts";

describe("animate build / sheet preview (Phase 2)", () => {
	for (const c of PHASE2_CASES) {
		test(c.name, async () => {
			await c.run();
		});
	}
});
void assert;
