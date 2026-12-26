/**
 * Code generation entry point: turn a symbol index into target source files,
 * then write those files to an output directory.
 *
 * `generateCodegenFiles` is pure: the same index and options always produce
 * the same bytes, with no timestamp, no machine path, and no filesystem read.
 * `writeCodegenOutput` is the only part that touches a disk, and it refuses
 * the whole set before writing a single byte when any target file already
 * exists and `force` is not set.
 */

import { lstat, stat } from "node:fs/promises";
import { join } from "node:path";
import { atomicWriteFile } from "../cli/filesystem.ts";
import { McAssetError } from "../core/errors.ts";
import { escapeIdentifier, scrubIdentifier } from "./emit-identifier.ts";
import { renderJavaSource } from "./emit-java.ts";
import { renderKotlinSource } from "./emit-kotlin.ts";
import { buildEmitSections, SECTION_TYPE_NAMES } from "./emit-model.ts";
import { renderRustSource } from "./emit-rust.ts";
import { lineCount, utf8ByteLength } from "./emit-text.ts";
import {
	CODEGEN_TARGETS,
	type CodegenCounts,
	type CodegenFile,
	type CodegenOptions,
	type CodegenPlan,
	type CodegenTarget,
	type CodegenWriteEntry,
	type CodegenWriteOptions,
	type CodegenWriteReport,
} from "./emit-types.ts";
import { identifierSegment } from "./identifier.ts";
import { compareCodeUnits } from "./order.ts";
import type { PackAssetSymbolIndex } from "./types.ts";

/** Package a Java or Kotlin file declares when the caller names none. */
const DEFAULT_PACKAGE_NAME = "mcasset.generated";

/** Rust module, and file stem, when the caller names none. */
const DEFAULT_MODULE_NAME = "mc_assets";

/** Top-level Java or Kotlin type when the caller names none. */
const DEFAULT_CLASS_NAME = "PackAssets";

/**
 * The nested type names Java and Kotlin declare inside the outer type. An
 * outer name equal to one of them would declare a nested type of the same
 * name inside its own body, so `resolveClassName` moves the outer one aside.
 */
const SECTION_TYPE_NAME_SET: ReadonlySet<string> = new Set(
	Object.values(SECTION_TYPE_NAMES),
);

/**
 * Type names the generated source refers to by their short name, per target.
 * An outer type that takes one of them shadows the type inside its own body:
 * Java writes `java.lang.String` in full, so only the `java` package root can
 * shadow it, while Kotlin names `kotlin.String` and the `Int` and `Double`
 * literals by their short name. `resolveClassName` moves those aside too.
 */
const SHADOWED_TYPE_NAME_SETS: Readonly<
	Partial<Record<CodegenTarget, ReadonlySet<string>>>
> = {
	java: new Set(["java"]),
	kotlin: new Set(["kotlin", "Int", "Double"]),
};

/** Resolve a Java or Kotlin package into its scrubbed segments. */
function packageSegments(
	value: string | undefined,
	target: CodegenTarget,
): string[] {
	const segments: string[] = [];
	for (const raw of (value ?? "").split(".")) {
		const scrubbed = scrubIdentifier(raw);
		if (scrubbed.length === 0) {
			continue;
		}
		segments.push(escapeIdentifier(target, scrubbed));
	}
	if (segments.length === 0) {
		return DEFAULT_PACKAGE_NAME.split(".");
	}
	return segments;
}

/** Resolve the top-level Java or Kotlin type name. */
function resolveClassName(
	value: string | undefined,
	target: CodegenTarget,
): string {
	const source = value ?? "";
	if (scrubIdentifier(source).length === 0) {
		return DEFAULT_CLASS_NAME;
	}
	const escaped = escapeIdentifier(target, source);
	const shadows = SHADOWED_TYPE_NAME_SETS[target]?.has(escaped) ?? false;
	if (SECTION_TYPE_NAME_SET.has(escaped) || shadows) {
		// A nested type already owns this name, or the outer type would shadow a
		// type the generated source names: a trailing underscore keeps the outer
		// declaration legal and the generated source compilable.
		return `${escaped}_`;
	}
	return escaped;
}

/**
 * Resolve the Rust module name: camel humps split, the result is lower snake
 * case, and a reserved word gains a trailing underscore.
 */
function resolveModuleName(
	value: string | undefined,
	target: CodegenTarget,
): string {
	const snake = identifierSegment(value ?? "").toLowerCase();
	if (snake.length === 0) {
		return DEFAULT_MODULE_NAME;
	}
	return escapeIdentifier(target, snake);
}

function makeFile(relativePath: string, content: string): CodegenFile {
	return {
		relativePath,
		content,
		bytes: utf8ByteLength(content),
		lines: lineCount(content),
	};
}

function buildPlan(
	target: CodegenTarget,
	names: {
		readonly packageName: string | null;
		readonly moduleName: string | null;
		readonly className: string | null;
	},
	files: readonly CodegenFile[],
	constants: CodegenCounts,
): CodegenPlan {
	const sorted = [...files].sort((left, right) =>
		compareCodeUnits(left.relativePath, right.relativePath),
	);
	const bytes = sorted.reduce((sum, file) => sum + file.bytes, 0);
	return {
		target,
		packageName: names.packageName,
		moduleName: names.moduleName,
		className: names.className,
		files: sorted,
		summary: { target, files: sorted.length, bytes, constants },
	};
}

