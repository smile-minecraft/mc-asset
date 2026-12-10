import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { OutputStreams } from "../../src/cli/channels.ts";
import {
	BUNDLED_SKILLS,
	installSkills,
	planSkillsInstall,
	resolveBundledSkillsRoot,
	runSkillsInstall,
	SKILLS_INSTALL_TARGETS,
	SKILLS_SCOPES,
} from "../../src/cli/cmd-skills.ts";
import { exitCodeForMcAssetError } from "../../src/cli/exit.ts";
import { buildProgram, runCli } from "../../src/cli/program.ts";
import { McAssetError } from "../../src/core/errors.ts";
import type { CaseCheck } from "./cli-cases.ts";

export interface SkillsInstallCase {
	name: string;
	run(check: CaseCheck): void | Promise<void>;
}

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

function memoryStreams(): {
	streams: OutputStreams;
	stdout: MemoryStream;
	stderr: MemoryStream;
} {
	const stdout = memoryStream();
	const stderr = memoryStream();
	return { streams: { stdout, stderr }, stdout, stderr };
}

function streamText(stream: MemoryStream): string {
	return stream.data
		.map((chunk) =>
			typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk),
		)
		.join("");
}

interface ParsedEnvelope {
	success?: unknown;
	result?: Record<string, unknown>;
	error?: {
		code?: unknown;
		message?: unknown;
		details?: Record<string, unknown>;
	};
}

function parseEnvelope(text: string): ParsedEnvelope {
	return JSON.parse(text) as ParsedEnvelope;
}

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "..", "..");
const SOURCE_SKILLS = resolveBundledSkillsRoot();

function makeTempDir(): string {
	return mkdtempSync(join(tmpdir(), "mc-asset-skills-"));
}

async function listFilesRecursive(dir: string): Promise<string[]> {
	const out: string[] = [];
	for (const entry of await readdir(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) {
			out.push(...(await listFilesRecursive(full)));
		} else if (entry.isFile()) {
			out.push(full);
		}
	}
	return out.sort();
}

function relativeFiles(base: string, files: string[]): string[] {
	return files.map((file) => file.slice(base.length + 1)).sort();
}

async function sourceSkillFiles(): Promise<string[]> {
	const files: string[] = [];
	for (const skill of BUNDLED_SKILLS) {
		const root = join(SOURCE_SKILLS, skill);
		for (const file of await listFilesRecursive(root)) {
			if (file.endsWith(".DS_Store")) continue;
			files.push(`${skill}/${file.slice(root.length + 1)}`);
		}
	}
	return files.sort();
}

