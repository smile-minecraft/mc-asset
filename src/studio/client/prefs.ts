/**
 * Per-browser studio conveniences (expanded folders, recent files, grid
 * toggle) kept in `localStorage`. Storage can be missing, blocked, full, or
 * throw on access (private windows, disabled site data), so every read and
 * write is wrapped and the studio keeps working with in-memory defaults.
 */

/** The slice of the Web Storage API the studio uses. */
export interface StorageLike {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
}

export interface StudioPrefs {
	readonly expanded: ReadonlySet<string>;
	readonly recent: readonly string[];
	readonly lastOpened: string | undefined;
	readonly grid: boolean;
}

export const RECENT_LIMIT = 8;

const DEFAULTS: StudioPrefs = {
	expanded: new Set(),
	recent: [],
	lastOpened: undefined,
	grid: true,
};

function isStringArray(value: unknown): value is string[] {
	return (
		Array.isArray(value) && value.every((item) => typeof item === "string")
	);
}

/** Parse a stored record, dropping anything malformed field by field. */
export function parsePrefs(text: string | null | undefined): StudioPrefs {
	if (typeof text !== "string" || text === "") return DEFAULTS;
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		return DEFAULTS;
	}
	if (typeof value !== "object" || value === null) return DEFAULTS;
	const record = value as Record<string, unknown>;
	return {
		expanded: isStringArray(record.expanded)
			? new Set(record.expanded)
			: DEFAULTS.expanded,
		recent: isStringArray(record.recent)
			? record.recent.slice(0, RECENT_LIMIT)
			: DEFAULTS.recent,
		lastOpened:
			typeof record.lastOpened === "string" ? record.lastOpened : undefined,
		grid: typeof record.grid === "boolean" ? record.grid : DEFAULTS.grid,
	};
}

export function serializePrefs(prefs: StudioPrefs): string {
	return JSON.stringify({
		expanded: [...prefs.expanded].sort(),
		recent: prefs.recent.slice(0, RECENT_LIMIT),
		lastOpened: prefs.lastOpened,
		grid: prefs.grid,
	});
}

/** Move `path` to the front of the recent list, without duplicates. */
export function pushRecent(recent: readonly string[], path: string): string[] {
	return [path, ...recent.filter((item) => item !== path)].slice(
		0,
		RECENT_LIMIT,
	);
}

export interface PrefsStore {
	get(): StudioPrefs;
	update(change: Partial<StudioPrefs>): StudioPrefs;
	/** False once storage has failed; the values still live in memory. */
	readonly persistent: boolean;
}

/**
 * A store bound to one studio root. `storage` is a getter because merely
 * touching `window.localStorage` can throw when site data is blocked.
 */
export function createPrefsStore(
	storage: () => StorageLike | undefined,
	key: string,
): PrefsStore {
	let persistent = true;
	let current: StudioPrefs;
	try {
		current = parsePrefs(storage()?.getItem(key));
	} catch {
		persistent = false;
		current = DEFAULTS;
	}
	return {
		get: () => current,
		update(change) {
			current = { ...current, ...change };
			try {
				const target = storage();
				if (target === undefined) persistent = false;
				else target.setItem(key, serializePrefs(current));
			} catch {
				persistent = false;
			}
			return current;
		},
		get persistent() {
			return persistent;
		},
	};
}
