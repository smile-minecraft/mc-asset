import { test } from "bun:test";
import { errorHintCases } from "./error-hints-cases.ts";

for (const entry of errorHintCases) test(entry.name, entry.run);
