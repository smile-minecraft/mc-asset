/**
 * Pure asset-list logic for the studio sidebar and home overview: file kinds,
 * per-kind counts, and the collapsible folder tree flattened into visible
 * rows. No DOM here, so both test runners cover it directly.
 */

export type AssetKind =
	| "png"
	| "grid"
	| "mcpx"
	| "model"
	| "mcmeta"
	| "json"
	| "text"
	| "other";

export interface AssetFile {
	readonly path: string;
	readonly size: number;
}

/** Classify a root-relative path by what the workbench does with it. */
export function assetKind(path: string): AssetKind {
	const lower = path.toLowerCase();
	if (lower.endsWith(".png")) return "png";
	if (lower.endsWith(".grid")) return "grid";
	if (lower.endsWith(".mcpx")) return "mcpx";
	if (lower.endsWith(".mcmeta")) return "mcmeta";
	if (lower.endsWith(".json"))
		return /(^|\/)models\//.test(lower) ? "model" : "json";
	if (/\.(txt|md|lang|properties)$/.test(lower)) return "text";
	return "other";
}

/**
 * True when JSON text reads as a Java block/item model: an object with an
 * `elements` array or a `parent` string. Used for `.json` files outside
 * `models/`, which the workbench then offers to preview as a model.
 */
export function isModelDocument(text: string): boolean {
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		return false;
	}
	if (typeof value !== "object" || value === null || Array.isArray(value))
		return false;
	const record = value as Record<string, unknown>;
	return Array.isArray(record.elements) || typeof record.parent === "string";
}

/** Kinds that get a decoded pixel thumbnail in the tree. */
export function hasThumbnail(kind: AssetKind): boolean {
	return kind === "png" || kind === "grid" || kind === "mcpx";
}

export const ASSET_KIND_LABELS: Readonly<Record<AssetKind, string>> = {
	png: "PNG textures",
	grid: ".grid sources",
	mcpx: ".mcpx sources",
	model: "Models",
	mcmeta: ".mcmeta files",
	json: "Other JSON",
	text: "Text",
	other: "Other files",
};

/** Display order of the kinds on the home overview. */
export const ASSET_KIND_ORDER: readonly AssetKind[] = [
	"png",
	"grid",
	"mcpx",
	"model",
	"mcmeta",
	"json",
	"text",
	"other",
];

export interface AssetStats {
	readonly total: number;
	readonly totalBytes: number;
	readonly folders: number;
	readonly byKind: Readonly<Record<AssetKind, number>>;
}

export function assetStats(files: readonly AssetFile[]): AssetStats {
	const byKind: Record<AssetKind, number> = {
		png: 0,
		grid: 0,
		mcpx: 0,
		model: 0,
		mcmeta: 0,
		json: 0,
		text: 0,
		other: 0,
	};
	const folders = new Set<string>();
	let totalBytes = 0;
	for (const file of files) {
		byKind[assetKind(file.path)] += 1;
		totalBytes += file.size;
		for (const folder of ancestorFolders(file.path)) folders.add(folder);
	}
	return { total: files.length, totalBytes, folders: folders.size, byKind };
}

/** `a/b/c.png` → `["a", "a/b"]`. */
export function ancestorFolders(path: string): string[] {
	const parts = path.split("/");
	const out: string[] = [];
	for (let index = 1; index < parts.length; index += 1) {
		out.push(parts.slice(0, index).join("/"));
	}
	return out;
}

export interface FolderNode {
	readonly type: "folder";
	readonly path: string;
	readonly name: string;
	readonly folders: FolderNode[];
	readonly files: FileNode[];
	/** Files anywhere below this folder. */
	count: number;
}

export interface FileNode {
	readonly type: "file";
	readonly path: string;
	readonly name: string;
	readonly size: number;
	readonly kind: AssetKind;
}

function byteCompare(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0;
}

