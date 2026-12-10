import { test } from "node:test";
import { cleanupReportMcpCases } from "./cleanup-report-cases.ts";

for (const cleanupCase of cleanupReportMcpCases)
	test(cleanupCase.name, cleanupCase.run);
