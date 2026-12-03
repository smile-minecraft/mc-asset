import { Buffer } from "node:buffer";
import type { Stats } from "node:fs";
import { readFileSync, statSync, watch as watchPath } from "node:fs";
import { lstat, mkdir, readdir, readFile, unlink } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { atomicWriteFile } from "../cli/filesystem.ts";
import { canonicalRealpath, isInside } from "../cli/safe-output.ts";
import {
	createWatchScheduler,
	startWatching,
	type WatchProcess,
	type WatchScheduler,
	type WatchTimer,
} from "../cli/watch.ts";
import { McAssetError } from "../core/errors.ts";
import { executePackBuild, planPackBuild } from "./build.ts";
import { isJsonObject, isRelativeProjectPath } from "./document.ts";
import { parsePackProjectText } from "./load.ts";
import { compareCodeUnits } from "./skeleton.ts";
import { PACK_DEFAULT_OUTPUT_DIR, PACK_PROJECT_FILE_NAME } from "./types.ts";

/**
 * `pack dev`: a debounced rebuild loop over a pack project, with an optional
 * safe mirror into a Minecraft resource-pack directory. The build itself is
 * the same planner/executor `pack build` uses, so a dev rebuild inherits the
 * lockfile's incremental classification and never changes build bytes.
 *
 * The mirror is a manifest-based sync, not a directory replacement. A marker
 * file in the target records exactly which relative paths this tool manages;
 * a later sync only writes those paths and only removes paths that were in the
 * old manifest and are gone from the build output. Foreign files are never
 * touched, and an unmarked non-empty target is refused instead of guessed at.
 */

/** Marker written into the target root; it is never a managed pack asset. */
export const PACK_DEV_MARKER_FILE = ".mc-asset-dev.json";
const MARKER_TOOL = "mc-asset";
const MARKER_FORMAT_VERSION = 1;
const TEMP_PREFIX = ".tmp-";
const LOCK_FILE_NAME = "mc-asset.lock.json";

interface MarkerDocument {
	readonly formatVersion: number;
	readonly tool: string;
	readonly files: readonly string[];
}

/** One completed dev build. `sourceDir` is the absolute pack output directory. */
export interface PackDevBuildResult {
	readonly recipeId: string;
	readonly planned: number;
	readonly completed: readonly string[];
	readonly sourceDir: string;
}

/** What one mirror wrote, removed, and now manages. */
export interface PackDevSyncReport {
	readonly written: number;
	readonly removed: number;
	readonly managed: number;
}

/** A watcher that reports the changed path when the platform supplies one. */
export type DevWatchFactory = (
	path: string,
	listener: (changed: string | undefined) => void,
	options?: { recursive?: boolean } | undefined,
) => { close(): void };

