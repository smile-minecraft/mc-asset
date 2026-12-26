/**
 * Shared cases for `mc-asset codegen` and the `codegen_asset` MCP tool. They
 * run under Bun and Node through the two entry files, so every assertion goes
 * through the small check adapter below and never a runner-specific API.
 */

import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { OutputStreams } from "../../src/cli/channels.ts";
import { runCli } from "../../src/cli/program.ts";
import {
	CODEGEN_TARGETS,
	extractPackAssetSymbols,
	generateCodegenFiles,
} from "../../src/codegen/index.ts";
import type { McpTextResult } from "../../src/mcp/handlers.ts";
import { handleCodegenAsset } from "../../src/mcp/handlers.ts";
import { MCP_TOOL_NAMES, TOOL_INPUT_SCHEMAS } from "../../src/mcp/schema.ts";
import { MCP_TOOLS } from "../../src/mcp/tools.ts";
import { MCP_TOOLSET_TOOLS } from "../../src/mcp/toolsets.ts";
import type { CaseCheck } from "./cli-cases.ts";

export interface CodegenCase {
	readonly name: string;
	run(check: CaseCheck): Promise<void> | void;
}

/** U+E001, the private-use glyph a bitmap font sheet usually maps. */
const PUA_GLYPH = String.fromCharCode(0xe001);

const LEGACY_MODEL = JSON.stringify({
	parent: "minecraft:item/handheld",
	overrides: [
		{ predicate: { custom_model_data: 1 }, model: "demo:item/ruby_sword_1" },
	],
});

const PLAIN_ITEM = JSON.stringify({
	model: { type: "minecraft:model", model: "demo:item/ruby" },
});

const SELECT_ITEM = JSON.stringify({
	model: {
		type: "minecraft:select",
		property: "custom_model_data",
		cases: [
			{ when: "charged", model: "demo:item/ruby_wand_charged" },
			{ when: 7, model: "demo:item/ruby_wand_7" },
		],
		fallback: "demo:item/ruby_wand",
	},
});

const FONT_SHEET = JSON.stringify({
	providers: [
		{
			type: "bitmap",
			file: "demo:font/ruby_sheet",
			ascent: 8,
			height: 9,
			chars: [`A${PUA_GLYPH}`],
		},
	],
});

const SOUNDS = JSON.stringify({
	"block.ruby.break": {
		subtitle: "subtitles.block.ruby.break",
		sounds: ["demo:block/ruby/break"],
	},
});

/** The pack every case reads: all four clauses, no findings. */
const PACK_FILES: ReadonlyArray<readonly [string, string]> = [
	[
		"pack.mcmeta",
		JSON.stringify({ pack: { pack_format: 46, description: "codegen" } }),
	],
	["assets/demo/models/item/ruby.json", LEGACY_MODEL],
	["assets/demo/items/ruby.json", PLAIN_ITEM],
	["assets/demo/items/wand.json", SELECT_ITEM],
	["assets/demo/font/icons.json", FONT_SHEET],
	["assets/demo/sounds.json", SOUNDS],
];

interface MemoryStream {
	data: Array<string | Uint8Array>;
	write(chunk: string | Uint8Array): void;
}

function memoryStream(): MemoryStream {
	return {
		data: [],
		write(chunk: string | Uint8Array): void {
			this.data.push(chunk);
		},
	};
}

function streamText(stream: MemoryStream): string {
	return stream.data
		.map((chunk) =>
			typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk),
		)
		.join("");
}

interface CliRun {
	readonly code: number;
	readonly stdout: string;
	readonly stderr: string;
	readonly body: {
		success?: unknown;
		result?: Record<string, unknown>;
		error?: { code?: unknown; message?: unknown };
	};
}

