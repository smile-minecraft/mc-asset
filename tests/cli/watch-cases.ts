import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createWatchScheduler,
	runWithWatch,
	startWatching,
	type WatchFactory,
	type WatchHandle,
	type WatchProcess,
	type WatchTimer,
	type WatchTimerHandle,
} from "../../src/cli/watch.ts";
import type { CaseCheck } from "./cli-cases.ts";

export interface WatchCase {
	name: string;
	run(check: CaseCheck): void | Promise<void>;
}

/** Manual clock: `fire()` is the only thing that can trigger a scheduled run. */
interface FakeTimer extends WatchTimer {
	pending(): number;
	fire(): void;
}

function fakeTimer(): FakeTimer {
	let next = 1;
	const callbacks = new Map<number, () => void>();
	return {
		set(callback) {
			const id = next++;
			callbacks.set(id, callback);
			return id as unknown as WatchTimerHandle;
		},
		clear(handle) {
			callbacks.delete(handle as unknown as number);
		},
		pending() {
			return callbacks.size;
		},
		fire() {
			const entries = [...callbacks.values()];
			callbacks.clear();
			for (const callback of entries) callback();
		},
	};
}

interface FakeProcess extends WatchProcess {
	listeners(): string[];
	emit(event: string): void;
	exitCode(): number;
}

function fakeProcess(): FakeProcess {
	const handlers = new Map<string, () => void>();
	let exit = 1;
	return {
		on(event, listener) {
			handlers.set(event, listener);
		},
		removeListener(event, listener) {
			if (handlers.get(event) === listener) handlers.delete(event);
		},
		setExitCode(code) {
			exit = code;
		},
		listeners: () => [...handlers.keys()],
		emit(event) {
			handlers.get(event)?.();
		},
		exitCode: () => exit,
	};
}

interface FakeWatcher extends WatchHandle {
	path: string;
	closed: boolean;
}

function fakeWatch(registry: Map<string, () => void>): {
	factory: WatchFactory;
	watchers: FakeWatcher[];
} {
	const watchers: FakeWatcher[] = [];
	const factory: WatchFactory = (path, listener) => {
		const watcher: FakeWatcher = {
			path,
			closed: false,
			close() {
				watcher.closed = true;
				registry.delete(path);
			},
		};
		watchers.push(watcher);
		registry.set(path, listener);
		return watcher;
	};
	return { factory, watchers };
}

