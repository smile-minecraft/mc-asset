/// <reference lib="dom" />
/**
 * Browser entry of the studio workbench. `scripts/build.mjs` bundles this
 * file for the browser (it only reaches the engine through the browser-safe
 * SDK) and embeds the bundle into the CLI.
 */
import { startStudioApp } from "./app.ts";
import { errorMessage } from "./dom.ts";
import { createEditor } from "./editor.ts";

startStudioApp({
	extras: (info) => (info.writable ? createEditor() : undefined),
}).catch((error: unknown) => {
	const status = document.getElementById("status");
	if (status !== null) {
		status.textContent = `studio failed to start: ${errorMessage(error)}`;
		status.classList.add("error");
	}
});
