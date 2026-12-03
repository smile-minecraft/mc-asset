import { test } from "node:test";
import { CONTEXT_PREVIEW_CLI_CASES } from "./context-preview-cases.ts";

for (const previewCase of CONTEXT_PREVIEW_CLI_CASES) {
	test(previewCase.name, () => previewCase.run());
}
