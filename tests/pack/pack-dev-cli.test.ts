import { expect, test } from "bun:test";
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
