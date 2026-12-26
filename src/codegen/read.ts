/**
 * Directory intake for the asset symbol extractor: walk a pack root, read the
 * JSON files under `assets/<namespace>/` that the extractor understands, and
 * hand them to the pure pass.
 *
 * Entries are visited in UTF-16 code unit order, a symbolic link is skipped
 * with a diagnostic instead of followed, and a directory or file that cannot
 * be read is reported rather than dropped.
 */

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
	classifyAssetPath,
	extractAssetSymbols,
	sortDiagnostics,
} from "./extract.ts";
import { compareCodeUnits } from "./order.ts";
import type {
	PackAssetFile,
	PackAssetSymbolIndex,
	PackSymbolCounts,
	SymbolDiagnostic,
} from "./types.ts";

/** The clause of a pack every asset lives under. */
const ASSETS_DIRECTORY = "assets";

/** The slice of a `Dirent` the walk reads, kept structural for testability. */
interface DirectoryEntry {
	readonly name: string;
	isFile(): boolean;
	isDirectory(): boolean;
	isSymbolicLink(): boolean;
}

/** What one walk collected: the files it read and what it could not read. */
interface WalkState {
	readonly files: PackAssetFile[];
	readonly diagnostics: SymbolDiagnostic[];
}

/** One pack root the reader walked. */
export interface PackDirectoryRead {
	/** Pack root, as the caller passed it. */
	readonly root: string;
	/** Asset files the extractor reads, in byte order. */
	readonly files: readonly PackAssetFile[];
	/** Findings about the walk itself: skipped links, unreadable entries. */
	readonly diagnostics: readonly SymbolDiagnostic[];
}

function describeError(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function readFailure(
	filePath: string,
	message: string,
	severity: "error" | "warning",
): SymbolDiagnostic {
	return {
		code: "CODEGEN_READ_FAILED",
		severity,
		filePath,
		pointer: undefined,
		symbolKind: undefined,
		message,
	};
}

/**
 * Walk one directory. The relative path is POSIX separated and stays relative
 * to the pack root, so every file the extractor sees wears the same shape a
 * caller would pass to the pure pass.
 */
async function walkDirectory(
	absolutePath: string,
	relativePath: string,
	state: WalkState,
): Promise<void> {
	let entries: DirectoryEntry[];
	try {
		entries = await readdir(absolutePath, { withFileTypes: true });
	} catch (error) {
		state.diagnostics.push(
			readFailure(
				relativePath,
				`cannot read directory: ${describeError(error)}.`,
				"error",
			),
		);
		return;
	}
	const ordered = [...entries].sort((left, right) =>
		compareCodeUnits(left.name, right.name),
	);
	for (const entry of ordered) {
		const childRelative = `${relativePath}/${entry.name}`;
		if (entry.isSymbolicLink()) {
			state.diagnostics.push({
				code: "CODEGEN_SYMLINK_SKIPPED",
				severity: "warning",
				filePath: childRelative,
				pointer: undefined,
				symbolKind: undefined,
				message:
					"symbolic links are not followed; the link and everything behind it are skipped.",
			});
			continue;
		}
		const childAbsolute = join(absolutePath, entry.name);
		if (entry.isDirectory()) {
			await walkDirectory(childAbsolute, childRelative, state);
			continue;
		}
		if (!entry.isFile()) {
			continue;
		}
		if (classifyAssetPath(childRelative) === null) {
			continue;
		}
		let text: string;
		try {
			text = await readFile(childAbsolute, "utf-8");
		} catch (error) {
			state.diagnostics.push(
				readFailure(
					childRelative,
					`cannot read file: ${describeError(error)}.`,
					"error",
				),
			);
			continue;
		}
		state.files.push({ path: childRelative, text });
	}
}

/**
 * Read every asset file of a pack root. Files the extractor has no use for
 * (textures, sounds, and the rest of the pack) are never opened, and the
 * result never depends on `readdir` order.
 */
export async function readPackAssetFiles(
	packRoot: string,
): Promise<PackDirectoryRead> {
	const state: WalkState = { files: [], diagnostics: [] };
	await walkDirectory(
		join(packRoot, ASSETS_DIRECTORY),
		ASSETS_DIRECTORY,
		state,
	);
	const files = [...state.files].sort((left, right) =>
		compareCodeUnits(left.path, right.path),
	);
	return { root: packRoot, files, diagnostics: state.diagnostics };
}

/**
 * Extract the asset symbols of one pack directory: read the files, then run
 * the pure pass over them. Findings about the walk itself travel with the
 * extraction diagnostics, so one report covers the whole scan.
 */
export async function extractPackAssetSymbols(
	packRoot: string,
): Promise<PackAssetSymbolIndex> {
	const read = await readPackAssetFiles(packRoot);
	const index = extractAssetSymbols(read.files);
	if (read.diagnostics.length === 0) {
		return index;
	}
	const diagnostics = sortDiagnostics([
		...read.diagnostics,
		...index.diagnostics,
	]);
	const counts: PackSymbolCounts = {
		...index.counts,
		errors: diagnostics.filter((item) => item.severity === "error").length,
		warnings: diagnostics.filter((item) => item.severity === "warning").length,
	};
	return { ...index, diagnostics, counts };
}