async function runCodegenCli(argv: readonly string[]): Promise<CliRun> {
	const stdout = memoryStream();
	const stderr = memoryStream();
	const streams: OutputStreams = { stdout, stderr };
	const saved = process.exitCode;
	let code = 0;
	try {
		process.exitCode = undefined;
		code = await runCli(["node", "mc-asset", ...argv], streams);
	} finally {
		process.exitCode = saved;
	}
	const out = streamText(stdout);
	const err = streamText(stderr);
	let body: CliRun["body"] = {};
	if (argv.includes("--json") && out.trim().length > 0) {
		body = JSON.parse(out) as CliRun["body"];
	}
	return { code, stdout: out, stderr: err, body };
}

/** Run one codegen command through the CLI and return its result object. */
async function codegenResult(
	check: CaseCheck,
	argv: readonly string[],
): Promise<Record<string, unknown>> {
	const run = await runCodegenCli(argv);
	check.equal(run.code, 0, `${run.stdout}${run.stderr}`);
	check.equal(run.body.success, true, run.stdout);
	const result = run.body.result;
	check.ok(result !== undefined, "success envelope without result");
	return result ?? {};
}

function mcpBody(result: McpTextResult): Record<string, unknown> {
	const block = result.content[0];
	if (block === undefined || block.type !== "text") {
		throw new Error("MCP result has no leading text block");
	}
	return JSON.parse(block.text) as Record<string, unknown>;
}

async function readGenerated(
	outDir: string,
	relativePath: string,
): Promise<string> {
	return readFile(join(outDir, ...relativePath.split("/")), "utf8");
}

