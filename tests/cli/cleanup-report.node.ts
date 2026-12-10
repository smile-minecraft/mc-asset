import { test } from "node:test";
import { cleanupReportCliCases } from "./cleanup-report-cases.ts";

for (const cleanupCase of cleanupReportCliCases)
	test(cleanupCase.name, cleanupCase.run);
