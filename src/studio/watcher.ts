import { type FSWatcher, watch } from "node:fs";
import { sep } from "node:path";

export interface StudioWatcher {
	close(): void;
}

/** Debounce window: a burst of editor or agent writes becomes one event. */
export const STUDIO_WATCH_DEBOUNCE_MS = 80;

/**
 * Watch the studio root recursively and report changed relative paths in
 * debounced batches. Paths are normalized to forward slashes; an event
 * without a file name is reported as an empty batch so listeners refresh
 * everything. A watch that cannot start is reported once and the server
 * keeps serving without live updates.
 */
export function watchStudioRoot(
	rootReal: string,
	onChange: (paths: readonly string[]) => void,
	onError: (message: string) => void = () => {},
	debounceMs: number = STUDIO_WATCH_DEBOUNCE_MS,
): StudioWatcher {
	const pending = new Set<string>();
	let timer: ReturnType<typeof setTimeout> | undefined;
	let closed = false;
	let watcher: FSWatcher | undefined;
	const flush = (): void => {
		timer = undefined;
		if (closed) return;
		const paths = [...pending].sort();
		pending.clear();
		onChange(paths);
	};
	try {
		watcher = watch(rootReal, { recursive: true }, (_event, filename) => {
			if (closed) return;
			if (typeof filename === "string" && filename !== "") {
				const rel = filename.split(sep).join("/");
				if (!rel.split("/").some((part) => part === ".git")) {
					pending.add(rel);
				} else {
					return;
				}
			}
			if (timer === undefined) {
				timer = setTimeout(flush, debounceMs);
			}
		});
		watcher.on("error", (error: Error) => {
			onError(`watch: ${error.message}`);
		});
	} catch (error) {
		onError(
			`watch: cannot watch ${rootReal} (${error instanceof Error ? error.message : String(error)}); live updates are off.`,
		);
	}
	return {
		close(): void {
			closed = true;
			if (timer !== undefined) clearTimeout(timer);
			watcher?.close();
		},
	};
}
