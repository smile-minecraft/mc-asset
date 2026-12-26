/**
 * `codegen <packDir>`: read a resource pack's asset symbols and write one
 * target source file of compile-time constants.
 *
 * The layer below is shared with the MCP tool `codegen_asset`: extraction is
 * a deterministic reading of `assets/<namespace>/`, generation is pure, and
 * only the last step writes a file. An existing target file refuses the whole
 * run with OUTPUT_EXISTS unless `--force` is given, so a refusal never leaves
 * a partial source file behind.
 */

import { stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { PackSymbolCounts, SymbolDiagnostic } from "../codegen/index.ts";
import {
	CODEGEN_TARGETS,
	type CodegenCounts,
	type CodegenTarget,
	type CodegenWriteEntry,
	extractPackAssetSymbols,
	generateCodegenFiles,
	writeCodegenOutput,
} from "../codegen/index.ts";
import { McAssetError } from "../core/errors.ts";
import { emitCommandFailure } from "./artifacts.ts";
import {
	emitEnvelope,
	emitLog,
	type OutputStreams,
	routeStreams,
} from "./channels.ts";
import { successEnvelope } from "./envelope.ts";

/** The delivery manifest a packaged pack leaves beside its zip. */
const PACK_MANIFEST_FILE_NAME = "manifest.json";

export interface CodegenCliOptions {
	target?: string | undefined;
	out?: string | undefined;
	package?: string | undefined;
	module?: string | undefined;
	className?: string | undefined;
	force?: boolean | undefined;
	mkdir?: boolean | undefined;
}

/** One typed code generation request shared by the CLI and the MCP tool. */
export interface CodegenRequest {
	readonly packDir: string;
	readonly outDir: string;
	readonly target: CodegenTarget;
	readonly packageName?: string | undefined;
	readonly moduleName?: string | undefined;
	readonly className?: string | undefined;
	readonly force: boolean;
	readonly mkdir: boolean;
}

/** What one code generation run read, generated, and wrote. */
export interface CodegenCommandReport {
	readonly command: "codegen";
	readonly packDir: string;
	readonly outDir: string;
	readonly target: CodegenTarget;
	/** Resolved package name, or null for a target that has none. */
	readonly packageName: string | null;
	/** Resolved module name, or null for a target that has none. */
	readonly moduleName: string | null;
	/** Resolved top-level type name, or null for a target that has none. */
	readonly className: string | null;
	readonly files: readonly CodegenWriteEntry[];
	readonly fileCount: number;
	readonly totalBytes: number;
	readonly constants: CodegenCounts;
	/** Counts of what the extractor read, including its declaration totals. */
	readonly symbols: PackSymbolCounts;
	/** Findings about the pack read, in byte order; the run still writes. */
	readonly diagnostics: readonly SymbolDiagnostic[];
	/** `manifest.json` of the pack or its sibling directory, when present. */
	readonly manifestPath: string | null;
}

/** The target a caller asked for; unknown names name the supported set. */
export function parseCodegenTarget(value: string | undefined): CodegenTarget {
	if (value === undefined || value === "") {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			`codegen needs --target <${CODEGEN_TARGETS.join("|")}>.`,
			{ flag: "--target", supported: [...CODEGEN_TARGETS] },
		);
	}
	const found = CODEGEN_TARGETS.find((target) => target === value);
	if (found === undefined) {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			`Unknown code generation target "${value}". Use ${CODEGEN_TARGETS.join(", ")}.`,
			{ target: value, supported: [...CODEGEN_TARGETS] },
		);
	}
	return found;
}

async function isFile(path: string): Promise<boolean> {
	try {
		const entry = await stat(path);
		return entry.isFile();
	} catch {
		return false;
	}
}

/**
 * The manifest a packaged pack left behind: `manifest.json` inside the pack
 * root first, then the one beside it, which is where `pack package` writes
 * it when the zip lands next to the pack directory.
 */
async function resolveManifestPath(packDir: string): Promise<string | null> {
	const insideRoot = resolve(packDir, PACK_MANIFEST_FILE_NAME);
	if (await isFile(insideRoot)) {
		return insideRoot;
	}
	const besideRoot = resolve(
		dirname(resolve(packDir)),
		PACK_MANIFEST_FILE_NAME,
	);
	if (await isFile(besideRoot)) {
		return besideRoot;
	}
	return null;
}

