import { test } from "bun:test";
import { FIX_CASES } from "./fix-cases.ts";

for (const entry of FIX_CASES) test(entry.name, entry.run, 30_000);
