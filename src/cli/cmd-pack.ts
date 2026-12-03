import { McAssetError } from "../core/errors.ts";
import { executePackBuild, planPackBuild } from "../pack/build.ts";
import { catalogVanillaTextures } from "../pack/catalog.ts";
import { checkResourcePack } from "../pack/check.ts";
import { runPackDev } from "../pack/dev.ts";
import { extractVanillaJar } from "../pack/extract.ts";
import {
	executePackFix,
	type PackFixCategory,
	planPackFix,
} from "../pack/fix.ts";
import { initializePackProject, type PackInitRequest } from "../pack/index.ts";
import { executePackMigration, planPackMigration } from "../pack/migrate.ts";
import { packageResourcePack } from "../pack/package.ts";
import { emitCommandFailure } from "./artifacts.ts";
import {
	emitEnvelope,
	emitLog,
	type OutputStreams,
	routeStreams,
} from "./channels.ts";
import { successEnvelope } from "./envelope.ts";

/**
 * The `pack` command group. `init` writes one project skeleton: the project
 * document, the pack root metadata for the pinned target, the placeholder
 * icon, and the resource pack directory chain. The whole batch is planned
 * and preflighted before the first byte, and an occupied target refuses the
 * batch with the full conflict list instead of overwriting anything.
 */

export interface PackOptions {
	project?: string | undefined;
	recipe?: string | undefined;
	dryRun?: boolean | undefined;
	namespace?: string | undefined;
	minecraftVersion?: string | undefined;
	name?: string | undefined;
	description?: string | undefined;
	style?: string | undefined;
	resourcePackVersion?: string | undefined;
	allowMinecraftNamespace?: boolean | undefined;
	vanilla?: string | undefined;
	category?: string | undefined;
	page?: string | undefined;
	pageSize?: string | undefined;
	includeFamilies?: boolean | undefined;
	jar?: string | undefined;
	outputDir?: string | undefined;
	force?: boolean | undefined;
	mkdir?: boolean | undefined;
	output?: string | undefined;
	fromVersion?: string | undefined;
	toVersion?: string | undefined;
	metadata?: boolean | undefined;
	naming?: boolean | undefined;
	optimize?: boolean | undefined;
	syncTo?: string | undefined;
}

/** Read a required flag, naming the flag itself when it is missing. */
function requiredFlag(value: string | undefined, flag: string): string {
	if (value === undefined || value === "") {
		throw new McAssetError("INVALID_ARGUMENT", `pack init needs ${flag}.`, {
			flag,
		});
	}
	return value;
}

/** A positional project path and --project are mutually exclusive. */
function projectPathFor(
	mode: string,
	target: string | undefined,
	optionProject: string | undefined,
): string {
	if (target !== undefined && optionProject !== undefined) {
		throw new McAssetError(
			"ARGUMENT_CONFLICT",
			`pack ${mode}: pass either the positional project path or --project, not both.`,
			{ mode },
		);
	}
	return target ?? optionProject ?? "./mc-asset.pack.json";
}

function initLine(result: {
	minecraftVersion: string;
	packFormat: string;
	files: readonly string[];
	directories: readonly string[];
}): string {
	return `ok pack init minecraft=${result.minecraftVersion} resource-pack=${result.packFormat} files=${result.files.length} directories=${result.directories.length}`;
}

/**
 * CLI entry for the `pack` group. `init` takes the target directory as its
 * argument and every setting as an explicit flag, then reports the pinned
 * version and what it wrote.
 */