export interface PackDevOptions {
	/** Project document path; a directory holding one is accepted too. */
	readonly projectPath: string;
	readonly recipe?: string | undefined;
	readonly syncTo?: string | undefined;
	readonly report: (message: string) => void;
	readonly timer?: WatchTimer | undefined;
	readonly debounceMs?: number | undefined;
	readonly now?: (() => number) | undefined;
	readonly watch?: DevWatchFactory | undefined;
	readonly processRef?: WatchProcess | undefined;
	readonly signals?: readonly string[] | undefined;
	/** Seams: tests drive rebuilds without a real project or filesystem watcher. */
	readonly build?: (() => Promise<PackDevBuildResult>) | undefined;
	readonly sync?:
		| ((sourceDir: string, targetDir: string) => Promise<PackDevSyncReport>)
		| undefined;
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

async function lstatOrUndefined(path: string): Promise<Stats | undefined> {
	try {
		return await lstat(path);
	} catch {
		return undefined;
	}
}

function filesystemError(
	message: string,
	details: Record<string, unknown>,
): McAssetError {
	return new McAssetError("FILESYSTEM_ERROR", message, details);
}

function toPosix(path: string): string {
	return path.split(sep).join("/");
}

/**
 * Resolve a caller-supplied project path the same way `planPackBuild` does:
 * an explicit document, or the directory holding one.
 */
export function resolvePackDevDocument(projectPath: string): string {
	const absolute = resolve(projectPath);
	try {
		if (statSync(absolute).isDirectory()) {
			return join(absolute, PACK_PROJECT_FILE_NAME);
		}
	} catch {
		// A missing path is left to the build, which reports the real failure.
	}
	return absolute;
}

function serializeMarker(files: readonly string[]): string {
	const document: MarkerDocument = {
		formatVersion: MARKER_FORMAT_VERSION,
		tool: MARKER_TOOL,
		files: [...files].sort(compareCodeUnits),
	};
	return `${JSON.stringify(document, null, 2)}\n`;
}

/** Read a marker strictly: a damaged or foreign marker is never guessed at. */
function parseMarker(text: string, path: string): readonly string[] {
	let parsed: unknown;
	try {
		parsed = JSON.parse(text) as unknown;
	} catch {
		throw filesystemError(`Dev marker is not valid JSON: ${path}.`, {
			reason: "invalid-marker",
			path,
		});
	}
	if (!isJsonObject(parsed)) {
		throw filesystemError(`Dev marker is not a JSON object: ${path}.`, {
			reason: "invalid-marker",
			path,
		});
	}
	if (
		Object.keys(parsed).some(
			(key) => key !== "formatVersion" && key !== "tool" && key !== "files",
		)
	) {
		throw filesystemError(`Dev marker has unknown fields: ${path}.`, {
			reason: "invalid-marker",
			path,
		});
	}
	if (
		parsed.formatVersion !== MARKER_FORMAT_VERSION ||
		parsed.tool !== MARKER_TOOL
	) {
		throw filesystemError(`Dev marker has an unsupported format: ${path}.`, {
			reason: "invalid-marker",
			path,
		});
	}
	if (!Array.isArray(parsed.files)) {
		throw filesystemError(`Dev marker has no file list: ${path}.`, {
			reason: "invalid-marker",
			path,
		});
	}
	const files: string[] = [];
	for (const entry of parsed.files) {
		if (
			typeof entry !== "string" ||
			!isRelativeProjectPath(entry) ||
			entry === PACK_DEV_MARKER_FILE
		) {
			throw filesystemError(`Dev marker names an unsafe path: ${path}.`, {
				reason: "invalid-marker",
				path,
			});
		}
		if (!files.includes(entry)) files.push(entry);
	}
	return files.sort(compareCodeUnits);
}

/** Every regular file below a directory, in byte order, with its bytes. */
async function collectSourceFiles(
	sourceDir: string,
): Promise<Map<string, Uint8Array>> {
	const files = new Map<string, Uint8Array>();
	const walk = async (directory: string, prefix: string): Promise<void> => {
		const entries = await readdir(directory, { withFileTypes: true });
		entries.sort((a, b) => compareCodeUnits(a.name, b.name));
		for (const entry of entries) {
			const name = entry.name;
			const relativePath = prefix === "" ? name : `${prefix}/${name}`;
			if (entry.isSymbolicLink()) {
				throw filesystemError(
					`Build output contains a symbolic link: ${relativePath}.`,
					{ reason: "source-is-symlink", path: relativePath },
				);
			}
			if (entry.isDirectory()) {
				await walk(join(directory, name), relativePath);
			} else if (entry.isFile() && !name.startsWith(TEMP_PREFIX)) {
				files.set(relativePath, await readFile(join(directory, name)));
			}
		}
	};
	await walk(sourceDir, "");
	return files;
}

/** Reject overlapping roots on both the literal and the resolved path. */
function assertDisjoint(source: string, target: string): void {
	for (const [a, b] of [
		[source, target],
		[target, source],
	]) {
		if (isInside(a, b) || isInside(b, a)) {
			throw new McAssetError(
				"ARGUMENT_CONFLICT",
				"pack dev source and sync target must not overlap.",
				{ reason: "overlap", source, target },
			);
		}
	}
}

/**
 * Mirror one built pack directory into a resource-pack target. Every planned
 * path is checked for traversal, symlink parents, and containment before the
 * first byte is written; the marker is written last as the commit record.
 */
export async function syncPackToTarget(options: {
	readonly sourceDir: string;
	readonly targetDir: string;
}): Promise<PackDevSyncReport> {
	const sourceAbs = resolve(options.sourceDir);
	const targetAbs = resolve(options.targetDir);
	const [sourceReal, targetPreReal] = await Promise.all([
		canonicalRealpath(sourceAbs),
		canonicalRealpath(targetAbs),
	]);
	assertDisjoint(sourceAbs, targetAbs);
	assertDisjoint(sourceReal, targetPreReal);

	let targetStat = await lstatOrUndefined(targetAbs);
	if (targetStat?.isSymbolicLink() === true) {
		throw filesystemError(`Sync target is a symbolic link: ${targetAbs}.`, {
			reason: "target-is-symlink",
			path: targetAbs,
		});
	}
	if (targetStat === undefined) {
		await mkdir(targetAbs, { recursive: true });
		targetStat = await lstatOrUndefined(targetAbs);
	}
	if (targetStat?.isDirectory() !== true) {
		throw filesystemError(`Sync target is not a directory: ${targetAbs}.`, {
			reason: "target-not-directory",
			path: targetAbs,
		});
	}
	const targetReal = await canonicalRealpath(targetAbs);
	assertDisjoint(sourceReal, targetReal);

	const markerPath = join(targetAbs, PACK_DEV_MARKER_FILE);
	const markerStat = await lstatOrUndefined(markerPath);
	if (markerStat?.isSymbolicLink() === true) {
		throw filesystemError(`Dev marker is a symbolic link: ${markerPath}.`, {
			reason: "marker-is-symlink",
			path: markerPath,
		});
	}
	let previous: readonly string[] = [];
	if (markerStat !== undefined) {
		previous = parseMarker(await readFile(markerPath, "utf8"), markerPath);
	} else {
		const unmanaged = (await readdir(targetAbs)).filter(
			(name) => !name.startsWith(TEMP_PREFIX),
		);
		if (unmanaged.length > 0) {
			throw new McAssetError(
				"ARGUMENT_CONFLICT",
				`Sync target has ${String(unmanaged.length)} unmanaged entr${unmanaged.length === 1 ? "y" : "ies"} and no dev marker: ${targetAbs}.`,
				{
					reason: "unmanaged-target",
					path: targetAbs,
					entries: unmanaged.sort(compareCodeUnits),
				},
			);
		}
	}

	const payloads = await collectSourceFiles(sourceAbs);
	const next = [...payloads.keys()].sort(compareCodeUnits);
	if (next.includes(PACK_DEV_MARKER_FILE)) {
		throw filesystemError("Build output cannot contain the dev marker.", {
			reason: "marker-collision",
			path: PACK_DEV_MARKER_FILE,
		});
	}

	/** Validating every path before any write keeps a bad manifest atomic. */
	const validatePath = async (relativePath: string): Promise<string> => {
		if (!isRelativeProjectPath(relativePath)) {
			throw filesystemError(
				`Managed path is not a safe relative path: ${relativePath}.`,
				{ reason: "unsafe-managed-path", path: relativePath },
			);
		}
		const segments = relativePath.split("/");
		let parent = targetAbs;
		for (const segment of segments.slice(0, -1)) {
			parent = join(parent, segment);
			if ((await lstatOrUndefined(parent))?.isSymbolicLink() === true) {
				throw filesystemError(`Managed parent is a symbolic link: ${parent}.`, {
					reason: "managed-parent-is-symlink",
					path: parent,
				});
			}
		}
		const full = join(targetAbs, ...segments);
		const real = await canonicalRealpath(full);
		if (!isInside(targetReal, real)) {
			throw filesystemError(
				`Managed path escapes the sync target: ${relativePath}.`,
				{ reason: "path-escapes-target", path: relativePath },
			);
		}
		if ((await lstatOrUndefined(full))?.isSymbolicLink() === true) {
			throw filesystemError(
				`Managed path is a symbolic link: ${relativePath}.`,
				{
					reason: "managed-is-symlink",
					path: relativePath,
				},
			);
		}
		return full;
	};

	const targets = new Map<string, string>();
	for (const relativePath of [...next, ...previous, PACK_DEV_MARKER_FILE]) {
		targets.set(relativePath, await validatePath(relativePath));
	}

	let written = 0;
	for (const relativePath of next) {
		const full = targets.get(relativePath) as string;
		const bytes = payloads.get(relativePath) as Uint8Array;
		const existing = await lstatOrUndefined(full);
		if (
			existing?.isFile() === true &&
			Buffer.from(await readFile(full)).equals(Buffer.from(bytes))
		) {
			continue;
		}
		await atomicWriteFile(full, bytes, { force: true, mkdir: true });
		written += 1;
	}

	let removed = 0;
	const managed = new Set(next);
	for (const relativePath of [...previous].sort(compareCodeUnits)) {
		if (managed.has(relativePath)) continue;
		const full = targets.get(relativePath) as string;
		const existing = await lstatOrUndefined(full);
		if (existing === undefined) continue;
		if (existing.isDirectory() || existing.isSymbolicLink()) {
			throw filesystemError(
				`Managed file was replaced by an unsafe entry: ${relativePath}.`,
				{ reason: "managed-replaced", path: relativePath },
			);
		}
		await unlink(full);
		removed += 1;
	}

	const markerText = serializeMarker(next);
	if (
		markerStat?.isFile() !== true ||
		(await readFile(markerPath, "utf8")) !== markerText
	) {
		await atomicWriteFile(markerPath, markerText, {
			force: true,
			mkdir: true,
		});
	}
	return { written, removed, managed: next.length };
}

const defaultDevWatch: DevWatchFactory = (path, listener, watchOptions) => {
	const watcher = watchPath(path, watchOptions ?? {}, (_event, filename) => {
		listener(
			filename === null || filename === undefined
				? undefined
				: String(filename),
		);
	});
	return { close: () => watcher.close() };
};

function startWatchScheduler(
	options: PackDevOptions,
	run: () => Promise<number>,
): WatchScheduler {
	return createWatchScheduler({
		run,
		// runOnce reports every failure itself; the scheduler must stay silent
		// so a failed rebuild cannot produce a misleading second summary.
		onError: () => {},
		...(options.debounceMs === undefined
			? {}
			: { debounceMs: options.debounceMs }),
		...(options.timer === undefined ? {} : { timer: options.timer }),
	});
}

/**
 * Watch a project, rebuild on source changes, and optionally mirror the
 * result. A failed build or sync is reported and the loop stays alive, so a
 * corrected source rebuilds and re-syncs without restarting the command.
 */
export async function runPackDev(options: PackDevOptions): Promise<number> {
	const report = options.report;
	const now = options.now ?? Date.now;
	const projectDoc = resolvePackDevDocument(options.projectPath);
	const projectDir = dirname(projectDoc);
	const targetDir =
		options.syncTo === undefined ? undefined : resolve(options.syncTo);
	let outputRelative = toPosix(
		relative(projectDir, join(projectDir, PACK_DEFAULT_OUTPUT_DIR)),
	);
	// The watcher filter is built before the first build runs. Read the
	// configured output directory now so a custom one is ignored from the
	// first generated file on; a broken document is left to the build to
	// report while the default filter stays in place.
	try {
		const project = parsePackProjectText(
			readFileSync(projectDoc, "utf8"),
			projectDoc,
		);
		outputRelative = toPosix(
			relative(projectDir, join(projectDir, project.outputDir)),
		);
	} catch {
		// Reported by the first build; watching must still start.
	}

	const build =
		options.build ??
		(async (): Promise<PackDevBuildResult> => {
			const plan = await planPackBuild(projectDoc, { recipe: options.recipe });
			const executed = await executePackBuild(plan);
			const project = plan.project;
			if (project === undefined) {
				throw new McAssetError(
					"INTERNAL_ERROR",
					"pack dev could not read the project settings.",
				);
			}
			return {
				recipeId: plan.recipeId,
				planned: plan.outputs.length,
				completed: executed.completed,
				sourceDir: join(plan.projectDir ?? projectDir, project.outputDir),
			};
		});
	const sync =
		options.sync ??
		((sourceDir: string, target: string): Promise<PackDevSyncReport> =>
			syncPackToTarget({ sourceDir, targetDir: target }));

	const runOnce = async (): Promise<number> => {
		const started = now();
		let result: PackDevBuildResult;
		try {
			result = await build();
		} catch (error) {
			report(
				`pack dev: build failed (${errorText(error)}); previous output kept; continuing to watch.`,
			);
			return 1;
		}
		const sourceRelative = toPosix(relative(projectDir, result.sourceDir));
		if (
			sourceRelative !== "" &&
			!sourceRelative.startsWith("..") &&
			!isAbsolute(sourceRelative)
		) {
			outputRelative = sourceRelative;
		}
		report(
			`pack dev: rebuilt in ${String(now() - started)}ms recipe=${result.recipeId} planned=${String(result.planned)} completed=${String(result.completed.length)}`,
		);
		if (targetDir !== undefined) {
			try {
				const synced = await sync(result.sourceDir, targetDir);
				report(
					`pack dev: synced ${String(synced.written)} file(s), removed ${String(synced.removed)} stale file(s) to ${targetDir} (${String(synced.managed)} managed)`,
				);
			} catch (error) {
				report(
					`pack dev: sync failed (${errorText(error)}); previous output kept; continuing to watch.`,
				);
				return 1;
			}
		}
		return 0;
	};

	const scheduler = startWatchScheduler(options, runOnce);
	const targetRelative =
		targetDir === undefined
			? undefined
			: toPosix(relative(projectDir, targetDir));
	const managedTarget =
		targetRelative !== undefined &&
		targetRelative !== "" &&
		!targetRelative.startsWith("..") &&
		!isAbsolute(targetRelative)
			? targetRelative
			: undefined;
	const isSourceChange = (changed: string | undefined): boolean => {
		if (changed === undefined || changed === "") return true;
		const candidates = [resolve(changed), resolve(projectDir, changed)];
		const paths = candidates
			.map((candidate) => toPosix(relative(projectDir, candidate)))
			.filter(
				(path) => path !== "" && !path.startsWith("..") && !isAbsolute(path),
			);
		if (paths.length === 0) return false;
		return paths.some((path) => {
			if (path.split("/").some((segment) => segment.startsWith(TEMP_PREFIX))) {
				return false;
			}
			if (path === LOCK_FILE_NAME || path === PACK_DEV_MARKER_FILE) {
				return false;
			}
			if (path === outputRelative || path.startsWith(`${outputRelative}/`)) {
				return false;
			}
			if (
				managedTarget !== undefined &&
				(path === managedTarget || path.startsWith(`${managedTarget}/`))
			) {
				return false;
			}
			return true;
		});
	};
	const factory = options.watch ?? defaultDevWatch;
	const session = startWatching({
		paths: [projectDir],
		scheduler,
		watch: (path, listener, watchOptions) =>
			factory(
				path,
				(changed) => {
					if (isSourceChange(changed)) listener();
				},
				watchOptions,
			),
		onError: report,
		...(options.processRef === undefined
			? {}
			: { processRef: options.processRef }),
		...(options.signals === undefined ? {} : { signals: options.signals }),
	});
	if (!session.watching) {
		session.close();
		return runOnce();
	}
	await scheduler.start();
	await session.closed;
	await scheduler.idle();
	return 0;
}
