import { test } from "bun:test";
import { MANIFEST_CASES } from "./manifest-cases.ts";

for (const entry of MANIFEST_CASES) test(entry.name, entry.run, 30_000);
