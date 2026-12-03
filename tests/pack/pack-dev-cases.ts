import {
	mkdir,
	mkdtemp,
	readFile,
	rm,
	stat,
	symlink,
	utimes,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
	WatchProcess,
	WatchTimer,
	WatchTimerHandle,
} from "../../src/cli/watch.ts";
import { McAssetError } from "../../src/core/errors.ts";
import {
	PACK_DEV_MARKER_FILE,
	type PackDevBuildResult,
	resolvePackDevDocument,
	runPackDev,
	syncPackToTarget,
} from "../../src/pack/dev.ts";
import type { CaseCheck } from "../cli/cli-cases.ts";

/**
 * Shared assertions for `pack dev`: mirror safety, manifest ownership,
 * debounce/filtering, and error recovery. The same cases run under bun:test
 * and node:test; only the assertion adapter differs.
 */

export interface PackDevCase {
	name: string;
	run(check: CaseCheck): void | Promise<void>;
}

interface ManualTimer extends WatchTimer {
	pending(): number;
	fire(): void;
}

function manualTimer(): ManualTimer {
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
		pending: () => callbacks.size,
		fire() {
			const entries = [...callbacks.values()];
			callbacks.clear();
			for (const callback of entries) callback();
		},
	};
}

interface ManualProcess extends WatchProcess {
	emit(event: string): void;
}

function manualProcess(): ManualProcess {
	const handlers = new Map<string, () => void>();
	return {
		on(event, listener) {
			handlers.set(event, listener);
		},
		removeListener(event, listener) {
			if (handlers.get(event) === listener) handlers.delete(event);
		},
		setExitCode() {},
		emit(event) {
			handlers.get(event)?.();
		},
	};
}

interface RecordedWatch {
	path: string;
	listener: (changed: string | undefined) => void;
	closed: boolean;
}