export async function runPack(
	mode: string,
	target: string | undefined,
	options: PackOptions,
	globalJson: boolean,
	streams: OutputStreams,
): Promise<number> {
	const route = routeStreams({ json: globalJson, stdoutArtifact: false });
	try {
		if (mode === "build") {
			const projectPath = projectPathFor(mode, target, options.project);
			const plan = await planPackBuild(projectPath, {
				recipe: options.recipe,
				dryRun: options.dryRun,
			});
			const executed = await executePackBuild(plan);
			const result = {
				command: "pack",
				mode: "build",
				recipeId: plan.recipeId,
				outputs: plan.outputs,
				completed: executed.completed,
				dryRun: plan.dryRun,
			};
			if (globalJson) {
				emitEnvelope(successEnvelope(result), streams, route);
			} else {
				emitLog(
					`ok pack build recipe=${plan.recipeId} planned=${plan.outputs.length} completed=${executed.completed.length} dryRun=${plan.dryRun}`,
					streams,
					route,
				);
			}
			return 0;
		}
		if (mode === "dev") {
			const projectPath = projectPathFor(mode, target, options.project);
			return runPackDev({
				projectPath,
				...(options.recipe === undefined ? {} : { recipe: options.recipe }),
				...(options.syncTo === undefined ? {} : { syncTo: options.syncTo }),
				report: (message) => emitLog(message, streams, route),
			});
		}
		if (mode === "init") {
			if (target === undefined || target === "") {
				throw new McAssetError(
					"INVALID_ARGUMENT",
					"pack init needs a project directory.",
					{ flag: "<dir>" },
				);
			}
			const request: PackInitRequest = {
				projectDir: target,
				namespace: requiredFlag(options.namespace, "--namespace"),
				minecraftVersion: requiredFlag(
					options.minecraftVersion,
					"--minecraft-version",
				),
				name: options.name,
				description: options.description,
				style: options.style,
				resourcePackVersion: options.resourcePackVersion,
				allowMinecraftNamespace: options.allowMinecraftNamespace,
			};
			const written = await initializePackProject(request);
			const result = { command: "pack", mode: "init", ...written };
			if (globalJson) {
				emitEnvelope(successEnvelope(result), streams, route);
			} else {
				emitLog(initLine(written), streams, route);
				emitLog(`project=${written.projectPath}`, streams, route);
				for (const file of written.files) {
					emitLog(`file=${file}`, streams, route);
				}
				for (const directory of written.directories) {
					emitLog(`dir=${directory}`, streams, route);
				}
			}
			return 0;
		}
		if (mode === "catalog") {
			const vanilla = requiredFlag(options.vanilla, "--vanilla");
			const report = await catalogVanillaTextures({
				vanillaPath: vanilla,
				category: options.category,
				page: options.page === undefined ? undefined : Number(options.page),
				pageSize:
					options.pageSize === undefined ? undefined : Number(options.pageSize),
				includeFamilies: options.includeFamilies,
			});
			const result = { command: "pack", mode: "catalog", ...report };
			if (globalJson) {
				emitEnvelope(successEnvelope(result), streams, route);
			} else {
				emitLog(
					`ok pack catalog total=${report.total} entries=${report.entries.length} page=${report.page}`,
					streams,
					route,
				);
			}
			return 0;
		}
		if (mode === "extract") {
			const jar = requiredFlag(options.jar, "--jar");
			const outputDir = requiredFlag(options.outputDir, "--output-dir");
			const extracted = await extractVanillaJar({
				jarPath: jar,
				outputDir,
				force: options.force,
				mkdir: options.mkdir,
			});
			const result = { command: "pack", mode: "extract", ...extracted };
			if (globalJson) {
				emitEnvelope(successEnvelope(result), streams, route);
			} else {
				emitLog(
					`ok pack extract files=${extracted.fileCount} bytes=${extracted.totalBytes}`,
					streams,
					route,
				);
			}
			return 0;
		}
		if (mode === "check") {
			const projectPath = options.project ?? "./mc-asset.pack.json";
			const summary = await checkResourcePack({
				projectPath,
				vanillaPath: options.vanilla,
			});
			const result = { command: "pack", mode: "check", ...summary };
			if (globalJson) {
				emitEnvelope(successEnvelope(result), streams, route);
			} else {
				emitLog(
					`ok pack check verdict=${summary.verdict} groups=${summary.groups.length} fixes=${summary.fixList.length}`,
					streams,
					route,
				);
			}
			return summary.verdict === "fail" ? 3 : 0;
		}
		if (mode === "package") {
			const projectPath = options.project ?? "./mc-asset.pack.json";
			const output = requiredFlag(options.output, "--output");
			const report = await packageResourcePack({
				projectPath,
				outputPath: output,
				force: options.force,
				mkdir: options.mkdir,
			});
			const result = { command: "pack", mode: "package", ...report };
			if (globalJson) {
				emitEnvelope(successEnvelope(result), streams, route);
			} else {
				emitLog(
					`ok pack package output=${report.outputPath} files=${report.fileCount} bytes=${report.totalBytes}`,
					streams,
					route,
				);
			}
			return 0;
		}
		if (mode === "migrate") {
			if (target === undefined || target === "") {
				throw new McAssetError(
					"INVALID_ARGUMENT",
					"pack migrate needs a pack root directory.",
					{ flag: "<dir>" },
				);
			}
			const plan = await planPackMigration({
				packRoot: target,
				...(options.fromVersion === undefined
					? {}
					: { fromVersion: options.fromVersion }),
				toVersion: requiredFlag(options.toVersion, "--to-version"),
				dryRun: options.dryRun,
			});
			const report = await executePackMigration(plan);
			if (globalJson) {
				emitEnvelope(successEnvelope(report), streams, route);
			} else {
				emitLog(
					`ok pack migrate from=${report.fromPackFormat} to=${report.toPackFormat} changes=${report.changes.length} manual=${report.manualActions.length} written=${report.written.length} removed=${report.removed.length} dryRun=${report.dryRun}`,
					streams,
					route,
				);
				for (const change of report.changes) {
					emitLog(
						`${change.kind} ${change.path}: ${change.detail}`,
						streams,
						route,
					);
				}
				for (const action of report.manualActions) {
					emitLog(
						`manual ${action.reason} ${action.path}: ${action.detail}`,
						streams,
						route,
					);
				}
			}
			return 0;
		}
		if (mode === "fix") {
			if (target === undefined || target === "") {
				throw new McAssetError(
					"INVALID_ARGUMENT",
					"pack fix needs a pack root directory.",
					{ flag: "<dir>" },
				);
			}
			const selected: PackFixCategory[] = [];
			if (options.metadata === true) selected.push("metadata");
			if (options.naming === true) selected.push("naming");
			if (options.optimize === true) selected.push("optimize");
			const plan = await planPackFix({
				packRoot: target,
				...(selected.length === 0 ? {} : { categories: selected }),
				...(options.minecraftVersion === undefined
					? {}
					: { minecraftVersion: options.minecraftVersion }),
				dryRun: options.dryRun,
			});
			const report = await executePackFix(plan);
			if (globalJson) {
				emitEnvelope(successEnvelope(report), streams, route);
			} else {
				emitLog(
					`ok pack fix categories=${report.categories.join(",")} changes=${report.changes.length} manual=${report.manualActions.length} written=${report.written.length} dryRun=${report.dryRun}`,
					streams,
					route,
				);
				for (const change of report.changes) {
					emitLog(
						`${change.kind} ${change.path}: ${change.detail}`,
						streams,
						route,
					);
				}
				for (const action of report.manualActions) {
					emitLog(
						`manual ${action.reason} ${action.path}: ${action.detail}`,
						streams,
						route,
					);
				}
			}
			return 0;
		}
		throw new McAssetError(
			"INVALID_ARGUMENT",
			"pack takes init, build, dev, catalog, extract, check, migrate, fix, or package.",
			{
				mode,
			},
		);
	} catch (error) {
		return emitCommandFailure(streams, route, globalJson, error);
	}
}