/** Folders first, then files; both sorted bytewise like the server list. */
export function buildAssetTree(files: readonly AssetFile[]): FolderNode {
	const root: FolderNode = {
		type: "folder",
		path: "",
		name: "",
		folders: [],
		files: [],
		count: 0,
	};
	const index = new Map<string, FolderNode>([["", root]]);
	const folderFor = (path: string): FolderNode => {
		const existing = index.get(path);
		if (existing !== undefined) return existing;
		const slash = path.lastIndexOf("/");
		const parent = folderFor(slash < 0 ? "" : path.slice(0, slash));
		const node: FolderNode = {
			type: "folder",
			path,
			name: path.slice(slash + 1),
			folders: [],
			files: [],
			count: 0,
		};
		parent.folders.push(node);
		index.set(path, node);
		return node;
	};
	for (const file of files) {
		const slash = file.path.lastIndexOf("/");
		const folder = folderFor(slash < 0 ? "" : file.path.slice(0, slash));
		folder.files.push({
			type: "file",
			path: file.path,
			name: file.path.slice(slash + 1),
			size: file.size,
			kind: assetKind(file.path),
		});
		root.count += 1;
		for (const ancestor of ancestorFolders(file.path)) {
			const node = index.get(ancestor);
			if (node !== undefined) node.count += 1;
		}
	}
	const sortNode = (node: FolderNode): void => {
		node.folders.sort((a, b) => byteCompare(a.name, b.name));
		node.files.sort((a, b) => byteCompare(a.name, b.name));
		for (const child of node.folders) sortNode(child);
	};
	sortNode(root);
	return root;
}

export type TreeRow =
	| {
			readonly type: "folder";
			readonly path: string;
			readonly name: string;
			readonly depth: number;
			readonly expanded: boolean;
			readonly count: number;
	  }
	| {
			readonly type: "file";
			readonly path: string;
			readonly name: string;
			readonly depth: number;
			readonly kind: AssetKind;
			readonly size: number;
	  };

export interface VisibleRows {
	readonly rows: readonly TreeRow[];
	/** Files matching the query (all files when the query is empty). */
	readonly matches: number;
	/** True when `limit` cut the row list short. */
	readonly truncated: boolean;
}

/**
 * Flatten the tree into the rows the sidebar shows. Without a query only
 * expanded folders open up; with a query every folder holding a match opens
 * and everything else is hidden, so the filter never hides a result behind a
 * collapsed folder.
 */
export function visibleRows(
	root: FolderNode,
	expanded: ReadonlySet<string>,
	query: string,
	limit: number,
): VisibleRows {
	const needle = query.trim().toLowerCase();
	const rows: TreeRow[] = [];
	let matches = 0;
	let truncated = false;
	const push = (row: TreeRow): void => {
		if (rows.length < limit) rows.push(row);
		else truncated = true;
	};
	const matchCount = (node: FolderNode): number => {
		let count = node.files.filter((file) =>
			file.path.toLowerCase().includes(needle),
		).length;
		for (const child of node.folders) count += matchCount(child);
		return count;
	};
	const walk = (node: FolderNode, depth: number): void => {
		for (const folder of node.folders) {
			if (needle !== "") {
				const count = matchCount(folder);
				if (count === 0) continue;
				push({
					type: "folder",
					path: folder.path,
					name: folder.name,
					depth,
					expanded: true,
					count,
				});
				walk(folder, depth + 1);
				continue;
			}
			const open = expanded.has(folder.path);
			push({
				type: "folder",
				path: folder.path,
				name: folder.name,
				depth,
				expanded: open,
				count: folder.count,
			});
			if (open) walk(folder, depth + 1);
		}
		for (const file of node.files) {
			if (needle !== "" && !file.path.toLowerCase().includes(needle)) continue;
			matches += 1;
			push({
				type: "file",
				path: file.path,
				name: file.name,
				depth,
				kind: file.kind,
				size: file.size,
			});
		}
	};
	walk(root, 0);
	if (needle === "") matches = root.count;
	return { rows, matches, truncated };
}

/** `1536` → `1.5 KB`, integer arithmetic only. */
export function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	const units = ["KB", "MB", "GB"] as const;
	let value = bytes;
	let unit = 0;
	let divisor = 1024;
	while (unit < units.length - 1 && bytes >= divisor * 1024) {
		divisor *= 1024;
		unit += 1;
	}
	// One decimal, rounded half up, without floating-point division drift.
	const tenths = Math.floor((bytes * 10 + divisor / 2) / divisor);
	value = tenths;
	const whole = Math.floor(value / 10);
	const fraction = value % 10;
	return `${whole}${fraction === 0 ? "" : `.${fraction}`} ${units[unit]}`;
}
