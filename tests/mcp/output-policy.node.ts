import { test } from "node:test";
import { outputPolicyCases } from "./output-policy-cases.ts";

for (const entry of outputPolicyCases) test(entry.name, entry.run);
