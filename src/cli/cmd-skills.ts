import { existsSync } from "node:fs";
import { cp, mkdir, readdir, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { McAssetError } from "../core/errors.ts";
import { emitCommandFailure } from "./artifacts.ts";
import { emitEnvelope, type OutputStreams, routeStreams } from "./channels.ts";
import { successEnvelope } from "./envelope.ts";

/** Bundled skill identifiers, in install order. */
export const BUNDLED_SKILLS = ["mc-asset", "minecraft-pixel-art"] as const;
export type BundledSkill = (typeof BUNDLED_SKILLS)[number];

/** Supported install targets. The value "all" expands to the five directories. */
export const SKILLS_INSTALL_TARGETS = [
	"claude",
	"agents",
	"agent",
	"opencode",
	"gemini",
	"all",
] as const;
export type SkillsInstallTarget = (typeof SKILLS_INSTALL_TARGETS)[number];

export const SKILLS_SCOPES = ["project", "user"] as const;
export type SkillsScope = (typeof SKILLS_SCOPES)[number];

export interface SkillsInstallOptions {
	target?: string | undefined;
	scope?: string | undefined;
	dir?: string | undefined;
	force?: boolean | undefined;
	homeDir?: string | undefined;
	cwd?: string | undefined;
	sourceRoot?: string | undefined;
}

export interface SkillsInstallResult {
	scope: SkillsScope;
	targets: string[];
	skills: string[];
	baseDir: string;
	installed: string[];
}

/** Per-target skills directory, relative to the scope base directory. */
const TARGET_DIRS: Readonly<Record<string, string>> = {
	claude: ".claude/skills",
	agents: ".agents/skills",
	agent: ".agent/skills",
	opencode: ".opencode/skills",
	gemini: ".gemini/skills",
};

const EXPANDABLE_TARGETS: readonly string[] = [
	"claude",
	"agents",
	"agent",
	"opencode",
	"gemini",
];

const DS_STORE = ".DS_Store";

/**
 * Copy one bundled skill tree. Entries named .DS_Store are skipped at every
 * level, so a stray file in the published package or in a checkout is never
 * copied into an agent directory.
 */
async function copySkillTree(
	source: string,
	destination: string,
): Promise<void> {
	const entries = await readdir(source, { withFileTypes: true });
	entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
	await mkdir(destination, { recursive: true });
	for (const entry of entries) {
		if (entry.name === DS_STORE) continue;
		const from = join(source, entry.name);
		const to = join(destination, entry.name);
		if (entry.isDirectory()) {
			await copySkillTree(from, to);
		} else if (entry.isFile()) {
			await cp(from, to, { force: true });
		}
	}
}

/**
 * Locate the directory that holds the bundled skills payload.
 *
 * The search starts at this module (via import.meta.url) and walks up at
 * most six levels looking for skills/mc-asset/SKILL.md. It never reads the
 * process working directory, so the same resolution works from a source
 * checkout (bun src/cli/index.ts), from the built bundle (dist/mc-asset.js
 * behind bin/mc-asset.js), and from a Homebrew libexec layout where the
 * skills directory sits next to dist.
 */
export function resolveBundledSkillsRoot(
	moduleUrl: string = import.meta.url,
): string {
	let current = dirname(fileURLToPath(moduleUrl));
	for (let depth = 0; depth < 6; depth += 1) {
		const candidate = join(current, "skills");
		if (existsSync(join(candidate, "mc-asset", "SKILL.md"))) {
			return candidate;
		}
		const parent = dirname(current);
		if (parent === current) break;
		current = parent;
	}
	throw new McAssetError(
		"FILESYSTEM_ERROR",
		"Bundled skills payload not found: no ancestor of this module contains skills/mc-asset/SKILL.md.",
	);
}

/**
 * Validate the invoke-time options and expand the target (including "all").
 * Returns the resolved targets plus the scope base directory. The bundled
 * payload must contain both skill directories, otherwise the install is
 * refused before anything is written.
 */
export function planSkillsInstall(options: SkillsInstallOptions): {
	scope: SkillsScope;
	targets: string[];
	baseDir: string;
	sourceRoot: string;
} {
	const scopeRaw = options.scope ?? "project";
	if (!(SKILLS_SCOPES as readonly string[]).includes(scopeRaw)) {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			`Unsupported scope "${scopeRaw}". Use project, user.`,
			{ scope: scopeRaw, supported: [...SKILLS_SCOPES] },
		);
	}
	const scope = scopeRaw as SkillsScope;

	const targetRaw = options.target;
	if (targetRaw === undefined || targetRaw === "") {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			"--target is required. Use claude, agents, agent, opencode, gemini, all.",
			{ target: targetRaw ?? "", supported: [...SKILLS_INSTALL_TARGETS] },
		);
	}
	if (!(SKILLS_INSTALL_TARGETS as readonly string[]).includes(targetRaw)) {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			'Unsupported target "' +
				targetRaw +
				'". Use claude, agents, agent, opencode, gemini, all.',
			{ target: targetRaw, supported: [...SKILLS_INSTALL_TARGETS] },
		);
	}
	const targets = targetRaw === "all" ? [...EXPANDABLE_TARGETS] : [targetRaw];

	const baseDir =
		scope === "user"
			? resolve(options.homeDir ?? homedir())
			: resolve(options.dir ?? options.cwd ?? process.cwd());

	const sourceRoot = options.sourceRoot ?? resolveBundledSkillsRoot();
	for (const skill of BUNDLED_SKILLS) {
		if (!existsSync(join(sourceRoot, skill, "SKILL.md"))) {
			throw new McAssetError(
				"FILESYSTEM_ERROR",
				'Bundled skill "' +
					skill +
					'" is missing SKILL.md under ' +
					sourceRoot +
					".",
				{ skill, sourceRoot },
			);
		}
	}

	return { scope, targets, baseDir, sourceRoot };
}