async function tempDirs(): Promise<AsyncGenerator<string>> {
	const dir = await mkdtemp(join(tmpdir(), "mc-asset-codegen-"));
	return (async function* () {
		try {
			yield dir;
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	})();
}

/** Materialize the shared fixture pack under `root` and return its path. */
async function writePack(root: string): Promise<string> {
	for (const [relativePath, text] of PACK_FILES) {
		const full = join(root, ...relativePath.split("/"));
		await mkdir(dirname(full), { recursive: true });
		await writeFile(full, text, "utf8");
	}
	return root;
}

export const CODEGEN_CASES: CodegenCase[] = [
	{
		name: "cli default java run writes one constants file and reports it",
		run: async (check) => {
			for await (const dir of await tempDirs()) {
				const packDir = await writePack(join(dir, "pack"));
				const outDir = join(dir, "gen");
				const result = await codegenResult(check, [
					"codegen",
					packDir,
					"--target",
					"java",
					"--out",
					outDir,
					"--mkdir",
					"--json",
				]);
				check.equal(result.command, "codegen", "report command");
				check.equal(result.target, "java", "report target");
				check.equal(result.packageName, "mcasset.generated", "default package");
				check.equal(result.className, "PackAssets", "default class");
				check.equal(result.moduleName, null, "java has no module name");
				check.equal(result.fileCount, 1, "one generated file");
				check.deepEqual(
					result.files,
					[
						{
							relativePath: "mcasset/generated/PackAssets.java",
							bytes: result.totalBytes,
						},
					],
					"generated file entry",
				);
				check.equal(result.manifestPath, null, "no manifest beside the pack");
				const index = await extractPackAssetSymbols(packDir);
				check.deepEqual(
					result.symbols,
					index.counts,
					"report counts match the pack read",
				);
				const plan = generateCodegenFiles(index, { target: "java" });
				const expected = plan.files[0];
				check.ok(expected !== undefined, "plan has one file");
				const written = await readGenerated(
					outDir,
					"mcasset/generated/PackAssets.java",
				);
				check.equal(
					written,
					expected?.content ?? "",
					"written bytes match the emitter",
				);
				check.ok(
					written.includes("package mcasset.generated;"),
					"java package declaration",
				);
			}
		},
	},
	{
		name: "naming options shape each target and repeated runs are byte identical",
		run: async (check) => {
			for await (const dir of await tempDirs()) {
				const packDir = await writePack(join(dir, "pack"));
				const runs = [
					{
						argv: [
							"--target",
							"java",
							"--package",
							"com.example.pack",
							"--class-name",
							"PackIds",
						],
						path: "com/example/pack/PackIds.java",
						packageName: "com.example.pack",
						className: "PackIds",
						moduleName: null,
					},
					{
						argv: [
							"--target",
							"kotlin",
							"--package",
							"com.example.pack",
							"--class-name",
							"PackIds",
						],
						path: "com/example/pack/PackIds.kt",
						packageName: "com.example.pack",
						className: "PackIds",
						moduleName: null,
					},
					{
						argv: ["--target", "rust", "--module", "pack_assets"],
						path: "pack_assets.rs",
						packageName: null,
						className: null,
						moduleName: "pack_assets",
					},
				];
				for (const [index, run] of runs.entries()) {
					const outDir = join(dir, `gen-${index}`);
					const result = await codegenResult(check, [
						"codegen",
						packDir,
						"--out",
						outDir,
						...run.argv,
						"--mkdir",
						"--json",
					]);
					check.equal(result.packageName, run.packageName, "package name");
					check.equal(result.className, run.className, "class name");
					check.equal(result.moduleName, run.moduleName, "module name");
					check.deepEqual(
						result.files,
						[
							{
								relativePath: run.path,
								bytes: result.totalBytes,
							},
						],
						"generated path",
					);
					const first = await readGenerated(outDir, run.path);
					const again = join(dir, `gen-${index}-again`);
					const repeat = await codegenResult(check, [
						"codegen",
						packDir,
						"--out",
						again,
						...run.argv,
						"--mkdir",
						"--json",
					]);
					check.equal(
						repeat.totalBytes,
						result.totalBytes,
						"repeated run byte count",
					);
					check.equal(
						await readGenerated(again, run.path),
						first,
						"repeated run bytes",
					);
				}
			}
		},
	},
	{
		name: "an occupied output is refused until --force replaces it",
		run: async (check) => {
			for await (const dir of await tempDirs()) {
				const packDir = await writePack(join(dir, "pack"));
				const outDir = join(dir, "gen");
				await codegenResult(check, [
					"codegen",
					packDir,
					"--target",
					"java",
					"--out",
					outDir,
					"--mkdir",
					"--json",
				]);
				const refused = await runCodegenCli([
					"codegen",
					packDir,
					"--target",
					"java",
					"--out",
					outDir,
					"--json",
				]);
				check.equal(refused.code, 4, "OUTPUT_EXISTS exit code");
				check.equal(refused.body.success, false, "refusal envelope");
				check.equal(
					refused.body.error?.code,
					"OUTPUT_EXISTS",
					"refusal error code",
				);
				const forced = await codegenResult(check, [
					"codegen",
					packDir,
					"--target",
					"java",
					"--out",
					outDir,
					"--force",
					"--mkdir",
					"--json",
				]);
				check.equal(forced.fileCount, 1, "forced run writes the file");
			}
		},
	},
	{
		name: "a missing parent directory is refused without --mkdir",
		run: async (check) => {
			for await (const dir of await tempDirs()) {
				const packDir = await writePack(join(dir, "pack"));
				const outDir = join(dir, "nested", "gen");
				const refused = await runCodegenCli([
					"codegen",
					packDir,
					"--target",
					"rust",
					"--out",
					outDir,
					"--json",
				]);
				check.equal(refused.code, 4, "FILESYSTEM_ERROR exit code");
				check.equal(
					refused.body.error?.code,
					"FILESYSTEM_ERROR",
					"refusal error code",
				);
				const created = await codegenResult(check, [
					"codegen",
					packDir,
					"--target",
					"rust",
					"--out",
					outDir,
					"--mkdir",
					"--json",
				]);
				check.equal(created.fileCount, 1, "mkdir run writes the file");
				check.equal(
					await readGenerated(outDir, "mc_assets.rs"),
					await readGenerated(outDir, "mc_assets.rs"),
					"rust module file exists",
				);
			}
		},
	},
	{
		name: "manifest.json is reported from the pack root or the directory beside it",
		run: async (check) => {
			for await (const dir of await tempDirs()) {
				const packDir = await writePack(join(dir, "pack"));
				const missing = await codegenResult(check, [
					"codegen",
					packDir,
					"--target",
					"java",
					"--out",
					join(dir, "gen-a"),
					"--mkdir",
					"--json",
				]);
				check.equal(missing.manifestPath, null, "no manifest anywhere");
				const beside = join(dir, "manifest.json");
				await writeFile(beside, "{}", "utf8");
				const fromBeside = await codegenResult(check, [
					"codegen",
					packDir,
					"--target",
					"java",
					"--out",
					join(dir, "gen-b"),
					"--mkdir",
					"--json",
				]);
				check.equal(
					fromBeside.manifestPath,
					beside,
					"manifest beside the pack",
				);
				const inside = join(packDir, "manifest.json");
				await writeFile(inside, "{}", "utf8");
				const fromRoot = await codegenResult(check, [
					"codegen",
					packDir,
					"--target",
					"java",
					"--out",
					join(dir, "gen-c"),
					"--mkdir",
					"--json",
				]);
				check.equal(fromRoot.manifestPath, inside, "manifest inside the pack");
			}
		},
	},
	{
		name: "unknown targets, missing flags, and absent roots are refused",
		run: async (check) => {
			for await (const dir of await tempDirs()) {
				const packDir = await writePack(join(dir, "pack"));
				const unknown = await runCodegenCli([
					"codegen",
					packDir,
					"--target",
					"python",
					"--out",
					join(dir, "gen"),
					"--json",
				]);
				check.equal(unknown.code, 2, "unknown target exit code");
				check.equal(
					unknown.body.error?.code,
					"INVALID_ARGUMENT",
					"unknown target code",
				);
				const noTarget = await runCodegenCli([
					"codegen",
					packDir,
					"--out",
					join(dir, "gen"),
					"--json",
				]);
				check.equal(noTarget.code, 2, "missing --target exit code");
				check.equal(
					noTarget.body.error?.code,
					"INVALID_ARGUMENT",
					"missing --target code",
				);
				const noOut = await runCodegenCli([
					"codegen",
					packDir,
					"--target",
					"java",
					"--json",
				]);
				check.equal(noOut.code, 2, "missing --out exit code");
				check.equal(
					noOut.body.error?.code,
					"INVALID_ARGUMENT",
					"missing --out code",
				);
				const absent = await runCodegenCli([
					"codegen",
					join(dir, "nope"),
					"--target",
					"java",
					"--out",
					join(dir, "gen"),
					"--json",
				]);
				check.equal(absent.code, 4, "absent pack root exit code");
				check.equal(
					absent.body.error?.code,
					"FILESYSTEM_ERROR",
					"absent pack root code",
				);
			}
		},
	},
	{
		name: "human output names the target, the files, and the manifest",
		run: async (check) => {
			for await (const dir of await tempDirs()) {
				const packDir = await writePack(join(dir, "pack"));
				const manifestPath = join(dir, "manifest.json");
				await writeFile(manifestPath, "{}", "utf8");
				const run = await runCodegenCli([
					"codegen",
					packDir,
					"--target",
					"kotlin",
					"--out",
					join(dir, "gen"),
					"--mkdir",
				]);
				check.equal(run.code, 0, run.stdout + run.stderr);
				check.equal(run.stderr, "", "no diagnostics on success");
				check.ok(
					run.stdout.includes("ok codegen target=kotlin"),
					"summary line names the target",
				);
				check.ok(
					run.stdout.includes("file=mcasset/generated/PackAssets.kt"),
					"summary line lists the file",
				);
				check.ok(
					run.stdout.includes(`manifest=${manifestPath}`),
					"summary line reports the manifest",
				);
			}
		},
	},
	{
		name: "mcp surface gains codegen_asset and keeps the other thirty-one tools",
		run: (check) => {
			check.equal(MCP_TOOL_NAMES.length, 32, "tool count");
			check.equal(
				MCP_TOOL_NAMES[MCP_TOOL_NAMES.length - 1],
				"codegen_asset",
				"codegen_asset is appended last",
			);
			check.ok(
				(MCP_TOOLSET_TOOLS.pack as readonly string[]).includes("codegen_asset"),
				"codegen_asset joins the pack toolset",
			);
			const tool = MCP_TOOLS.find((item) => item.name === "codegen_asset");
			check.ok(tool !== undefined, "codegen_asset definition present");
			for (const word of ["java", "kotlin", "rust"]) {
				check.ok(
					(tool?.description ?? "").includes(word),
					`description names ${word}`,
				);
			}
			const schema = TOOL_INPUT_SCHEMAS.codegen_asset;
			for (const required of ["packDir", "target", "outputDir"]) {
				check.ok(required in schema, `schema has ${required}`);
			}
			check.equal(
				schema.target.parse("java"),
				"java",
				"target enum accepts java",
			);
			check.equal(
				schema.target.parse("kotlin"),
				"kotlin",
				"target enum accepts kotlin",
			);
			check.equal(
				schema.target.parse("rust"),
				"rust",
				"target enum accepts rust",
			);
			check.equal(CODEGEN_TARGETS.length, 3, "three code generation targets");
		},
	},
	{
		name: "mcp codegen_asset writes the same bytes as the CLI",
		run: async (check) => {
			for await (const dir of await tempDirs()) {
				const packDir = await writePack(join(dir, "pack"));
				const cliOut = join(dir, "cli");
				const cli = await codegenResult(check, [
					"codegen",
					packDir,
					"--target",
					"rust",
					"--out",
					cliOut,
					"--module",
					"pack_ids",
					"--mkdir",
					"--json",
				]);
				const mcpOut = join(dir, "mcp");
				const result = await handleCodegenAsset({
					packDir,
					target: "rust",
					outputDir: mcpOut,
					moduleName: "pack_ids",
					force: false,
					mkdir: true,
				});
				check.ok(result.isError !== true, JSON.stringify(result.content));
				const body = mcpBody(result);
				check.equal(body.command, "codegen", "report command");
				check.equal(body.moduleName, "pack_ids", "report module");
				check.equal(body.fileCount, cli.fileCount, "same file count");
				check.deepEqual(body.files, cli.files, "same generated file entries");
				check.equal(body.totalBytes, cli.totalBytes, "same byte count");
				check.equal(
					await readGenerated(mcpOut, "pack_ids.rs"),
					await readGenerated(cliOut, "pack_ids.rs"),
					"identical generated bytes",
				);
			}
		},
	},
	{
		name: "mcp codegen_asset refuses an occupied target without force",
		run: async (check) => {
			for await (const dir of await tempDirs()) {
				const packDir = await writePack(join(dir, "pack"));
				const outputDir = join(dir, "gen");
				const first = await handleCodegenAsset({
					packDir,
					target: "java",
					outputDir,
					force: false,
					mkdir: true,
				});
				check.ok(first.isError !== true, JSON.stringify(first.content));
				const again = await handleCodegenAsset({
					packDir,
					target: "java",
					outputDir,
					force: false,
					mkdir: true,
				});
				check.equal(again.isError, true, "second write is refused");
				check.equal(mcpBody(again).code, "OUTPUT_EXISTS", "refusal code");
				const forced = await handleCodegenAsset({
					packDir,
					target: "java",
					outputDir,
					force: true,
					mkdir: true,
				});
				check.ok(forced.isError !== true, "force replaces the file");
				const absent = await handleCodegenAsset({
					packDir: join(dir, "nope"),
					target: "java",
					outputDir: join(dir, "gen-2"),
					force: false,
					mkdir: true,
				});
				check.equal(absent.isError, true, "absent pack root is refused");
				check.equal(
					mcpBody(absent).code,
					"FILESYSTEM_ERROR",
					"absent root code",
				);
			}
		},
	},
];
