import type { Stats } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

/**
 * Error raised at the studio HTTP boundary. `status` is the HTTP status the
 * server answers with; `code` is a stable machine-readable reason.
 */
export class StudioHttpError extends Error {
	readonly status: number;
	readonly code: string;

	constructor(status: number, code: string, message: string) {
		super(message);
		this.status = status;
		this.code = code;
	}
}

/** True when `child` (absolute) is `root` itself or lies below it. */
export function isInside(root: string, child: string): boolean {
	const rel = relative(root, child);
	if (rel === "") return true;
	return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/**
 * Parse a client-supplied relative path. Only forward-slash relative paths
 * made of ordinary segments are accepted: no absolute paths, drive letters,
 * backslashes, NUL bytes, empty segments, `.` or `..`. The lexical check runs
 * before any filesystem access, so a hostile path never reaches `realpath`.
 */
export function parseRelativePath(raw: string | null | undefined): string {
	if (raw === null || raw === undefined || raw === "") {
		throw new StudioHttpError(400, "BAD_PATH", "A path parameter is required.");
	}
	if (raw.length > 1024) {
		throw new StudioHttpError(400, "BAD_PATH", "Path is too long.");
	}
	if (
		raw.includes("\0") ||
		raw.includes("\\") ||
		raw.startsWith("/") ||
		/^[A-Za-z]:/.test(raw)
	) {
		throw new StudioHttpError(
			403,
			"PATH_OUTSIDE_ROOT",
			"Only paths relative to the studio root are allowed.",
		);
	}
	for (const segment of raw.split("/")) {
		if (segment === "" || segment === "." || segment === "..") {
			throw new StudioHttpError(
				403,
				"PATH_OUTSIDE_ROOT",
				"Path segments must not be empty, '.' or '..'.",
			);
		}
	}
	return raw;
}

/**
 * Resolve a relative path to a real file inside the real studio root.
 * Symbolic links are followed and the *target* must stay inside the root;
 * anything else is refused. Directories and special files are refused too.
 */
export async function resolveInsideRoot(
	rootReal: string,
	rawPath: string | null | undefined,
): Promise<{ readonly rel: string; readonly absolute: string }> {
	const rel = parseRelativePath(rawPath);
	const candidate = resolve(rootReal, ...rel.split("/"));
	if (!isInside(rootReal, candidate)) {
		throw new StudioHttpError(
			403,
			"PATH_OUTSIDE_ROOT",
			"Path escapes the studio root.",
		);
	}
	let actual: string;
	try {
		actual = await realpath(candidate);
	} catch {
		throw new StudioHttpError(404, "NOT_FOUND", `No such file: ${rel}.`);
	}
	if (!isInside(rootReal, actual)) {
		throw new StudioHttpError(
			403,
			"PATH_OUTSIDE_ROOT",
			"Path resolves outside the studio root.",
		);
	}
	const info = await stat(actual);
	if (!info.isFile()) {
		throw new StudioHttpError(404, "NOT_FOUND", `Not a regular file: ${rel}.`);
	}
	return { rel, absolute: actual };
}

/** Resolve the CLI target into a real root directory plus an optional focus file. */
export async function resolveStudioTarget(
	target: string,
): Promise<{ readonly root: string; readonly focus?: string | undefined }> {
	let info: Stats;
	try {
		info = await stat(target);
	} catch {
		throw new StudioHttpError(404, "NOT_FOUND", `Cannot read ${target}.`);
	}
	const real = await realpath(target);
	if (info.isDirectory()) {
		return { root: real };
	}
	if (info.isFile()) {
		const root = resolve(real, "..");
		return { root, focus: relative(root, real).split(sep).join("/") };
	}
	throw new StudioHttpError(
		400,
		"BAD_PATH",
		`studio needs a directory or a file: ${target}.`,
	);
}
