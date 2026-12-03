import { describe, test } from "bun:test";
import { CONTEXT_PREVIEW_CASES } from "./context-preview-cases.ts";

describe("context preview engine", () => {
	for (const previewCase of CONTEXT_PREVIEW_CASES) {
		test(previewCase.name, () => {
			previewCase.run();
		});
	}
});
