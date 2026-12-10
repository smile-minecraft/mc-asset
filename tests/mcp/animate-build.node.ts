import { test } from "node:test";
import { MCP_PHASE2_CASES } from "./animate-build-cases.ts";

for (const entry of MCP_PHASE2_CASES) test(entry.name, entry.run);
