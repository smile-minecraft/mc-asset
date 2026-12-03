import { expect, test } from "bun:test";
import type { OutputStreams } from "../../src/cli/channels.ts";
import { runPack } from "../../src/cli/cmd-pack.ts";
import { runCliInProcess } from "../support/cli-runner.ts";

/**
 * Bun-only flag wiring: `src/cli/program.ts` imports package.json through a
 * JSON import attribute, so the commander graph loads under Bun. The engine
 * itself is covered by the shared `pack-dev-cases.ts` under both runtimes.
 */

test("pack --help lists the dev subcommand", async () => {
	const run = await runCliInProcess(["pack", "--help"]);
	const text = new TextDecoder().decode(run.stdout);
	expect(run.code).toBe(0);
	expect(text).toContain("dev");
});

test("pack dev --help documents --project, --recipe, and --sync-to", async () => {
	const run = await runCliInProcess(["pack", "dev", "--help"]);
	const text = new TextDecoder().decode(run.stdout);
	expect(run.code).toBe(0);
	expect(text).toContain("--project <file>");
	expect(text).toContain("--recipe <file>");
	expect(text).toContain("--sync-to <dir>");
});

test("pack dev refuses a positional project together with --project", async () => {
	const run = await runCliInProcess([
		"pack",
		"dev",
		"./one",
		"--project",
		"./two",
	]);
	expect(run.code).toBe(2);
	expect(new TextDecoder().decode(run.stdout) + run.stderr).toContain(
		"ARGUMENT_CONFLICT",
	);
});

test("pack build refuses a positional project together with --project", async () => {
	let output = "";
	const sink = {
		write(chunk: string | Uint8Array) {
			output += new TextDecoder().decode(
				typeof chunk === "string" ? new TextEncoder().encode(chunk) : chunk,
			);
			return true;
		},
	};
	const streams: OutputStreams = {
		stdout: sink,
		stderr: sink,
	};
	const code = await runPack(
		"build",
		"./one",
		{ project: "./two" },
		false,
		streams,
	);
	expect(code).toBe(2);
	expect(output).toContain("ARGUMENT_CONFLICT");
});
