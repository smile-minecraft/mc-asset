import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runPack } from "../../src/cli/cmd-pack.ts";
import { runCliInProcess } from "../support/cli-runner.ts";

/**
 * Bun-only CLI wiring: `program.ts` carries the flag definitions, so the two
 * new subcommands are exercised through the real entry point here. The
 * engines themselves have shared Bun/Node cases under tests/pack/.
 */

async function withPack(body: (root: string) => Promise<void>): Promise<void> {
	const root = await mkdtemp(join(tmpdir(), "mc-asset-pack-migrate-cli-"));
	try {
		await body(root);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}

async function put(
	root: string,
	relative: string,
	text: string,
): Promise<void> {
	const path = join(root, ...relative.split("/"));
	await mkdir(join(path, ".."), { recursive: true });
	await writeFile(path, text, "utf8");
}

function resultOf(run: { stdout: Uint8Array }): Record<string, unknown> {
	return (JSON.parse(Buffer.from(run.stdout).toString("utf8")).result ??
		{}) as Record<string, unknown>;
}

test("pack migrate exposes --from-version, --to-version and --dry-run through the CLI", async () => {
	await withPack(async (root) => {
		await put(
			root,
			"pack.mcmeta",
			'{ "pack": { "description": "Old", "pack_format": 42 } }\n',
		);
		await put(
			root,
			"assets/demo/models/item/old.json",
			`{
  "parent": "minecraft:item/generated",
  "overrides": [{ "predicate": { "custom_model_data": 4 }, "model": "demo:item/variant" }]
}
`,
		);
		await put(
			root,
			"assets/demo/models/item/variant.json",
			'{ "parent": "minecraft:item/generated" }\n',
		);
		const before = await readFile(join(root, "pack.mcmeta"), "utf8");
		const dry = await runCliInProcess([
			"pack",
			"migrate",
			root,
			"--from-version",
			"1.21.3",
			"--to-version",
			"1.21.4",
			"--dry-run",
			"--json",
		]);
		expect(dry.code).toBe(0);
		const plan = resultOf(dry);
		expect(plan.mode).toBe("migrate");
		expect(plan.fromPackFormat).toBe("42.0");
		expect(plan.toPackFormat).toBe("46.0");
		expect(plan.dryRun).toBe(true);
		expect((plan.changes as unknown[]).length).toBeGreaterThan(0);
		expect(await readFile(join(root, "pack.mcmeta"), "utf8")).toBe(before);

		const applied = await runCliInProcess([
			"pack",
			"migrate",
			root,
			"--from-version",
			"1.21.3",
			"--to-version",
			"1.21.4",
			"--json",
		]);
		expect(applied.code).toBe(0);
		const report = resultOf(applied);
		expect((report.written as unknown[]).length).toBeGreaterThan(0);
		const definition = JSON.parse(
			await readFile(join(root, "assets/demo/items/old.json"), "utf8"),
		) as {
			model: {
				type: string;
				entries: Array<{
					threshold: number;
					model: { type: string; model: string };
				}>;
				fallback: { type: string; model: string };
			};
		};
		expect(definition.model.type).toBe("minecraft:range_dispatch");
		expect(definition.model.entries).toEqual([
			{
				threshold: 4,
				model: { type: "minecraft:model", model: "demo:item/variant" },
			},
		]);
		expect(definition.model.fallback).toEqual({
			type: "minecraft:model",
			model: "demo:item/old",
		});
	});
});

test("pack fix exposes category switches and requires a version for new metadata", async () => {
	await withPack(async (root) => {
		const noVersion = await runCliInProcess([
			"pack",
			"fix",
			root,
			"--metadata",
			"--dry-run",
			"--json",
		]);
		expect(noVersion.code).not.toBe(0);
		expect(Buffer.from(noVersion.stdout).toString("utf8")).toContain(
			"--minecraft-version",
		);
		expect(
			await readFile(join(root, "pack.mcmeta"), "utf8").catch(() => null),
		).toBeNull();

		const dry = await runCliInProcess([
			"pack",
			"fix",
			root,
			"--metadata",
			"--minecraft-version",
			"1.21.4",
			"--dry-run",
			"--json",
		]);
		expect(dry.code).toBe(0);
		const plan = resultOf(dry);
		expect(plan.mode).toBe("fix");
		expect(plan.categories).toEqual(["metadata"]);
		expect(plan.dryRun).toBe(true);
		expect((plan.changes as unknown[]).length).toBe(1);
		expect(
			await readFile(join(root, "pack.mcmeta"), "utf8").catch(() => null),
		).toBeNull();

		const applied = await runCliInProcess([
			"pack",
			"fix",
			root,
			"--metadata",
			"--minecraft-version",
			"1.21.4",
			"--json",
		]);
		expect(applied.code).toBe(0);
		const report = resultOf(applied);
		expect(report.categories).toEqual(["metadata"]);
		const text = await readFile(join(root, "pack.mcmeta"), "utf8");
		expect(text).toContain('"pack_format": 46');
		expect(text).not.toContain('"max_format"');
	});
});

test("unrecognised pack modes list migrate and fix in the error", async () => {
	const output: string[] = [];
	const code = await runPack("unknown", ".", {}, false, {
		stdout: {
			write(chunk: string | Uint8Array): boolean {
				output.push(String(chunk));
				return true;
			},
		},
		stderr: {
			write(chunk: string | Uint8Array): boolean {
				output.push(String(chunk));
				return true;
			},
		},
	});
	expect(code).not.toBe(0);
	expect(output.join("")).toContain("migrate");
	expect(output.join("")).toContain("fix");
});
