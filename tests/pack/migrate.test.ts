import { test } from "bun:test";
import { MIGRATE_CASES } from "./migrate-cases.ts";

for (const entry of MIGRATE_CASES) test(entry.name, entry.run, 30_000);