export const WATCH_CASES: WatchCase[] = [
	{
		name: "bursts of changes coalesce into one debounced run",
		run: async (check) => {
			const timer = fakeTimer();
			let runs = 0;
			const scheduler = createWatchScheduler({
				run: () => {
					runs += 1;
					return 0;
				},
				timer,
			});
			scheduler.change();
			scheduler.change();
			scheduler.change();
			check.equal(timer.pending(), 1, "one debounce window for three changes");
			check.equal(runs, 0, "no run until the window fires");
			timer.fire();
			await scheduler.idle();
			check.equal(runs, 1, "one run for the burst");
		},
	},
	{
		name: "a change during a run defers the next run without overlapping",
		run: async (check) => {
			const timer = fakeTimer();
			let runs = 0;
			let inFlight = 0;
			let release: () => void = () => {};
			const scheduler = createWatchScheduler({
				run: () => {
					runs += 1;
					inFlight += 1;
					check.ok(inFlight === 1, "runs never overlap");
					return new Promise<number>((resolve) => {
						release = () => {
							inFlight -= 1;
							resolve(0);
						};
					});
				},
				timer,
			});
			void scheduler.start();
			check.equal(runs, 1, "start runs immediately");
			scheduler.change();
			scheduler.change();
			check.equal(timer.pending(), 1, "changes coalesce while running");
			timer.fire();
			check.equal(runs, 1, "no second run starts during the first");
			release();
			await scheduler.current();
			check.equal(
				timer.pending(),
				1,
				"deferred run gets a fresh debounce window",
			);
			timer.fire();
			check.equal(runs, 2, "deferred run starts once");
			release();
			await scheduler.idle();
			check.equal(runs, 2, "no extra runs");
			check.equal(inFlight, 0, "no run left in flight");
		},
	},
	{
		name: "a failed run is reported and watching continues",
		run: async (check) => {
			const timer = fakeTimer();
			const messages: string[] = [];
			let runs = 0;
			const scheduler = createWatchScheduler({
				run: () => {
					runs += 1;
					if (runs === 1) throw new Error("boom");
					return runs === 2 ? 3 : 0;
				},
				timer,
				onError: (message) => {
					messages.push(message);
				},
			});
			await scheduler.start();
			check.equal(messages.length, 1, "thrown error reported once");
			check.ok(messages[0]?.includes("boom") === true, "error text is kept");
			scheduler.change();
			timer.fire();
			await scheduler.idle();
			check.equal(runs, 2, "run after the thrown error");
			check.equal(messages.length, 2, "nonzero exit reported");
			check.ok(messages[1]?.includes("exit 3") === true, "exit code is kept");
			scheduler.change();
			timer.fire();
			await scheduler.idle();
			check.equal(runs, 3, "run after the nonzero exit");
			check.equal(messages.length, 2, "successful run adds no error");
		},
	},
	{
		name: "close cancels the pending window and ignores later changes",
		run: async (check) => {
			const timer = fakeTimer();
			let runs = 0;
			const scheduler = createWatchScheduler({
				run: () => {
					runs += 1;
					return 0;
				},
				timer,
			});
			await scheduler.start();
			scheduler.change();
			check.equal(timer.pending(), 1, "window queued");
			scheduler.close();
			check.equal(timer.pending(), 0, "window cancelled");
			timer.fire();
			await scheduler.current();
			check.equal(runs, 1, "no run after close");
			scheduler.change();
			check.equal(timer.pending(), 0, "changes ignored after close");
			check.equal(scheduler.running, false, "not running after close");
		},
	},
	{
		name: "close during a run does not launch the deferred run",
		run: async (check) => {
			const timer = fakeTimer();
			let runs = 0;
			let release: () => void = () => {};
			const scheduler = createWatchScheduler({
				run: () => {
					runs += 1;
					return new Promise<number>((resolve) => {
						release = () => resolve(0);
					});
				},
				timer,
			});
			void scheduler.start();
			scheduler.change();
			timer.fire();
			scheduler.close();
			release();
			await scheduler.current();
			check.equal(timer.pending(), 0, "no deferred window after close");
			check.equal(runs, 1, "only the in-flight run happened");
		},
	},
	{
		name: "SIGINT closes watchers, removes listeners and exits 0",
		run: async (check) => {
			const timer = fakeTimer();
			let runs = 0;
			const scheduler = createWatchScheduler({
				run: () => {
					runs += 1;
					return 0;
				},
				timer,
			});
			const registry = new Map<string, () => void>();
			const { factory, watchers } = fakeWatch(registry);
			const proc = fakeProcess();
			const session = startWatching({
				paths: ["a.grid", "a.grid", "ops.json"],
				scheduler,
				watch: factory,
				processRef: proc,
			});
			check.deepEqual(
				[...registry.keys()],
				["a.grid", "ops.json"],
				"watch paths deduplicated",
			);
			check.deepEqual(proc.listeners(), ["SIGINT"], "SIGINT handler installed");
			await scheduler.start();
			check.equal(runs, 1, "initial run");
			registry.get("a.grid")?.();
			check.equal(timer.pending(), 1, "file event queued a run");
			timer.fire();
			await scheduler.idle();
			check.equal(runs, 2, "file event re-ran the action");
			proc.emit("SIGINT");
			check.equal(proc.exitCode(), 0, "SIGINT sets exit code 0");
			check.deepEqual(proc.listeners(), [], "signal handler removed");
			check.ok(
				watchers.every((watcher) => watcher.closed),
				"watchers closed",
			);
			await session.closed;
			timer.fire();
			await scheduler.current();
			check.equal(runs, 2, "no runs after SIGINT");
		},
	},
	{
		name: "without --watch the action runs once and keeps its exit code",
		run: async (check) => {
			let watchCalls = 0;
			let signalCalls = 0;
			const code = await runWithWatch({
				enabled: false,
				paths: ["never.grid"],
				run: () => Promise.resolve(3),
				report: () => {
					check.fail("no report expected without --watch");
				},
				watch: () => {
					watchCalls += 1;
					return { close() {} };
				},
				processRef: {
					on() {
						signalCalls += 1;
					},
					removeListener() {},
					setExitCode() {
						check.fail("exit code must not be changed without --watch");
					},
				},
			});
			check.equal(code, 3, "exit code preserved");
			check.equal(watchCalls, 0, "no watcher opened");
			check.equal(signalCalls, 0, "no signal handler installed");
		},
	},
	{
		name: "directory roots are watched recursively and files are not",
		run(check) {
			const root = mkdtempSync(join(tmpdir(), "mc-asset-watch-"));
			try {
				const file = join(root, "model.json");
				writeFileSync(file, "{}", "utf8");
				mkdirSync(join(root, "assets"));
				const calls: Array<{ path: string; recursive: boolean | undefined }> =
					[];
				const scheduler = createWatchScheduler({
					run: () => 0,
					timer: fakeTimer(),
				});
				const session = startWatching({
					paths: [root, file],
					scheduler,
					watch: (path, _listener, options) => {
						calls.push({ path, recursive: options?.recursive });
						return { close() {} };
					},
					processRef: fakeProcess(),
				});
				check.deepEqual(
					calls,
					[
						{ path: root, recursive: true },
						{ path: file, recursive: undefined },
					],
					"directories recursive, files not",
				);
				check.equal(session.watching, true, "session reports open watchers");
				session.close();
			} finally {
				rmSync(root, { recursive: true, force: true });
			}
		},
	},
	{
		name: "watch without file inputs runs once and reports the fallback",
		run: async (check) => {
			const reports: string[] = [];
			const code = await runWithWatch({
				enabled: true,
				paths: [],
				run: () => Promise.resolve(5),
				report: (message) => reports.push(message),
				watch: () => {
					check.fail("no watcher should open without paths");
					return { close() {} };
				},
				processRef: fakeProcess(),
			});
			check.equal(code, 5, "the single run keeps its exit code");
			check.equal(reports.length, 1, "one fallback report");
			check.ok(
				reports[0]?.includes("no file inputs") === true,
				"fallback explains why it ran once",
			);
		},
	},
	{
		name: "when every watcher fails the command runs once instead of hanging",
		run: async (check) => {
			const reports: string[] = [];
			const code = await runWithWatch({
				enabled: true,
				paths: ["missing-input.grid"],
				run: () => Promise.resolve(2),
				report: (message) => reports.push(message),
				watch: () => {
					throw new Error("missing");
				},
				processRef: fakeProcess(),
			});
			check.equal(code, 2, "the failed run's exit code is returned");
			check.ok(
				reports.some((message) => message.includes("cannot watch")),
				"the watch failure is reported",
			);
		},
	},
];
