import { describe, it } from "node:test";
import { CONTEXT_PREVIEW_CASES } from "./context-preview-cases.ts";

describe("context preview engine", () => {
	for (const previewCase of CONTEXT_PREVIEW_CASES) {
		it(previewCase.name, () => {
			previewCase.run();
		});
	}
});
