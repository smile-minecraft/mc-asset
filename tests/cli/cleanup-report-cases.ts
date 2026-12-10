import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OutputStreams } from "../../src/cli/channels.ts";
import { runCleanup } from "../../src/cli/cmd-cleanup.ts";
import { CLEANUP_CLASSES } from "../../src/core/cleanup.ts";
import { runCliInProcess } from "../support/cli-runner.ts";

const PNG_INPUT = join("tests", "cli", "fixtures", "px-8x8.png");

function captureStreams(): {
	streams: OutputStreams;
	stdoutText: () => string;
	stderrText: () => string;
} {
	const out: Buffer[] = [];
	const err: Buffer[] = [];
	return {
		streams: {
			stdout: {
				write: (chunk) => {
					out.push(Buffer.from(chunk as Uint8Array));
				},
			},
			stderr: {
				write: (chunk) => {
					err.push(Buffer.from(chunk as Uint8Array));
				},
			},
		},
		stdoutText: () => Buffer.concat(out).toString("utf-8"),
		stderrText: () => Buffer.concat(err).toString("utf-8"),
	};
}

function combined(capture: ReturnType<typeof captureStreams>): string {
	return capture.stdoutText() + capture.stderrText();
}

function zeroCounts(): Record<string, number> {
	const counts: Record<string, number> = {};
	for (const name of CLEANUP_CLASSES) {
		counts[name] = 0;
	}
	return counts;
}

function assertCountShape(value: unknown, label: string): void {
	assert.equal(typeof value, "object", label + " must be an object");
	assert.notEqual(value, null, label + " must not be null");
	const record = value as Record<string, unknown>;
	assert.deepEqual(
		Object.keys(record).sort(),
		[...CLEANUP_CLASSES].sort(),
		label + " must key every cleanup class",
	);
	for (const name of CLEANUP_CLASSES) {
		assert.equal(
			typeof record[name],
			"number",
			label + "." + name + " must be a number",
		);
		assert.ok(
			Number.isInteger(record[name] as number),
			label + "." + name + " must be an integer",
		);
		assert.ok(
			(record[name] as number) >= 0,
			label + "." + name + " must be non-negative",
		);
	}
}

const conflictFlags: { name: string; options: Record<string, unknown> }[] = [
	{ name: "--fix", options: { fix: "outlier" } },
	{ name: "--output", options: { output: "out.png" } },
	{ name: "--stdout", options: { stdout: true } },
	{ name: "--source", options: { source: "out.mcpx" } },
	{ name: "--in-place", options: { inPlace: true } },
	{ name: "--force", options: { force: true } },
	{ name: "--mkdir", options: { mkdir: true } },
];

export const cleanupReportCliCases = [
	{
		name: "cleanup --report --json reports detected and fixed without writing files",
		async run() {
			const dir = await mkdtemp(join(tmpdir(), "mc-asset-cleanup-report-"));
			try {
				const input = join(dir, "input.png");
				await writeFile(input, await readFile(PNG_INPUT));
				const before = (await readdir(dir)).sort();
				const result = await runCliInProcess([
					"cleanup",
					input,
					"--report",
					"--json",
				]);
				assert.equal(
					result.code,
					0,
					Buffer.from(result.stdout).toString("utf-8") + result.stderr,
				);
				const envelope = JSON.parse(
					Buffer.from(result.stdout).toString("utf-8"),
				) as {
					success: boolean;
					result: {
						command: string;
						detected: Record<string, number>;
						fixed: Record<string, number>;
						modifiedPixels: number;
						output?: string;
						source?: string;
						stdout?: boolean;
					};
				};
				assert.equal(envelope.success, true);
				assert.equal(envelope.result.command, "cleanup");
				assertCountShape(envelope.result.detected, "detected");
				assertCountShape(envelope.result.fixed, "fixed");
				assert.deepEqual(envelope.result.fixed, zeroCounts());
				assert.equal(envelope.result.modifiedPixels, 0);
				assert.equal(envelope.result.output, undefined);
				assert.equal(envelope.result.source, undefined);
				assert.equal(envelope.result.stdout, undefined);
				assert.deepEqual((await readdir(dir)).sort(), before);
			} finally {
				await rm(dir, { recursive: true, force: true });
			}
		},
	},
	{
		name: "cleanup --report prints a human detected and fixed report without writing files",
		async run() {
			const dir = await mkdtemp(join(tmpdir(), "mc-asset-cleanup-report-"));
			try {
				const input = join(dir, "input.png");
				await writeFile(input, await readFile(PNG_INPUT));
				const before = (await readdir(dir)).sort();
				const result = await runCliInProcess(["cleanup", input, "--report"]);
				assert.equal(result.code, 0, result.stderr);
				const text =
					Buffer.from(result.stdout).toString("utf-8") + result.stderr;
				assert.match(text, /ok cleanup report/);
				assert.match(text, /detected=\d+/);
				assert.match(text, /fixed=\d+/);
				for (const name of CLEANUP_CLASSES) {
					assert.match(text, new RegExp(name + " detected=\\d+ fixed=\\d+"));
				}
				assert.deepEqual((await readdir(dir)).sort(), before);
			} finally {
				await rm(dir, { recursive: true, force: true });
			}
		},
	},
	{
		name: "cleanup without --report still requires an output target",
		async run() {
			const result = await runCliInProcess(["cleanup", PNG_INPUT]);
			assert.equal(result.code, 2);
			const text = Buffer.from(result.stdout).toString("utf-8") + result.stderr;
			assert.ok(text.includes("OUTPUT_REQUIRED"), text);
		},
	},
	...conflictFlags.map((flag) => ({
		name: "cleanup --report rejects " + flag.name + " with ARGUMENT_CONFLICT",
		async run() {
			const capture = captureStreams();
			const code = await runCleanup(
				PNG_INPUT,
				{ report: true, ...(flag.options as object) },
				true,
				capture.streams,
			);
			assert.equal(code, 2);
			const text = combined(capture);
			assert.ok(text.includes("ARGUMENT_CONFLICT"), text);
			assert.ok(text.includes(flag.name), text);
		},
	})),
	{
		name: "cleanup --report rejects --fix through the full CLI parser",
		async run() {
			const result = await runCliInProcess([
				"cleanup",
				PNG_INPUT,
				"--report",
				"--fix",
				"outlier",
				"--json",
			]);
			assert.equal(result.code, 2);
			const text = Buffer.from(result.stdout).toString("utf-8") + result.stderr;
			assert.ok(text.includes("ARGUMENT_CONFLICT"), text);
		},
	},
];
