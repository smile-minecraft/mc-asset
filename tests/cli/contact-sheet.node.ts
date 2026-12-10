import { test } from "node:test";
import { CONTACT_SHEET_CLI_CASES } from "./contact-sheet-cases.ts";

for (const sheetCase of CONTACT_SHEET_CLI_CASES) {
	test(sheetCase.name, () => sheetCase.run());
}
