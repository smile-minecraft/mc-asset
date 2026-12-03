import type { Dirent } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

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

/** Where the studio client comes from for each page load. */
export interface StudioClientSource {
	/** The bundle text to serve, or undefined when no bundle is available. */
	read(): Promise<string | undefined>;
}

export interface SourceClientOptions {
	/** Candidate bundle files, tried in order. */
	readonly bundlePaths: readonly string[];
	/** The client source directory the bundle is built from. */
	readonly sourceDir: string;
	/** Receives one-line warnings (the CLI routes them to stderr). */
	readonly warn: (line: string) => void;
}

const BUILD_HINT = "run `bun run build` and reload the page";

async function readFirst(
	paths: readonly string[],
): Promise<string | undefined> {
	for (const path of paths) {
		try {
			return await readFile(path, "utf-8");
		} catch {
			// try the next location
		}
	}
	return undefined;
}

async function modifiedAt(path: string): Promise<bigint | undefined> {
	try {
		const info = await stat(path, { bigint: true });
		return info.isFile() ? info.mtimeNs : undefined;
	} catch {
		return undefined;
	}
}

/** The newest file under `dir` (recursively), or undefined when there is none. */
async function newestFile(
	dir: string,
): Promise<{ path: string; mtimeNs: bigint } | undefined> {
	let entries: Dirent[];
	try {
		entries = await readdir(dir, { withFileTypes: true });
	} catch {
		return undefined;
	}
	let newest: { path: string; mtimeNs: bigint } | undefined;
	for (const entry of entries) {
		const path = join(dir, entry.name);
		const candidate = entry.isDirectory()
			? await newestFile(path)
			: entry.isFile()
				? await modifiedAt(path).then((mtimeNs) =>
						mtimeNs === undefined ? undefined : { path, mtimeNs },
					)
				: undefined;
		if (
			candidate !== undefined &&
			(newest === undefined || candidate.mtimeNs > newest.mtimeNs)
		) {
			newest = candidate;
		}
	}
	return newest;
}

/**
 * One-line warning about the bundle a source checkout would serve, or
 * undefined when it is at least as new as every client source file.
 */
async function checkBundle(
	options: SourceClientOptions,
): Promise<string | undefined> {
	let bundle: { path: string; mtimeNs: bigint } | undefined;
	for (const path of options.bundlePaths) {
		const mtimeNs = await modifiedAt(path);
		if (mtimeNs !== undefined) {
			bundle = { path, mtimeNs };
			break;
		}
	}
	if (bundle === undefined) {
		return `studio: warning: the studio client bundle is missing (looked for ${options.bundlePaths.join(", ")}); ${BUILD_HINT}.`;
	}
	const source = await newestFile(options.sourceDir);
	if (source !== undefined && source.mtimeNs > bundle.mtimeNs) {
		return `studio: warning: the studio client bundle ${bundle.path} is out of date (${relative(options.sourceDir, source.path)} is newer); ${BUILD_HINT}.`;
	}
	return undefined;
}

/**
 * Client source for a source checkout, where the bundle comes from the last
 * build. A missing or out-of-date bundle is reported once at start, and the
 * bundle is read again for every request so a rebuild only needs a reload.
 */
export async function openSourceClient(
	options: SourceClientOptions,
): Promise<StudioClientSource> {
	const warning = await checkBundle(options);
	if (warning !== undefined) options.warn(warning);
	return { read: () => readFirst(options.bundlePaths) };
}

/** Client source for this process: the embedded bundle, or the last build when running from source. */
export async function openStudioClient(
	warn: (line: string) => void,
): Promise<StudioClientSource> {
	if (!EMBEDDED_CLIENT.startsWith(UNREPLACED_PREFIX)) {
		return { read: async () => EMBEDDED_CLIENT };
	}
	return await openSourceClient({
		bundlePaths: FALLBACK_LOCATIONS.map((location) =>
			fileURLToPath(new URL(location, import.meta.url)),
		),
		sourceDir: fileURLToPath(new URL("./client/", import.meta.url)),
		warn,
	});
}