async function withTemp(body: (dir: string) => Promise<void>): Promise<void> {
	const dir = await mkdtemp(join(tmpdir(), "mc-asset-pack-dev-"));
	try {
		await body(dir);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

/** Let the injected microtask-only build/scheduler settle without real time. */
async function flush(): Promise<void> {
	for (let index = 0; index < 12; index += 1) {
		await Promise.resolve();
	}
}

async function expectCode(
	check: CaseCheck,
	fn: () => Promise<unknown>,
	code: string,
	message: string,
): Promise<void> {
	try {
		await fn();
	} catch (error) {
		if (error instanceof McAssetError && error.code === code) return;
		check.fail(`${message}: expected ${code}, got ${String(error)}`);
	}
	check.fail(`${message}: expected ${code}, nothing was thrown`);
}

export const PACK_DEV_CASES: PackDevCase[] = [
	{
		name: "project path accepts a document or the directory holding one",
		run: async (check) => {
			await withTemp(async (dir) => {
				const document = join(dir, "mc-asset.pack.json");
				await writeFile(document, "{}");
				check.equal(
					resolvePackDevDocument(dir),
					document,
					"directory resolves to the document",
				);
				check.equal(
					resolvePackDevDocument(document),
					document,
					"document stays unchanged",
				);
			});
		},
	},
	{
		name: "sync writes a sorted marker and removes only paths it previously managed",
		run: async (check) => {
			await withTemp(async (dir) => {
				const source = join(dir, "build");
				const target = join(dir, "target");
				await mkdir(join(source, "assets", "demo", "textures", "item"), {
					recursive: true,
				});
				await writeFile(join(source, "pack.mcmeta"), "meta-v1");
				await writeFile(
					join(source, "assets", "demo", "textures", "item", "gem.png"),
					"png-v1",
				);
				const foreign = join(target, "my-own-note.txt");
				await mkdir(target, { recursive: true });
				await writeFile(foreign, "leave me alone");

				await expectCode(
					check,
					() => syncPackToTarget({ sourceDir: source, targetDir: target }),
					"ARGUMENT_CONFLICT",
					"unmarked target with foreign files",
				);
				check.equal(
					await readFile(foreign, "utf8"),
					"leave me alone",
					"foreign file survives refusal",
				);

				await rm(foreign);
				const first = await syncPackToTarget({
					sourceDir: source,
					targetDir: target,
				});
				check.equal(first.written, 2, "two managed files written");
				check.equal(first.removed, 0, "nothing removed on first sync");
				check.equal(first.managed, 2, "two paths recorded");
				const marker = join(target, PACK_DEV_MARKER_FILE);
				check.deepEqual(
					JSON.parse(await readFile(marker, "utf8")),
					{
						formatVersion: 1,
						tool: "mc-asset",
						files: ["assets/demo/textures/item/gem.png", "pack.mcmeta"],
					},
					"marker lists only byte-sorted managed paths",
				);

				await utimes(marker, new Date(0), new Date(0));
				const unchanged = await syncPackToTarget({
					sourceDir: source,
					targetDir: target,
				});
				check.equal(unchanged.written, 0, "an unchanged sync writes no files");
				check.equal(
					(await stat(marker)).mtimeMs,
					0,
					"an unchanged marker is not rewritten",
				);

				await writeFile(foreign, "still mine");
				await rm(join(source, "pack.mcmeta"));
				await writeFile(
					join(source, "assets", "demo", "textures", "item", "gem.png"),
					"png-v2",
				);
				const second = await syncPackToTarget({
					sourceDir: source,
					targetDir: target,
				});
				check.equal(second.written, 1, "changed file rewritten");
				check.equal(second.removed, 1, "only the stale managed file removed");
				check.equal(
					await readFile(foreign, "utf8"),
					"still mine",
					"foreign file survives sync",
				);
				check.equal(
					(await readFile(join(target, PACK_DEV_MARKER_FILE), "utf8")) === "",
					false,
					"marker rewritten as the commit record",
				);
				check.equal(
					await readFile(
						join(target, "assets", "demo", "textures", "item", "gem.png"),
						"utf8",
					),
					"png-v2",
					"target carries the new bytes",
				);
				check.equal(
					await readFile(join(target, "pack.mcmeta"), "utf8").catch(
						() => "gone",
					),
					"gone",
					"stale managed file is gone from the target",
				);
			});
		},
	},
	{
		name: "sync refuses overlap, symlinks, and escaping manifest entries",
		run: async (check) => {
			await withTemp(async (dir) => {
				const source = join(dir, "build");
				await mkdir(join(source, "assets", "demo", "textures", "item"), {
					recursive: true,
				});
				await writeFile(join(source, "pack.mcmeta"), "meta");
				await writeFile(
					join(source, "assets", "demo", "textures", "item", "gem.png"),
					"png",
				);

				await expectCode(
					check,
					() =>
						syncPackToTarget({
							sourceDir: source,
							targetDir: join(source, "nested"),
						}),
					"ARGUMENT_CONFLICT",
					"target inside source",
				);
				await expectCode(
					check,
					() =>
						syncPackToTarget({
							sourceDir: source,
							targetDir: join(dir, "build"),
						}),
					"ARGUMENT_CONFLICT",
					"target equals source",
				);

				const outside = join(dir, "outside");
				await mkdir(outside, { recursive: true });
				const link = join(dir, "linked-target");
				await symlink(outside, link);
				await expectCode(
					check,
					() => syncPackToTarget({ sourceDir: source, targetDir: link }),
					"FILESYSTEM_ERROR",
					"symlinked target root",
				);

				const target = join(dir, "target");
				await syncPackToTarget({ sourceDir: source, targetDir: target });
				await rm(join(target, "assets"), { recursive: true, force: true });
				await symlink(outside, join(target, "assets"));
				await expectCode(
					check,
					() => syncPackToTarget({ sourceDir: source, targetDir: target }),
					"FILESYSTEM_ERROR",
					"symlinked directory below target",
				);

				const plain = join(dir, "plain");
				await syncPackToTarget({ sourceDir: source, targetDir: plain });
				await writeFile(
					join(plain, PACK_DEV_MARKER_FILE),
					`${JSON.stringify({ formatVersion: 1, tool: "mc-asset", files: ["../escape"] })}\n`,
				);
				await expectCode(
					check,
					() => syncPackToTarget({ sourceDir: source, targetDir: plain }),
					"FILESYSTEM_ERROR",
					"manifest path escaping the target",
				);
				check.equal(
					await readFile(join(plain, "pack.mcmeta"), "utf8"),
					"meta",
					"a refused manifest leaves prior target bytes intact",
				);
			});
		},
	},
	{
		name: "dev debounces source bursts, ignores generated output, and stops on SIGINT",
		run: async (check) => {
			await withTemp(async (dir) => {
				const timer = manualTimer();
				const processRef = manualProcess();
				const watches: RecordedWatch[] = [];
				const reports: string[] = [];
				let runs = 0;
				let syncs = 0;
				const sourceDir = join(dir, "pack");
				const result: PackDevBuildResult = {
					recipeId: "demo",
					planned: 3,
					completed: ["a", "b", "c"],
					sourceDir,
				};
				const done = runPackDev({
					projectPath: join(dir, "mc-asset.pack.json"),
					syncTo: join(dir, "target"),
					timer,
					processRef,
					signals: ["SIGINT"],
					now: () => 7,
					report: (message) => reports.push(message),
					build: async () => {
						runs += 1;
						return result;
					},
					sync: async () => {
						syncs += 1;
						return { written: 2, removed: 1, managed: 3 };
					},
					watch: (path, listener) => {
						const watch: RecordedWatch = { path, listener, closed: false };
						watches.push(watch);
						return {
							close() {
								watch.closed = true;
							},
						};
					},
				});
				await flush();
				check.equal(runs, 1, "one initial build");
				check.equal(syncs, 1, "one initial sync");
				check.equal(timer.pending(), 0, "no debounce window after a clean run");
				check.ok(
					reports.some(
						(message) =>
							message.includes("rebuilt in 0ms") &&
							message.includes("planned=3") &&
							message.includes("completed=3"),
					),
					"summary reports elapsed time and change counts",
				);
				check.ok(
					reports.some((message) =>
						message.includes("synced 2 file(s), removed 1 stale"),
					),
					"sync summary reports mirror changes",
				);

				const listener = watches[0]?.listener;
				check.equal(watches.length, 1, "one recursive project watcher");
				check.equal(
					watches[0]?.path,
					dir,
					"watcher covers the project directory",
				);
				listener?.("mc-asset.lock.json");
				listener?.("pack/assets/demo/textures/item/gem.png");
				check.equal(
					timer.pending(),
					0,
					"generated output does not schedule a rebuild",
				);
				listener?.("recipes/demo.recipe.json");
				listener?.("recipes/sources/blade_base.grid");
				listener?.("recipes/sources/icon.mcpx");
				check.equal(
					timer.pending(),
					1,
					"three source events collapse into one window",
				);
				timer.fire();
				await flush();
				check.equal(runs, 2, "one debounced rebuild");
				check.equal(syncs, 2, "sync follows the successful rebuild");

				processRef.emit("SIGINT");
				check.equal(await done, 0, "SIGINT closes cleanly with exit 0");
				check.equal(watches[0]?.closed, true, "watcher closed");
			});
		},
	},
	{
		name: "a sync target inside the project never schedules rebuilds",
		run: async (check) => {
			await withTemp(async (dir) => {
				const timer = manualTimer();
				const processRef = manualProcess();
				let runs = 0;
				let listener: ((changed: string | undefined) => void) | undefined;
				const done = runPackDev({
					projectPath: join(dir, "mc-asset.pack.json"),
					syncTo: join(dir, "resourcepack"),
					timer,
					processRef,
					report: () => {},
					build: async () => {
						runs += 1;
						return {
							recipeId: "demo",
							planned: 1,
							completed: ["pack.mcmeta"],
							sourceDir: join(dir, "pack"),
						};
					},
					sync: async () => ({ written: 1, removed: 0, managed: 1 }),
					watch: (_path, onChange) => {
						listener = onChange;
						return { close() {} };
					},
				});
				await flush();
				check.equal(runs, 1, "one initial build");

				listener?.(join(dir, "resourcepack", PACK_DEV_MARKER_FILE));
				listener?.("resourcepack/.mc-asset-dev.json");
				listener?.("resourcepack/assets/demo/textures/item/gem.png");
				check.equal(
					timer.pending(),
					0,
					"marker and mirrored files inside the target are ignored",
				);

				listener?.("recipes/demo.recipe.json");
				check.equal(
					timer.pending(),
					1,
					"a source change still schedules a rebuild",
				);
				timer.fire();
				await flush();
				check.equal(runs, 2, "the source rebuild still runs");

				processRef.emit("SIGINT");
				check.equal(await done, 0, "watch closes cleanly");
			});
		},
	},
	{
		name: "a custom output directory is filtered before the first build",
		run: async (check) => {
			await withTemp(async (dir) => {
				const document = join(dir, "mc-asset.pack.json");
				await writeFile(
					document,
					`${JSON.stringify({
						allowMinecraftNamespace: false,
						description: "Aurelian forge demo pack",
						formatVersion: 1,
						minecraftVersion: "1.21.9",
						name: "aurelian-forge",
						namespace: "aurelian",
						outputDir: "custom-pack",
						recipeDir: "recipes",
						resourcePackVersion: "69.0",
						style: "vanilla",
						vanillaSource: null,
					})}\n`,
					"utf8",
				);
				const timer = manualTimer();
				const processRef = manualProcess();
				let runs = 0;
				let listener: ((changed: string | undefined) => void) | undefined;
				const done = runPackDev({
					projectPath: document,
					timer,
					processRef,
					report: () => {},
					build: async () => {
						runs += 1;
						// The first build generates output while the watcher is live.
						listener?.("custom-pack/pack.mcmeta");
						return {
							recipeId: "demo",
							planned: 1,
							completed: ["pack.mcmeta"],
							sourceDir: join(dir, "custom-pack"),
						};
					},
					watch: (_path, onChange) => {
						listener = onChange;
						return { close() {} };
					},
				});
				await flush();
				check.equal(
					runs,
					1,
					"generated output does not trigger a second build",
				);
				check.equal(
					timer.pending(),
					0,
					"no debounce window for the custom output directory",
				);

				listener?.("recipes/demo.recipe.json");
				check.equal(
					timer.pending(),
					1,
					"source changes still schedule a rebuild",
				);
				processRef.emit("SIGINT");
				check.equal(await done, 0, "watch closes cleanly");
			});
		},
	},
	{
		name: "a source error keeps the target and a later change recovers the sync",
		run: async (check) => {
			await withTemp(async (dir) => {
				const timer = manualTimer();
				const processRef = manualProcess();
				const reports: string[] = [];
				const sourceDir = join(dir, "build");
				const targetDir = join(dir, "target");
				await mkdir(sourceDir, { recursive: true });
				await writeFile(join(sourceDir, "pack.mcmeta"), "v1");
				let attempt = 0;
				let watchListener: ((changed: string | undefined) => void) | undefined;
				const syncWaiters: Array<() => void> = [];
				const nextSync = (): Promise<void> =>
					new Promise<void>((resolve) => {
						syncWaiters.push(resolve);
					});
				const reportWaiters: Array<{
					match: (message: string) => boolean;
					resolve: () => void;
				}> = [];
				const waitForReport = (
					match: (message: string) => boolean,
				): Promise<void> => {
					if (reports.some(match)) return Promise.resolve();
					return new Promise<void>((resolve) => {
						reportWaiters.push({ match, resolve });
					});
				};
				const done = runPackDev({
					projectPath: join(dir, "mc-asset.pack.json"),
					syncTo: targetDir,
					timer,
					processRef,
					report: (message) => {
						reports.push(message);
						for (const waiter of [...reportWaiters]) {
							if (waiter.match(message)) {
								reportWaiters.splice(reportWaiters.indexOf(waiter), 1);
								waiter.resolve();
							}
						}
					},
					sync: async (source: string, target: string) => {
						const synced = await syncPackToTarget({
							sourceDir: source,
							targetDir: target,
						});
						for (const resolve of syncWaiters.splice(0)) resolve();
						return synced;
					},
					build: async () => {
						attempt += 1;
						if (attempt === 2) {
							throw new McAssetError("RECIPE_INVALID", "bad source text");
						}
						if (attempt === 3) {
							await writeFile(join(sourceDir, "pack.mcmeta"), "v2");
						}
						return {
							recipeId: "demo",
							planned: 1,
							completed: ["pack.mcmeta"],
							sourceDir,
						};
					},
					watch: (_path, listener) => {
						watchListener = listener;
						return { close() {} };
					},
				});
				await nextSync();
				check.equal(
					await readFile(join(targetDir, "pack.mcmeta"), "utf8"),
					"v1",
					"first build synced v1",
				);

				watchListener?.("recipes/demo.recipe.json");
				timer.fire();
				await waitForReport((message) => message.includes("build failed"));
				check.ok(
					reports.some(
						(message) =>
							message.includes("build failed") &&
							message.includes("RECIPE_INVALID") &&
							message.includes("continuing to watch"),
					),
					"failure is reported without ending the watch",
				);
				check.equal(
					await readFile(join(targetDir, "pack.mcmeta"), "utf8"),
					"v1",
					"target keeps its last usable version",
				);

				const recovered = nextSync();
				watchListener?.("recipes/demo.recipe.json");
				timer.fire();
				await recovered;
				check.equal(
					await readFile(join(targetDir, "pack.mcmeta"), "utf8"),
					"v2",
					"target recovers after the source is fixed",
				);
				check.ok(
					reports.some((message) => message.includes("synced 1 file(s)")),
					"recovery reports a fresh sync",
				);
				processRef.emit("SIGINT");
				check.equal(
					await done,
					0,
					"watch still closes cleanly after a failed run",
				);
			});
		},
	},
	{
		name: "a sync failure is named as a sync failure and keeps watching",
		run: async (check) => {
			await withTemp(async (dir) => {
				const timer = manualTimer();
				const processRef = manualProcess();
				const reports: string[] = [];
				let runs = 0;
				let listener: ((changed: string | undefined) => void) | undefined;
				const done = runPackDev({
					projectPath: join(dir, "mc-asset.pack.json"),
					syncTo: join(dir, "target"),
					timer,
					processRef,
					report: (message) => reports.push(message),
					build: async () => {
						runs += 1;
						return {
							recipeId: "demo",
							planned: 1,
							completed: ["pack.mcmeta"],
							sourceDir: join(dir, "pack"),
						};
					},
					sync: async () => {
						if (runs === 1) throw new Error("disk full");
						return { written: 1, removed: 0, managed: 1 };
					},
					watch: (_path, onChange) => {
						listener = onChange;
						return { close() {} };
					},
				});
				await flush();
				check.ok(
					reports.some(
						(message) =>
							message.includes("sync failed") && message.includes("disk full"),
					),
					"the mirror error is reported as a sync failure",
				);
				check.ok(
					!reports.some((message) => message.includes("build failed")),
					"a sync failure is not misreported as a build failure",
				);

				listener?.("recipes/demo.recipe.json");
				timer.fire();
				await flush();
				check.equal(runs, 2, "a later source change still rebuilds");

				processRef.emit("SIGINT");
				check.equal(await done, 0, "watch closes cleanly after a sync failure");
			});
		},
	},
	{
		name: "a watcher that cannot open falls back to one run and reports why",
		run: async (check) => {
			await withTemp(async (dir) => {
				const reports: string[] = [];
				const code = await runPackDev({
					projectPath: join(dir, "mc-asset.pack.json"),
					report: (message) => reports.push(message),
					build: async () => ({
						recipeId: "demo",
						planned: 0,
						completed: [],
						sourceDir: join(dir, "pack"),
					}),
					watch: () => {
						throw new Error("missing root");
					},
				});
				check.equal(code, 0, "the single successful run decides the exit code");
				check.ok(
					reports.some((message) => message.includes("cannot watch")),
					"fallback explains why it is not watching",
				);
			});
		},
	},
];
