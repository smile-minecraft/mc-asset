import { test } from "node:test";
import { toolsetCases } from "./toolsets-cases.ts";

for (const entry of toolsetCases) {
	test(entry.name, entry.run);
}
