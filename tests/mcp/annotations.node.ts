import { test } from "node:test";
import { annotationCases } from "./annotations-cases.ts";

for (const entry of annotationCases) {
	test(entry.name, entry.run);
}
