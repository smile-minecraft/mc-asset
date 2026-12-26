import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { atomicWriteFile } from "../cli/filesystem.ts";
import { McAssetError } from "../core/errors.ts";
import { writeZip, type ZipWriteEntry } from "../io/zip-write.ts";
import {
	buildPackManifest,
	computeSha1Hex,
	PACK_MANIFEST_FILE_NAME,
	serializePackManifest,
} from "./manifest.ts";

/**
 * Reproducible pack delivery: the output directory becomes a zip whose
 * root is pack.mcmeta. Project documents, recipe directories, lock files,
 * dot segments, and __MACOSX entries never ship; everything else sorts
 * by UTF-8 byte order with fixed timestamps. A manifest beside the zip
 * records the zip's path, its SHA-1, and its asset summary.
 */

export interface PackPackageInput {
	readonly projectPath: string;
	readonly outputPath: string;
	readonly force?: boolean | undefined;
	readonly mkdir?: boolean | undefined;
	/**
	 * Where the manifest goes: unset or `true` writes `manifest.json` beside
	 * the zip, a path writes it there, and `false` writes no manifest.
	 */
	readonly manifestPath?: string | boolean | undefined;
}

export interface PackPackageReport {
	readonly outputPath: string;
	readonly fileCount: number;
	readonly totalBytes: number;
	/** Lowercase hexadecimal SHA-1 of the zip bytes that were written. */
	readonly sha1: string;
	/** Absolute path of the manifest, when one was written. */
	readonly manifestPath?: string | undefined;
}

const EXCLUDED_BASENAMES = new Set([
	"mc-asset.pack.json",
	"mc-asset.lock.json",
	"recipes",
	"__MACOSX",
	// A manifest is a sidecar of the zip, never one of its entries.
	PACK_MANIFEST_FILE_NAME,
]);

function shouldExclude(name: string): boolean {
	if (name.startsWith(".") || EXCLUDED_BASENAMES.has(name)) {
		return true;
	}
	return false;
}

/** Collect all packageable files under the pack root directory. */
function collectPackFiles(packDir: string): ZipWriteEntry[] {
	const entries: ZipWriteEntry[] = [];

	function walk(currentDir: string): void {
		const names = readdirSync(currentDir).sort();
		for (const name of names) {
			if (shouldExclude(name)) {
				continue;
			}
			const fullPath = join(currentDir, name);
			const st = statSync(fullPath);
			if (st.isDirectory()) {
				walk(fullPath);
			} else if (st.isFile()) {
				const rel = relative(packDir, fullPath).replace(/\\/g, "/");
				const data = new Uint8Array(readFileSync(fullPath));
				entries.push({ name: rel, data });
			}
		}
	}

	walk(packDir);
	return entries;
}

/** Package a built pack directory into a reproducible zip. */
export async function packageResourcePack(
	input: PackPackageInput,
): Promise<PackPackageReport> {
	const resolvedProject = resolve(input.projectPath);
	if (!existsSync(resolvedProject)) {
		throw new McAssetError(
			"PACK_PROJECT_NOT_FOUND",
			`Project document not found: ${input.projectPath}.`,
			{ projectPath: input.projectPath, outputPath: input.outputPath },
		);
	}

	let outputDir = "pack";
	try {
		const text = readFileSync(resolvedProject, "utf8");
		const parsed = JSON.parse(text) as { outputDir?: string };
		if (typeof parsed.outputDir === "string" && parsed.outputDir !== "") {
			outputDir = parsed.outputDir;
		}
	} catch {
		// Fall back to default pack directory
	}

	const packDir = resolve(dirname(resolvedProject), outputDir);
	if (!existsSync(packDir) || !statSync(packDir).isDirectory()) {
		throw new McAssetError(
			"PACK_PROJECT_NOT_FOUND",
			`Pack directory not found: ${packDir}.`,
			{ projectPath: input.projectPath, outputPath: input.outputPath },
		);
	}

	const entries = collectPackFiles(packDir);
	if (entries.length === 0) {
		throw new McAssetError(
			"PACK_PROJECT_NOT_FOUND",
			`Pack directory contains no packageable assets: ${packDir}.`,
			{ projectPath: input.projectPath, outputPath: input.outputPath },
		);
	}

	const zipBytes = writeZip(entries);
	const zipAbsolutePath = resolve(input.outputPath);
	const manifestPath = resolveManifestPath(input, zipAbsolutePath);
	// The manifest is built before anything is written: every refusal it
	// raises (a manifestPath that cannot express the zip's path) happens
	// while nothing exists on disk, so a rejected run leaves no orphan zip.
	const manifest =
		manifestPath === undefined
			? undefined
			: {
					path: manifestPath,
					document: buildPackManifest({
						zipBytes,
						zipPath: zipAbsolutePath,
						manifestPath,
						files: entries.map((entry) => ({
							path: entry.name,
							data: entry.data,
						})),
					}),
				};
	if (manifestPath !== undefined) {
		const manifestDir = dirname(manifestPath);
		if (!existsSync(manifestDir) && input.mkdir !== true) {
			throw new McAssetError(
				"FILESYSTEM_ERROR",
				`Parent directory is missing: ${manifestDir}. Pass --mkdir to create it.`,
				{ path: manifestDir },
			);
		}
	}

	await atomicWriteFile(zipAbsolutePath, zipBytes, {
		force: input.force === true,
		mkdir: input.mkdir === true,
	});

	const sha1 = computeSha1Hex(zipBytes);
	if (manifest !== undefined) {
		await atomicWriteFile(
			manifest.path,
			serializePackManifest(manifest.document),
			{
				// The manifest is a sidecar of the zip this call just wrote: it
				// is replaced, never refused, so packaging into one directory
				// again keeps the manifest in step with the newest zip. The zip
				// itself still honours `force`.
				force: true,
				mkdir: input.mkdir === true,
			},
		);
	}

	return {
		outputPath: input.outputPath,
		fileCount: entries.length,
		totalBytes: zipBytes.length,
		sha1,
		manifestPath,
	};
}

/**
 * The manifest path of one package run: `manifest.json` beside the zip by
 * default, a caller path when one is given, and nothing at all for `false`.
 */
function resolveManifestPath(
	input: PackPackageInput,
	zipAbsolutePath: string,
): string | undefined {
	if (input.manifestPath === false) {
		return undefined;
	}
	if (typeof input.manifestPath === "string" && input.manifestPath !== "") {
		return resolve(input.manifestPath);
	}
	return join(dirname(zipAbsolutePath), PACK_MANIFEST_FILE_NAME);
}
