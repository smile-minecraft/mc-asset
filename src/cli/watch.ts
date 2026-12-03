import { statSync, watch as watchPath } from "node:fs";
import process from "node:process";

/** Default debounce window: a burst of filesystem events becomes one run. */
export const WATCH_DEBOUNCE_MS = 100;

/**
 * Opaque timer handle. Both Node and Bun timers fit; tests inject a fake
 * timer so every scheduling decision can be driven without sleeping.
 */
export type WatchTimerHandle = ReturnType<typeof setTimeout>;

export interface WatchTimer {
	set(callback: () => void, delayMs: number): WatchTimerHandle;
	clear(handle: WatchTimerHandle): void;
}

const systemTimer: WatchTimer = {
	set(callback, delayMs) {
		return setTimeout(callback, delayMs);
	},
	clear(handle) {
		clearTimeout(handle);
	},
};

export interface WatchSchedulerOptions {
	/** The action to run; its nonzero exit code is reported, not fatal. */
	readonly run: () => number | Promise<number>;
	readonly debounceMs?: number | undefined;
	readonly timer?: WatchTimer | undefined;
	readonly onError?: ((message: string) => void) | undefined;
}

export interface WatchScheduler {
	/** Record one filesystem change; bursts coalesce into one pending run. */
	change(): void;
	/** Run the action once immediately, then keep the scheduler alive. */
	start(): Promise<void>;
	/** Cancel the pending window and ignore later changes. */
	close(): void;
	/** Resolve when the current run settles (including its deferral step). */
	current(): Promise<void>;
	/** Resolve when no run and no debounce window remain. */
	idle(): Promise<void>;
	readonly running: boolean;
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * Debounce and serialization core, independent of the filesystem. Changes
 * during a run set a single pending flag; the next run is queued only after
 * the current one settles, so runs never overlap and bursts collapse.
 */
export function createWatchScheduler(
	options: WatchSchedulerOptions,
): WatchScheduler {
	const delay = options.debounceMs ?? WATCH_DEBOUNCE_MS;
	const timer = options.timer ?? systemTimer;
	const onError = options.onError ?? (() => {});
	let closed = false;
	let running = false;
	let pending = false;
	let scheduled: WatchTimerHandle | undefined;
	let active: Promise<void> = Promise.resolve();
	const idleWaiters = new Set<() => void>();

	function clearScheduled(): void {
		if (scheduled !== undefined) {
			timer.clear(scheduled);
			scheduled = undefined;
		}
	}

	function settle(): void {
		for (const resolve of idleWaiters) resolve();
		idleWaiters.clear();
	}

	function queue(): void {
		if (closed) return;
		clearScheduled();
		scheduled = timer.set(() => {
			scheduled = undefined;
			if (closed) return;
			if (running) {
				pending = true;
				return;
			}
			launch();
		}, delay);
	}

	function launch(): void {
		if (closed || running) return;
		running = true;
		active = (async () => {
			try {
				const code = await options.run();
				if (code !== 0) {
					onError(
						`watch: run failed (exit ${String(code)}); continuing to watch.`,
					);
				}
			} catch (error) {
				onError(
					`watch: run failed (${errorText(error)}); continuing to watch.`,
				);
			} finally {
				running = false;
				if (pending && !closed) {
					pending = false;
					queue();
				} else {
					settle();
				}
			}
		})();
	}

	return {
		change() {
			queue();
		},
		start() {
			launch();
			return active;
		},
		close() {
			closed = true;
			clearScheduled();
			if (!running) settle();
		},
		current() {
			return active;
		},
		idle() {
			if (!running && scheduled === undefined) return Promise.resolve();
			return new Promise<void>((resolve) => {
				idleWaiters.add(resolve);
			});
		},
		get running() {
			return running;
		},
	};
}

export interface WatchHandle {
	close(): void;
}

export type WatchFactory = (
	path: string,
	listener: () => void,
	options?: { recursive?: boolean },
) => WatchHandle;

/** The signal process surface, injected so SIGINT can be unit tested. */
export interface WatchProcess {
	on(event: string, listener: () => void): void;
	removeListener(event: string, listener: () => void): void;
	setExitCode(code: number): void;
}

const systemProcess: WatchProcess = {
	on(event, listener) {
		process.on(event, listener);
	},
	removeListener(event, listener) {
		process.removeListener(event, listener);
	},
	setExitCode(code) {
		process.exitCode = code;
	},
};

export interface WatchSessionOptions {
	readonly paths: readonly string[];
	readonly scheduler: WatchScheduler;
	readonly watch?: WatchFactory | undefined;
	readonly onError?: ((message: string) => void) | undefined;
	readonly signals?: readonly string[] | undefined;
	readonly processRef?: WatchProcess | undefined;
}

export interface WatchSession {
	/** Resolves once watchers are closed (a SIGINT, or an explicit close). */
	readonly closed: Promise<void>;
	/** Whether at least one path watcher opened; false means nothing can trigger a re-run. */
	readonly watching: boolean;
	close(): void;
}

/** Attach filesystem watchers and translate their events into scheduler changes. */
export function startWatching(options: WatchSessionOptions): WatchSession {
	const factory: WatchFactory =
		options.watch ??
		((path, listener, options) => watchPath(path, options ?? {}, listener));
	const onError = options.onError ?? (() => {});
	const processRef = options.processRef ?? systemProcess;
	const signals = options.signals ?? ["SIGINT"];
	const handles: WatchHandle[] = [];
	const unique: string[] = [];
	for (const path of options.paths) {
		if (path !== "" && !unique.includes(path)) unique.push(path);
	}
	let finished = false;
	let resolveClosed: (() => void) | undefined;
	const closed = new Promise<void>((resolve) => {
		resolveClosed = resolve;
	});

	const session: WatchSession = {
		closed,
		get watching() {
			return handles.length > 0;
		},
		close() {
			if (finished) return;
			finished = true;
			for (const handle of handles) {
				try {
					handle.close();
				} catch (error) {
					onError(`watch: could not close watcher (${errorText(error)}).`);
				}
			}
			handles.length = 0;
			for (const signal of signals) {
				processRef.removeListener(signal, onSignal);
			}
			options.scheduler.close();
			resolveClosed?.();
		},
	};

	const onSignal = (): void => {
		// A run failure must not leak into the final exit code; stopping the
		// watcher on SIGINT is a clean success.
		processRef.setExitCode(0);
		session.close();
	};

	for (const signal of signals) processRef.on(signal, onSignal);
	for (const path of unique) {
		try {
			// A directory root (--pack, --vanilla, --dependency) must be watched
			// recursively, or an edit to a texture below it never fires. A missing
			// path is left to the factory, which reports the real failure.
			let recursive = false;
			try {
				recursive = statSync(path).isDirectory();
			} catch {
				recursive = false;
			}
			handles.push(
				factory(
					path,
					() => {
						options.scheduler.change();
					},
					recursive ? { recursive: true } : undefined,
				),
			);
		} catch (error) {
			onError(`watch: cannot watch ${path} (${errorText(error)}).`);
		}
	}
	return session;
}

export interface RunWithWatchOptions {
	readonly enabled: boolean;
	readonly paths: readonly string[];
	readonly run: () => Promise<number>;
	readonly report: (message: string) => void;
	readonly debounceMs?: number | undefined;
	readonly timer?: WatchTimer | undefined;
	readonly watch?: WatchFactory | undefined;
	readonly processRef?: WatchProcess | undefined;
}

/**
 * Run once, then keep re-running on input changes until SIGINT. Without
 * `--watch` this is exactly one call to `run`, preserving the old exit code.
 */
export async function runWithWatch(
	options: RunWithWatchOptions,
): Promise<number> {
	if (!options.enabled) return options.run();
	if (options.paths.length === 0) {
		options.report("watch: no file inputs to watch; running once.");
		return options.run();
	}
	const scheduler = createWatchScheduler({
		run: options.run,
		onError: options.report,
		...(options.debounceMs === undefined
			? {}
			: { debounceMs: options.debounceMs }),
		...(options.timer === undefined ? {} : { timer: options.timer }),
	});
	const session = startWatching({
		paths: options.paths,
		scheduler,
		onError: options.report,
		...(options.watch === undefined ? {} : { watch: options.watch }),
		...(options.processRef === undefined
			? {}
			: { processRef: options.processRef }),
	});
	if (!session.watching) {
		// Every watcher failed to open (for example a missing input). Run once
		// so the command reports its own error instead of hanging forever.
		session.close();
		return options.run();
	}
	await scheduler.start();
	await session.closed;
	await scheduler.idle();
	return 0;
}