/**
 * Generate the constant file of one target from a symbol index.
 *
 * The result is deterministic: the same index and options always produce the
 * same relative path, the same text, and the same byte count.
 */
export function generateCodegenFiles(
	index: PackAssetSymbolIndex,
	options: CodegenOptions,
): CodegenPlan {
	const target = options.target;
	if (!CODEGEN_TARGETS.includes(target)) {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			`Unknown code generation target: ${String(target)}.`,
		);
	}
	const build = buildEmitSections(index, target);
	if (target === "rust") {
		const moduleName = resolveModuleName(options.moduleName, target);
		const content = renderRustSource({ sections: build.sections });
		return buildPlan(
			target,
			{ packageName: null, moduleName, className: null },
			[makeFile(`${moduleName}.rs`, content)],
			build.counts,
		);
	}
	const segments = packageSegments(options.packageName, target);
	const packageName = segments.join(".");
	const className = resolveClassName(options.className, target);
	const content =
		target === "java"
			? renderJavaSource({ packageName, className, sections: build.sections })
			: renderKotlinSource({
					packageName,
					className,
					sections: build.sections,
				});
	const extension = target === "java" ? "java" : "kt";
	return buildPlan(
		target,
		{ packageName, moduleName: null, className },
		[makeFile(`${segments.join("/")}/${className}.${extension}`, content)],
		build.counts,
	);
}

/** Split a generated relative path into segments, refusing any escape. */
function relativeSegments(relativePath: string): string[] {
	const segments = relativePath.split("/");
	const invalid =
		relativePath.length === 0 ||
		relativePath.startsWith("/") ||
		segments.some(
			(segment) =>
				segment.length === 0 ||
				segment === "." ||
				segment === ".." ||
				// A backslash is a separator on Windows, so a segment that holds
				// one could climb out of the output directory there.
				segment.includes("\\"),
		);
	if (invalid) {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			`Refusing to write outside the output directory: ${relativePath}.`,
			{ path: relativePath },
		);
	}
	return segments;
}

async function pathExists(path: string): Promise<boolean> {
	try {
		await stat(path);
		return true;
	} catch {
		return false;
	}
}

/**
 * Whether a path is a symbolic link, whether or not its target exists.
 * `lstat` reads the link itself, so a dangling link counts as a link here.
 */
async function isSymlink(path: string): Promise<boolean> {
	try {
		const stats = await lstat(path);
		return stats.isSymbolicLink();
	} catch {
		return false;
	}
}

/**
 * Refuse a path a symbolic link would redirect. The output tree is checked
 * from the directory the caller named downwards; every entry the write would
 * create or replace must be a real one.
 */
async function refuseSymlink(path: string, label: string): Promise<void> {
	if (await isSymlink(path)) {
		throw new McAssetError(
			"FILESYSTEM_ERROR",
			`Refusing to write through a symbolic link: ${label}.`,
			{ path: label },
		);
	}
}

/**
 * Write a generated file set under one output directory, one atomic write per
 * file.
 *
 * The whole set is checked first: if any target file, the output directory,
 * or a directory below it is a symbolic link, the run is refused with
 * `FILESYSTEM_ERROR`; if any target file exists and `force` is not set,
 * nothing is written at all. Parent directories are created only when `mkdir`
 * is set, and every file lands through the shared atomic writer so a failed
 * run leaves no temporary residue.
 */
export async function writeCodegenOutput(
	outDir: string,
	files: readonly CodegenFile[],
	options: CodegenWriteOptions = {},
): Promise<CodegenWriteReport> {
	if (outDir.length === 0) {
		throw new McAssetError("INVALID_ARGUMENT", "Output directory is empty.");
	}
	const force = options.force === true;
	const mkdir = options.mkdir === true;
	const targets = files.map((file) => {
		const segments = relativeSegments(file.relativePath);
		return { file, segments, path: join(outDir, ...segments) };
	});
	// Neither the output directory, nor any directory a target needs below it,
	// nor a target file itself may be a symbolic link: the write would land
	// wherever the link points instead of inside the tree the caller named.
	const directories: string[] = [outDir];
	for (const target of targets) {
		let directory = outDir;
		for (const segment of target.segments.slice(0, -1)) {
			directory = join(directory, segment);
			directories.push(directory);
		}
	}
	for (const directory of new Set(directories)) {
		await refuseSymlink(directory, directory);
	}
	for (const target of targets) {
		await refuseSymlink(target.path, target.file.relativePath);
	}
	if (!force) {
		for (const target of targets) {
			if (await pathExists(target.path)) {
				throw new McAssetError(
					"OUTPUT_EXISTS",
					`Output exists: ${target.file.relativePath}. Pass --force to overwrite.`,
					{ path: target.file.relativePath },
				);
			}
		}
	}
	const written: CodegenWriteEntry[] = [];
	let totalBytes = 0;
	for (const target of targets) {
		await atomicWriteFile(target.path, target.file.content, {
			force,
			mkdir,
		});
		written.push({
			relativePath: target.file.relativePath,
			bytes: target.file.bytes,
		});
		totalBytes += target.file.bytes;
	}
	return {
		outDir,
		files: written,
		fileCount: written.length,
		totalBytes,
	};
}
