import type { Stats } from "node:fs";
import { lstat, readdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { isInside } from "./paths.ts";

export interface StudioTreeEntry {
	readonly path: string;
	readonly size: number;
}

export interface StudioTree {
	readonly files: readonly StudioTreeEntry[];
	readonly truncated: boolean;
}

/** Upper bound on listed files so a huge directory cannot stall the server. */
export const STUDIO_TREE_LIMIT = 20000;

/** Directories never worth listing in an asset workbench. */
const SKIPPED_DIRECTORIES = new Set([".git", "node_modules", ".DS_Store"]);

function byteCompare(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * List every regular file below the real root with forward-slash relative
 * paths, sorted bytewise. Symbolic links to directories are never followed
 * (no loops, no escape); a symbolic link to a file is listed only when its
 * real target stays inside the root, matching the read boundary.
 */
export async function listStudioTree(
	rootReal: string,
	limit: number = STUDIO_TREE_LIMIT,
): Promise<StudioTree> {
	const files: StudioTreeEntry[] = [];
	let truncated = false;
	const walk = async (dir: string, prefix: string): Promise<void> => {
		let names: string[];
		try {
			names = (await readdir(dir)).sort(byteCompare);
		} catch {
			return;
		}
		for (const name of names) {
			if (truncated) return;
			if (SKIPPED_DIRECTORIES.has(name)) continue;
			const full = join(dir, name);
			const rel = prefix === "" ? name : `${prefix}/${name}`;
			let info: Stats;
			try {
				info = await lstat(full);
			} catch {
				continue;
			}
			if (info.isDirectory()) {
				await walk(full, rel);
				continue;
			}
			if (info.isSymbolicLink()) {
				try {
					const target = await realpath(full);
					if (!isInside(rootReal, target)) continue;
					const targetInfo = await lstat(target);
					if (!targetInfo.isFile()) continue;
					info = targetInfo;
				} catch {
					continue;
				}
			} else if (!info.isFile()) {
				continue;
			}
			if (files.length >= limit) {
				truncated = true;
				return;
			}
			files.push({ path: rel, size: Number(info.size) });
		}
	};
	await walk(rootReal, "");
	return { files, truncated };
}
