import { readFile } from "node:fs/promises";

/**
 * The browser bundle of `src/studio/client/main.ts`.
 *
 * `scripts/build.mjs` bundles the client for the browser and then replaces
 * the placeholder string below inside `dist/mc-asset.js` with the bundle
 * text, so the published CLI (npm, Homebrew, release archive) carries the
 * workbench without any extra file or CDN. Running from source keeps the
 * placeholder and falls back to `dist/studio-client.js` from the last build.
 * The placeholder is read through an array index so a bundler cannot fold
 * the comparison below into a constant before the build replaces it.
 */
const EMBEDDED_CLIENT: string = String(
	["__MC_ASSET_STUDIO_CLIENT_BUNDLE__"][0],
);
const UNREPLACED_PREFIX = "__MC_ASSET_STUDIO_";

const FALLBACK_LOCATIONS = [
	"./studio-client.js",
	"../../dist/studio-client.js",
] as const;

/** Load the client bundle, or undefined when neither source is available. */
export async function loadStudioClient(): Promise<string | undefined> {
	if (!EMBEDDED_CLIENT.startsWith(UNREPLACED_PREFIX)) {
		return EMBEDDED_CLIENT;
	}
	for (const location of FALLBACK_LOCATIONS) {
		try {
			return await readFile(new URL(location, import.meta.url), "utf-8");
		} catch {
			// try the next location
		}
	}
	return undefined;
}