async function* tempDirs(check: CaseCheck): AsyncGenerator<string> {
	const dir = makeTempDir();
	try {
		yield dir;
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
	void check;
}

function targetDirOf(base: string, target: string): string {
	const rel: Record<string, string> = {
		claude: ".claude/skills",
		agents: ".agents/skills",
		agent: ".agent/skills",
		opencode: ".opencode/skills",
		gemini: ".gemini/skills",
	};
	return join(base, rel[target] ?? target);
}

export const SKILLS_INSTALL_CASES: SkillsInstallCase[] = [
	{
		name: "bundled skills constants and source payload resolve from the module location",
		run: (check) => {
			check.deepEqual(
				[...BUNDLED_SKILLS],
				["mc-asset", "minecraft-pixel-art"],
				"bundled skill names",
			);
			check.deepEqual(
				[...SKILLS_INSTALL_TARGETS],
				["claude", "agents", "agent", "opencode", "gemini", "all"],
				"target names",
			);
			check.deepEqual([...SKILLS_SCOPES], ["project", "user"], "scope names");
			check.equal(
				SOURCE_SKILLS,
				join(REPO_ROOT, "skills"),
				"source payload is the checkout skills directory",
			);
			for (const skill of BUNDLED_SKILLS) {
				check.ok(
					existsSync(join(SOURCE_SKILLS, skill, "SKILL.md")),
					`${String(skill)} ships SKILL.md`,
				);
			}
		},
	},
	{
		name: "plan expands all and resolves project and user bases",
		run: async (check) => {
			for await (const dir of tempDirs(check)) {
				const all = planSkillsInstall({ target: "all", dir });
				check.equal(all.scope, "project", "default scope is project");
				check.deepEqual(
					all.targets,
					["claude", "agents", "agent", "opencode", "gemini"],
					"all expands to the five targets",
				);
				check.equal(all.baseDir, resolve(dir), "project base follows --dir");
				const user = planSkillsInstall({
					target: "claude",
					scope: "user",
					homeDir: dir,
				});
				check.equal(user.scope, "user", "user scope kept");
				check.equal(
					user.baseDir,
					resolve(dir),
					"user base follows the injected home directory",
				);
			}
		},
	},
	{
		name: "single target installs both skills with identical payloads",
		run: async (check) => {
			for await (const dir of tempDirs(check)) {
				const result = await installSkills({ target: "claude", dir });
				check.equal(result.scope, "project", "result scope");
				check.deepEqual(result.targets, ["claude"], "result targets");
				check.deepEqual(
					result.skills,
					["mc-asset", "minecraft-pixel-art"],
					"result skills",
				);
				const expected = [
					join(dir, ".claude", "skills", "mc-asset"),
					join(dir, ".claude", "skills", "minecraft-pixel-art"),
				];
				check.deepEqual(result.installed, expected, "installed paths");
				const want = await sourceSkillFiles();
				for (const skill of BUNDLED_SKILLS) {
					const installedRoot = join(dir, ".claude", "skills", String(skill));
					check.ok(
						existsSync(join(installedRoot, "SKILL.md")),
						`${String(skill)} SKILL.md installed`,
					);
					const sourceBytes = readFileSync(
						join(SOURCE_SKILLS, String(skill), "SKILL.md"),
					);
					const installedBytes = readFileSync(join(installedRoot, "SKILL.md"));
					check.ok(
						Buffer.compare(sourceBytes, installedBytes) === 0,
						`${String(skill)} SKILL.md bytes match the payload`,
					);
					const installedFiles = (await listFilesRecursive(installedRoot))
						.map(
							(file) =>
								`${String(skill)}/${file.slice(installedRoot.length + 1)}`,
						)
						.sort();
					check.deepEqual(
						installedFiles,
						want.filter((entry) => entry.startsWith(`${String(skill)}/`)),
						`${String(skill)} tree matches the payload`,
					);
				}
			}
		},
	},
	{
		name: "all target installs into the five agent directories",
		run: async (check) => {
			for await (const dir of tempDirs(check)) {
				const result = await installSkills({ target: "all", dir });
				check.equal(result.installed.length, 10, "ten skill directories");
				for (const target of [
					"claude",
					"agents",
					"agent",
					"opencode",
					"gemini",
				]) {
					const root = targetDirOf(dir, target);
					for (const skill of BUNDLED_SKILLS) {
						check.ok(
							existsSync(join(root, String(skill), "SKILL.md")),
							`${target}/${String(skill)} installed`,
						);
					}
				}
			}
		},
	},
	{
		name: "existing destinations refuse with OUTPUT_EXISTS and keep user files intact",
		run: async (check) => {
			for await (const dir of tempDirs(check)) {
				const first = await installSkills({ target: "claude", dir });
				check.equal(
					first.installed.length,
					2,
					"first install writes both skills",
				);
				const marker = join(dir, ".claude", "skills", "mc-asset", "KEEP.txt");
				await writeFile(marker, "keep me\n", "utf-8");

				let caught: unknown;
				try {
					await installSkills({ target: "claude", dir });
				} catch (error) {
					caught = error;
				}
				check.ok(caught instanceof McAssetError, "throws McAssetError");
				if (!(caught instanceof McAssetError)) continue;
				check.equal(caught.code, "OUTPUT_EXISTS", "refusal code");
				check.equal(
					exitCodeForMcAssetError(caught),
					4,
					"OUTPUT_EXISTS exit code",
				);
				const details = caught.details as { conflicts?: unknown } | undefined;
				check.ok(
					Array.isArray(details?.conflicts),
					"details list the conflicts",
				);
				check.ok(
					existsSync(marker) && readFileSync(marker, "utf-8") === "keep me\n",
					"existing user file is untouched",
				);

				// A partial conflict (one target present) must not write the rest.
				const other = makeTempDir();
				try {
					await mkdir(join(other, ".agents", "skills", "mc-asset"), {
						recursive: true,
					});
					await writeFile(
						join(other, ".agents", "skills", "mc-asset", "KEEP.txt"),
						"keep me\n",
						"utf-8",
					);
					let partial: unknown;
					try {
						await installSkills({ target: "all", dir: other });
					} catch (error) {
						partial = error;
					}
					check.ok(
						partial instanceof McAssetError && partial.code === "OUTPUT_EXISTS",
						"partial conflict refuses the whole install",
					);
					check.ok(
						!existsSync(join(other, ".claude", "skills", "mc-asset")),
						"no partial writes for all",
					);
					check.ok(
						existsSync(
							join(other, ".agents", "skills", "mc-asset", "KEEP.txt"),
						),
						"pre-existing directory untouched",
					);
				} finally {
					rmSync(other, { recursive: true, force: true });
				}
			}
		},
	},
	{
		name: "force replaces existing skill directories completely",
		run: async (check) => {
			for await (const dir of tempDirs(check)) {
				await installSkills({ target: "agents", dir });
				const marker = join(dir, ".agents", "skills", "mc-asset", "KEEP.txt");
				await writeFile(marker, "keep me\n", "utf-8");
				const result = await installSkills({
					target: "agents",
					dir,
					force: true,
				});
				check.equal(result.installed.length, 2, "force reinstalls both skills");
				check.ok(!existsSync(marker), "stale marker removed by force");
				check.ok(
					existsSync(join(dir, ".agents", "skills", "mc-asset", "SKILL.md")),
					"payload restored by force",
				);
			}
		},
	},
	{
		name: "user scope installs under the injected home directory",
		run: async (check) => {
			for await (const dir of tempDirs(check)) {
				const project = makeTempDir();
				try {
					const result = await installSkills({
						target: "gemini",
						scope: "user",
						homeDir: dir,
						dir: project,
					});
					check.equal(result.scope, "user", "result scope is user");
					check.equal(
						result.baseDir,
						resolve(dir),
						"user base is the home directory",
					);
					check.ok(
						existsSync(join(dir, ".gemini", "skills", "mc-asset", "SKILL.md")),
						"installed under home",
					);
					check.ok(
						!existsSync(
							join(project, ".gemini", "skills", "mc-asset", "SKILL.md"),
						),
						"nothing written under the project dir",
					);
				} finally {
					rmSync(project, { recursive: true, force: true });
				}
			}
		},
	},
	{
		name: "invalid target and scope raise INVALID_ARGUMENT with exit code 2",
		run: (check) => {
			const plans: Array<{ options: Parameters<typeof planSkillsInstall>[0] }> =
				[
					{ options: { target: "cursor" } },
					{ options: { target: "" } },
					{ options: {} },
					{ options: { target: "claude", scope: "global" } },
				];
			for (const { options } of plans) {
				let caught: unknown;
				try {
					planSkillsInstall(options);
				} catch (error) {
					caught = error;
				}
				check.ok(caught instanceof McAssetError, "throws McAssetError");
				if (!(caught instanceof McAssetError)) continue;
				check.equal(caught.code, "INVALID_ARGUMENT", "invalid invocation code");
				check.equal(
					exitCodeForMcAssetError(caught),
					2,
					"invalid invocation exit",
				);
			}
		},
	},
	{
		name: "json runner wraps the report and human runner lists installed paths",
		run: async (check) => {
			for await (const dir of tempDirs(check)) {
				const json = memoryStreams();
				const jsonCode = await runSkillsInstall(
					{ target: "opencode", dir },
					true,
					json.streams,
				);
				check.equal(jsonCode, 0, "json success exit");
				check.equal(streamText(json.stderr), "", "envelope stays on stdout");
				const envelope = parseEnvelope(streamText(json.stdout));
				check.equal(envelope.success, true, "success envelope");
				check.equal(envelope.result?.scope, "project", "scope in result");
				check.deepEqual(
					envelope.result?.targets,
					["opencode"],
					"targets in result",
				);
				check.deepEqual(
					envelope.result?.skills,
					["mc-asset", "minecraft-pixel-art"],
					"skills in result",
				);
				check.deepEqual(
					envelope.result?.installed,
					[
						join(dir, ".opencode", "skills", "mc-asset"),
						join(dir, ".opencode", "skills", "minecraft-pixel-art"),
					],
					"installed paths in result",
				);

				const human = memoryStreams();
				const humanCode = await runSkillsInstall(
					{ target: "agent", dir },
					false,
					human.streams,
				);
				check.equal(humanCode, 0, "human success exit");
				check.ok(
					streamText(human.stdout).includes(
						join(dir, ".agent", "skills", "mc-asset"),
					),
					"human output lists installed paths",
				);
				check.ok(
					streamText(human.stdout).includes("Installed 2 skills"),
					"human output summarizes the install",
				);
			}
		},
	},
	{
		name: "runner maps OUTPUT_EXISTS and INVALID_ARGUMENT to envelopes and exit codes",
		run: async (check) => {
			for await (const dir of tempDirs(check)) {
				await installSkills({ target: "claude", dir });
				const conflict = memoryStreams();
				const conflictCode = await runSkillsInstall(
					{ target: "claude", dir },
					true,
					conflict.streams,
				);
				check.equal(conflictCode, 4, "conflict exit");
				const conflictEnvelope = parseEnvelope(streamText(conflict.stdout));
				check.equal(conflictEnvelope.success, false, "conflict envelope");
				check.equal(
					conflictEnvelope.error?.code,
					"OUTPUT_EXISTS",
					"conflict code",
				);
				check.ok(
					Array.isArray(conflictEnvelope.error?.details?.conflicts),
					"conflicts listed in error details",
				);

				const invalid = memoryStreams();
				const invalidCode = await runSkillsInstall(
					{ target: "nope", dir },
					true,
					invalid.streams,
				);
				check.equal(invalidCode, 2, "invalid exit");
				const invalidEnvelope = parseEnvelope(streamText(invalid.stdout));
				check.equal(invalidEnvelope.success, false, "invalid envelope");
				check.equal(
					invalidEnvelope.error?.code,
					"INVALID_ARGUMENT",
					"invalid code",
				);
			}
		},
	},
	{
		name: "install skips DS_Store entries from a custom source payload",
		run: async (check) => {
			for await (const _dir of tempDirs(check)) {
				const source = makeTempDir();
				const destParent = makeTempDir();
				try {
					for (const skill of BUNDLED_SKILLS) {
						await mkdir(join(source, String(skill)), { recursive: true });
						await writeFile(
							join(source, String(skill), "SKILL.md"),
							`# ${String(skill)}\n`,
							"utf-8",
						);
						await writeFile(
							join(source, String(skill), ".DS_Store"),
							"junk",
							"utf-8",
						);
						await mkdir(join(source, String(skill), "references"), {
							recursive: true,
						});
						await writeFile(
							join(source, String(skill), "references", ".DS_Store"),
							"junk",
							"utf-8",
						);
						await writeFile(
							join(source, String(skill), "references", "note.md"),
							"note\n",
							"utf-8",
						);
					}
					const result = await installSkills({
						target: "claude",
						dir: destParent,
						sourceRoot: source,
					});
					check.equal(result.installed.length, 2, "custom payload installed");
					for (const skill of BUNDLED_SKILLS) {
						const root = join(destParent, ".claude", "skills", String(skill));
						const files = relativeFiles(root, await listFilesRecursive(root));
						check.deepEqual(
							files,
							["SKILL.md", join("references", "note.md")],
							`${String(skill)} skips DS_Store at every level`,
						);
					}
				} finally {
					rmSync(source, { recursive: true, force: true });
					rmSync(destParent, { recursive: true, force: true });
				}
			}
		},
	},
	{
		name: "skills install is registered with full help and runs through the CLI entry",
		run: async (check) => {
			const savedExitCode = process.exitCode;
			try {
				for await (const dir of tempDirs(check)) {
					const skills = buildProgram().commands.find(
						(entry) => entry.name() === "skills",
					);
					check.ok(skills !== undefined, "skills command registered");
					const install = skills?.commands.find(
						(entry) => entry.name() === "install",
					);
					check.ok(install !== undefined, "install subcommand registered");
					check.ok(
						install?.description().includes("bundled"),
						"install is documented in help",
					);

					process.exitCode = undefined;
					const mem = memoryStreams();
					const code = await runCli(
						[
							"node",
							"mc-asset",
							"skills",
							"install",
							"--target",
							"claude",
							"--dir",
							dir,
							"--json",
						],
						mem.streams,
					);
					check.equal(code, 0, "CLI install exit");
					const envelope = parseEnvelope(streamText(mem.stdout));
					check.equal(envelope.success, true, "CLI success envelope");
					check.deepEqual(envelope.result?.targets, ["claude"], "CLI targets");
					check.ok(
						existsSync(join(dir, ".claude", "skills", "mc-asset", "SKILL.md")),
						"CLI install wrote the payload",
					);

					process.exitCode = undefined;
					const conflict = memoryStreams();
					const conflictCode = await runCli(
						[
							"node",
							"mc-asset",
							"skills",
							"install",
							"--target",
							"claude",
							"--dir",
							dir,
							"--json",
						],
						conflict.streams,
					);
					check.equal(conflictCode, 4, "CLI conflict exit");
					const conflictEnvelope = parseEnvelope(streamText(conflict.stdout));
					check.equal(
						conflictEnvelope.error?.code,
						"OUTPUT_EXISTS",
						"CLI conflict code",
					);

					process.exitCode = undefined;
					const forced = memoryStreams();
					const forcedCode = await runCli(
						[
							"node",
							"mc-asset",
							"skills",
							"install",
							"--target",
							"claude",
							"--dir",
							dir,
							"--force",
							"--json",
						],
						forced.streams,
					);
					check.equal(forcedCode, 0, "CLI force exit");
				}
			} finally {
				process.exitCode = savedExitCode;
			}
		},
	},
];
