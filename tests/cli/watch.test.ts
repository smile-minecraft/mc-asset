import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OutputStreams } from "../../src/cli/channels.ts";
import { runRender } from "../../src/cli/cmd-render.ts";
import {
	createWatchScheduler,
	runWithWatch,
	startWatching,
	type WatchProcess,
} from "../../src/cli/watch.ts";
import { McAssetError } from "../../src/core/errors.ts";
import type { CaseCheck } from "./cli-cases.ts";
import { WATCH_CASES } from "./watch-cases.ts";

const check: CaseCheck = {
	equal: (actual, expected, _message) => expect(actual).toBe(expected),
	deepEqual: (actual, expected, _message) => expect(actual).toEqual(expected),
	ok: (value, _message) => expect(value).toBeTruthy(),
	fail: (message): never => {
		throw new Error(message);
	},
	throwsCode: (fn, code, _message) => {
		let caught: unknown;
		try {
			fn();
		} catch (error) {
			caught = error;
		}
		expect(caught).toBeInstanceOf(McAssetError);
		expect(String((caught as McAssetError | undefined)?.code)).toBe(code);
	},
};

for (const watchCase of WATCH_CASES) {
	test(watchCase.name, async () => {
		await watchCase.run(check);
	});
}

/**
 * The scheduler cases above run under both bun:test and node:test. This
 * smoke test stays in the Bun entry: real filesystem event delivery differs
 * between Bun and Node, and a polling integration test on a temp directory
 * would make the Node suite timing-sensitive. The injectable core is what
 * gives both runtimes deterministic coverage.
 */
const GRID_A = `; watch smoke
[palette]
. = transparent
S = #ADB7C0FF

[grid]
.SS.
SSSS
SSSS
.SS.
`;
const GRID_B = GRID_A.replace(".SS.", "SSSS");

function memoryStreams(): OutputStreams {
	const sink = () => ({
		write(_chunk: string | Uint8Array) {},
	});
	return { stdout: sink(), stderr: sink() };
}

async function waitFor<T>(
	probe: () => T | undefined | Promise<T | undefined>,
	timeoutMs: number,
): Promise<T> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const value = await probe();
		if (value !== undefined) return value;
		await new Promise<void>((resolve) => {
			setTimeout(resolve, 20);
		});
	}
	throw new Error(`timed out after ${String(timeoutMs)}ms`);
}

test("real --watch smoke: render re-runs on a grid change and SIGINT stops cleanly", async () => {
	const dir = await mkdtemp(join(tmpdir(), "mc-asset-watch-"));
	const handlers = new Map<string, () => void>();
	const processRef: WatchProcess = {
		on(event, listener) {
			handlers.set(event, listener);
		},
		removeListener(event, listener) {
			if (handlers.get(event) === listener) handlers.delete(event);
		},
		setExitCode() {},
	};
	let result: Promise<number> | undefined;
	try {
		const grid = join(dir, "sprite.grid");
		const output = join(dir, "sprite.png");
		await writeFile(grid, GRID_A);
		result = runWithWatch({
			enabled: true,
			paths: [grid],
			run: () =>
				runRender(
					grid,
					{ output, force: true, mkdir: true },
					false,
					memoryStreams(),
				),
			report: () => {},
			processRef,
		});
		const first = await waitFor(
			() => readFile(output).catch(() => undefined),
			10000,
		);
		expect(first.length).toBeGreaterThan(0);
		await writeFile(grid, GRID_B);
		const second = await waitFor(async () => {
			const bytes = await readFile(output).catch(() => undefined);
			return bytes !== undefined && !bytes.equals(first) ? bytes : undefined;
		}, 10000);
		expect(second.length).toBeGreaterThan(0);
		handlers.get("SIGINT")?.();
		expect(await result).toBe(0);
		result = undefined;
	} finally {
		handlers.get("SIGINT")?.();
		if (result !== undefined) {
			await Promise.race([
				result.catch(() => undefined),
				new Promise<void>((resolve) => {
					setTimeout(resolve, 500);
				}),
			]);
		}
		await rm(dir, { recursive: true, force: true });
	}
}, 15000);

/**
 * Directory roots (--pack, --vanilla, --dependency) must be watched
 * recursively: rewriting a texture below the root has to schedule a re-run.
 * This exercises the default node:fs factory, which the injectable cases
 * cannot cover.
 */
test("real --watch smoke: a directory root notices nested file edits", async () => {
	const dir = await mkdtemp(join(tmpdir(), "mc-asset-watch-dir-"));
	const handlers = new Map<string, () => void>();
	const processRef: WatchProcess = {
		on(event, listener) {
			handlers.set(event, listener);
		},
		removeListener(event, listener) {
			if (handlers.get(event) === listener) handlers.delete(event);
		},
		setExitCode() {},
	};
	let runs = 0;
	const scheduler = createWatchScheduler({
		run: () => {
			runs += 1;
			return 0;
		},
	});
	const session = startWatching({
		paths: [dir],
		scheduler,
		processRef,
	});
	try {
		const nested = join(dir, "assets", "deep", "texture.png");
		await mkdir(join(dir, "assets", "deep"), { recursive: true });
		await writeFile(nested, "a");
		await scheduler.start();
		expect(runs).toBe(1);
		await writeFile(nested, "b");
		await waitFor(() => (runs >= 2 ? true : undefined), 10000);
		expect(runs).toBeGreaterThanOrEqual(2);
	} finally {
		handlers.get("SIGINT")?.();
		session.close();
		await scheduler.idle();
		await rm(dir, { recursive: true, force: true });
	}
}, 15000);