/** The pack root has to be a readable directory before anything is read. */
async function assertPackRoot(packDir: string): Promise<void> {
	try {
		const root = await stat(packDir);
		if (!root.isDirectory()) {
			throw new McAssetError(
				"FILESYSTEM_ERROR",
				`Pack root is not a directory: ${packDir}.`,
				{ path: packDir },
			);
		}
	} catch (error) {
		if (error instanceof McAssetError) {
			throw error;
		}
		throw new McAssetError(
			"FILESYSTEM_ERROR",
			`Cannot read pack root: ${packDir}.`,
			{ path: packDir },
		);
	}
}

/**
 * Extract one pack's symbols, render the target source file, and write it
 * under `outDir`. All three stages are the shared core: the CLI and the MCP
 * tool call this function, so both runtimes write identical bytes.
 */
export async function generateCodegenOutput(
	request: CodegenRequest,
): Promise<CodegenCommandReport> {
	await assertPackRoot(request.packDir);
	const index = await extractPackAssetSymbols(request.packDir);
	const plan = generateCodegenFiles(index, {
		target: request.target,
		packageName: request.packageName,
		moduleName: request.moduleName,
		className: request.className,
	});
	const written = await writeCodegenOutput(request.outDir, plan.files, {
		force: request.force,
		mkdir: request.mkdir,
	});
	return {
		command: "codegen",
		packDir: request.packDir,
		outDir: written.outDir,
		target: plan.target,
		packageName: plan.packageName,
		moduleName: plan.moduleName,
		className: plan.className,
		files: written.files,
		fileCount: written.fileCount,
		totalBytes: written.totalBytes,
		constants: plan.summary.constants,
		symbols: index.counts,
		diagnostics: index.diagnostics,
		manifestPath: await resolveManifestPath(request.packDir),
	};
}

/** The one-line human summary: target, names, counts, and the output root. */
function summaryLine(report: CodegenCommandReport): string {
	const parts = [
		"ok codegen",
		`target=${report.target}`,
		`files=${report.fileCount}`,
		`bytes=${report.totalBytes}`,
		`constants=${report.constants.constants}`,
		`outDir=${report.outDir}`,
	];
	if (report.packageName !== null) {
		parts.push(`package=${report.packageName}`);
	}
	if (report.moduleName !== null) {
		parts.push(`module=${report.moduleName}`);
	}
	if (report.className !== null) {
		parts.push(`class=${report.className}`);
	}
	return parts.join(" ");
}

/**
 * CLI entry for `codegen <packDir>`. `--target` and `--out` are required;
 * the package, module, and class names are optional and fall back to the
 * generator defaults.
 */
export async function runCodegen(
	packDir: string | undefined,
	options: CodegenCliOptions,
	globalJson: boolean,
	streams: OutputStreams,
): Promise<number> {
	const route = routeStreams({ json: globalJson, stdoutArtifact: false });
	try {
		if (packDir === undefined || packDir === "") {
			throw new McAssetError(
				"INVALID_ARGUMENT",
				"codegen needs a resource pack directory.",
				{ flag: "<packDir>" },
			);
		}
		const target = parseCodegenTarget(options.target);
		if (options.out === undefined || options.out === "") {
			throw new McAssetError("INVALID_ARGUMENT", "codegen needs --out <dir>.", {
				flag: "--out",
			});
		}
		const report = await generateCodegenOutput({
			packDir,
			outDir: options.out,
			target,
			packageName: options.package,
			moduleName: options.module,
			className: options.className,
			force: options.force === true,
			mkdir: options.mkdir === true,
		});
		if (globalJson) {
			emitEnvelope(successEnvelope(report), streams, route);
		} else {
			emitLog(summaryLine(report), streams, route);
			for (const file of report.files) {
				emitLog(
					`file=${file.relativePath} bytes=${file.bytes}`,
					streams,
					route,
				);
			}
			if (report.manifestPath !== null) {
				emitLog(`manifest=${report.manifestPath}`, streams, route);
			}
			for (const diagnostic of report.diagnostics) {
				const where =
					diagnostic.filePath === "" ? "" : ` ${diagnostic.filePath}:`;
				emitLog(
					`${diagnostic.severity} [${diagnostic.code}]${where} ${diagnostic.message}`,
					streams,
					route,
				);
			}
		}
		return 0;
	} catch (error) {
		return emitCommandFailure(streams, route, globalJson, error);
	}
}