/**
 * Install both bundled skills into every requested target directory.
 *
 * Safety rule: when any destination skill directory already exists and
 * force is not set, the whole install is refused with OUTPUT_EXISTS before
 * a single byte is written. With force, each existing skill directory is
 * removed and copied again from the bundled payload.
 */
export async function installSkills(
	options: SkillsInstallOptions,
): Promise<SkillsInstallResult> {
	const plan = planSkillsInstall(options);
	const force = options.force === true;

	const destinations: Array<{ skill: string; path: string }> = [];
	for (const target of plan.targets) {
		for (const skill of BUNDLED_SKILLS) {
			destinations.push({
				skill,
				path: join(plan.baseDir, TARGET_DIRS[target] ?? "", skill),
			});
		}
	}

	if (!force) {
		const conflicts: string[] = [];
		for (const destination of destinations) {
			let present = false;
			try {
				present = (await stat(destination.path)).isDirectory();
			} catch {
				present = false;
			}
			if (present) conflicts.push(destination.path);
		}
		if (conflicts.length > 0) {
			throw new McAssetError(
				"OUTPUT_EXISTS",
				"Refusing to overwrite existing skill directories (pass --force to replace them): " +
					conflicts.join(", ") +
					".",
				{ conflicts },
			);
		}
	}

	const installed: string[] = [];
	for (const destination of destinations) {
		if (force) {
			await rm(destination.path, { recursive: true, force: true });
		}
		await copySkillTree(
			join(plan.sourceRoot, destination.skill),
			destination.path,
		);
		installed.push(destination.path);
	}

	return {
		scope: plan.scope,
		targets: plan.targets,
		skills: [...BUNDLED_SKILLS],
		baseDir: plan.baseDir,
		installed,
	};
}

/**
 * mc-asset skills install: copies the bundled skills into the requested
 * agent directories. The global --json flag wraps the install report in
 * the standard success envelope; failures use the shared error envelope
 * and exit-code path.
 */
export async function runSkillsInstall(
	options: SkillsInstallOptions,
	globalJson: boolean,
	streams: OutputStreams,
): Promise<number> {
	const route = routeStreams({ json: globalJson, stdoutArtifact: false });
	try {
		const result = await installSkills(options);
		if (globalJson) {
			emitEnvelope(successEnvelope(result), streams, route);
		} else {
			streams.stdout.write(
				"Installed " +
					String(result.skills.length) +
					" skills to " +
					String(result.targets.length) +
					" target(s) under " +
					result.baseDir +
					":\n",
			);
			for (const path of result.installed) {
				streams.stdout.write(`  ${path}\n`);
			}
		}
		return 0;
	} catch (error) {
		return emitCommandFailure(streams, route, globalJson, error);
	}
}
