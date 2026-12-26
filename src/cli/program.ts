import process from "node:process";
import { Command } from "commander";
import { McAssetError } from "../core/errors.ts";
import { VERSION } from "../index.ts";
import { runMcpServer } from "../mcp/server.ts";
import { type AnalyzeCommandOptions, runAnalyze } from "./analyze.ts";
import { resolveInputPath } from "./artifacts.ts";
import {
	emitArtifact,
	emitEnvelope,
	emitLog,
	type OutputStreams,
	routeStreams,
} from "./channels.ts";
import { type AnimateOptions, runAnimate } from "./cmd-animate.ts";
import { type BuildOptions, runBuild } from "./cmd-build.ts";
import { type CleanupOptions, runCleanup } from "./cmd-cleanup.ts";
import { type CodegenCliOptions, runCodegen } from "./cmd-codegen.ts";
import { type CompareCliOptions, runCompare } from "./cmd-compare.ts";
import { runCompletion } from "./cmd-completion.ts";
import {
	type EntityCliOptions,
	type EntityMode,
	runEntity,
} from "./cmd-entity.ts";
import { type EquipmentCliOptions, runEquipment } from "./cmd-equipment.ts";
import { type FontCliOptions, runFont } from "./cmd-font.ts";
import { type GenerateOptions, runGenerate } from "./cmd-generate.ts";
import { type GuiScaleOptions, runGuiScale } from "./cmd-gui-scale.ts";
import { type ImportOptions, runImport } from "./cmd-import.ts";
import { type InspectOptions, runInspect } from "./cmd-inspect.ts";
import { type MaterialOptions, runMaterial } from "./cmd-material.ts";
import {
	type McmetaCliOptions,
	type McmetaMode,
	runMcmeta,
} from "./cmd-mcmeta.ts";
import { runMcpConfig } from "./cmd-mcp-config.ts";
import { type ModelCliOptions, type ModelMode, runModel } from "./cmd-model.ts";
import { runOptimize } from "./cmd-optimize.ts";
import { type PackOptions, runPack } from "./cmd-pack.ts";
import { type PaletteOptions, runPalette } from "./cmd-palette.ts";
import { type ParticleCliOptions, runParticle } from "./cmd-particle.ts";
import {
	type PixelizeCommandOptions,
	runPixelizeCommand,
} from "./cmd-pixelize.ts";
import { type PreviewOptions, runPreview } from "./cmd-preview.ts";
import { type QuantizeOptions, runQuantize } from "./cmd-quantize.ts";
import { type RecolorOptions, runRecolor } from "./cmd-recolor.ts";
import { type RenderOptions, runRender } from "./cmd-render.ts";
import { runSkillsInstall, type SkillsInstallOptions } from "./cmd-skills.ts";
import { runStudio, type StudioOptions } from "./cmd-studio.ts";
import { runStyle, type StyleOptions } from "./cmd-style.ts";
import { runTile, type TileOptions } from "./cmd-tile.ts";
import { runTransform, type TransformOptions } from "./cmd-transform.ts";
import { runValidatePack } from "./cmd-validate-pack.ts";
import { runVariant, type VariantOptions } from "./cmd-variant.ts";
import { errorEnvelope, successEnvelope } from "./envelope.ts";
import { exitCodeForMcAssetError } from "./exit.ts";
import { atomicWriteFile } from "./filesystem.ts";
import { resolveOutputTarget } from "./output-guard.ts";
import { parseProfile } from "./profiles.ts";
import { runValidate, type ValidateCommandOptions } from "./validate.ts";
import { runWithWatch } from "./watch.ts";

export interface StubOptions {
	output?: string | undefined;
	stdout?: boolean | undefined;
	inPlace?: boolean | undefined;
	force?: boolean | undefined;
	mkdir?: boolean | undefined;
	profile?: string | undefined;
	input?: string | undefined;
}

const STUB_ARTIFACT_PREFIX = "stub-ok";

/**
 * Reject a repeated version flag at parse time: commander keeps the last
 * value silently, but the version contract treats repetition as
 * INVALID_ARGUMENT, so each flag may appear at most once per invocation.
 */
function singleUseOption(flag: string): (value: string) => string {
	let seen = false;
	return (value: string): string => {
		if (seen) {
			throw new McAssetError(
				"INVALID_ARGUMENT",
				`Duplicate ${flag}: specify it at most once.`,
			);
		}
		seen = true;
		return value;
	};
}

function collectPaths(value: string, previous?: string[]): string[] {
	return [...(previous ?? []), ...value.split(";")];
}
export function realStreams(): OutputStreams {
	return { stdout: process.stdout, stderr: process.stderr };
}

function toErrorEnvelope(error: unknown): {
	code: "INTERNAL_ERROR" | McAssetError["code"];
	message: string;
	details: unknown;
} {
	if (error instanceof McAssetError) {
		const message = error.message.replace(/^\[[A-Z_]+\] /, "");
		return { code: error.code, message, details: error.details };
	}
	if (error instanceof Error) {
		return {
			code: "INTERNAL_ERROR",
			message: error.message,
			details: undefined,
		};
	}
	return { code: "INTERNAL_ERROR", message: String(error), details: undefined };
}

/** Inputs only: skip stdin/stdout markers and repeated paths. */
function watchPathsOf(paths: readonly (string | undefined)[]): string[] {
	const result: string[] = [];
	for (const path of paths) {
		if (
			path === undefined ||
			path === "" ||
			path === "-" ||
			result.includes(path)
		) {
			continue;
		}
		result.push(path);
	}
	return result;
}

/**
 * A watched command re-runs into the same explicit outputs, so it must be
 * allowed to overwrite them. `--in-place` already forces its own target and
 * refuses `--force`, so it is left untouched.
 */
function watchOptions<
	T extends { force?: boolean | undefined; inPlace?: boolean | undefined },
>(options: T, watch: boolean): T {
	if (!watch || options.inPlace === true) return options;
	return { ...options, force: true };
}

function watchReport(
	streams: OutputStreams,
	json: boolean,
	stdoutArtifact: boolean,
): (message: string) => void {
	const route = routeStreams({ json, stdoutArtifact });
	return (message) => {
		emitLog(message, streams, route);
	};
}

/** Resolve a positional input for watching without pre-empting the run's own error. */
function watchableInput(
	positional: string | undefined,
	inputOpt: string | undefined,
	what: string,
): string | undefined {
	try {
		return resolveInputPath(positional, inputOpt, what);
	} catch {
		return undefined;
	}
}

/**
 * Mount-probe stub: exercises the section 98 framework (output guard,
 * atomic write, channel routing, exit wiring) with a fixed payload so
 * later commands can copy the wiring. Product logic lives in t08.
 */
export async function runStub(
	options: StubOptions,
	globalJson: boolean,
	streams: OutputStreams,
): Promise<number> {
	const route = routeStreams({
		json: globalJson,
		stdoutArtifact: options.stdout === true,
	});
	try {
		const profile = parseProfile(options.profile);
		const target = resolveOutputTarget({
			output: options.output,
			stdout: options.stdout,
			inPlace: options.inPlace,
			force: options.force,
			input: options.input,
		});
		const artifact = new TextEncoder().encode(
			`${STUB_ARTIFACT_PREFIX} profile=${profile}\n`,
		);
		if (target.mode === "stdout") {
			emitArtifact(artifact, streams, route);
			if (globalJson) {
				emitEnvelope(
					successEnvelope({ profile, mode: "stdout" }),
					streams,
					route,
				);
			} else {
				emitLog(`ok stub profile=${profile}`, streams, route);
			}
			return 0;
		}
		await atomicWriteFile(target.path, artifact, {
			force: options.force,
			mkdir: options.mkdir,
		});
		if (globalJson) {
			emitEnvelope(
				successEnvelope({ profile, mode: "file", path: target.path }),
				streams,
				route,
			);
		} else {
			emitLog(`ok stub profile=${profile} path=${target.path}`, streams, route);
		}
		return 0;
	} catch (error) {
		const shaped = toErrorEnvelope(error);
		if (globalJson) {
			emitEnvelope(
				errorEnvelope(shaped.code, shaped.message, shaped.details),
				streams,
				route,
			);
		} else {
			emitLog(`error [${shaped.code}] ${shaped.message}`, streams, route);
		}
		if (error instanceof McAssetError) {
			return exitCodeForMcAssetError(error);
		}
		return 1;
	}
}

/** Program skeleton: global --json plus the write commands and analyze. */
/**
 * Process-independent entry: build the program, parse one argv, and map a
 * thrown error to the same envelope, log line, and exit code the CLI entry
 * uses. Tests inject memory streams so both runtimes exercise one path.
 */
export async function runCli(
	argv: readonly string[],
	streams: OutputStreams,
): Promise<number> {
	const program = buildProgram(streams);
	const wantsJson = argv.includes("--json");
	const route = routeStreams({ json: wantsJson, stdoutArtifact: false });
	try {
		await program.parseAsync([...argv]);
	} catch (error) {
		if (
			typeof error === "object" &&
			error !== null &&
			((error as { code?: unknown }).code === "commander.helpDisplayed" ||
				(error as { code?: unknown }).code === "commander.version")
		) {
			return 0;
		}
		if (error instanceof McAssetError) {
			const message = error.message.replace(/^\[[A-Z_]+\] /, "");
			if (wantsJson) {
				emitEnvelope(
					errorEnvelope(error.code, message, error.details),
					streams,
					route,
				);
			} else {
				emitLog(error.message, streams, route);
			}
			return exitCodeForMcAssetError(error);
		}
		const asError = error instanceof Error ? error : new Error(String(error));
		const code = (error as { code?: unknown }).code;
		const exitCode =
			code === "commander.unknownOption" ||
			code === "commander.missingArgument" ||
			code === "commander.missingMandatoryOptionValue" ||
			code === "commander.excessArguments" ||
			code === "commander.invalidArgument"
				? 2
				: 1;
		if (wantsJson) {
			emitEnvelope(
				errorEnvelope(
					exitCode === 2 ? "INVALID_ARGUMENT" : "INTERNAL_ERROR",
					asError.message,
				),
				streams,
				route,
			);
		} else {
			emitLog(asError.message, streams, route);
		}
		return exitCode;
	}
	const code = typeof process.exitCode === "number" ? process.exitCode : 0;
	return code;
}

/**
 * README Command Reference categories, reused verbatim as `--help` group
 * headings. The hidden `stub` probe has no entry, so it stays out of help.
 */
const HELP_GROUPS = {
	INTAKE_BUILD: "Intake & Build",
	TRANSFORM_GEOMETRY: "Transform & Geometry",
	COLOR_CLEANUP: "Color & Cleanup",
	GENERATION_TILES: "Generation & Tiles",
	ANIMATION: "Animation",
	VALIDATION: "Validation",
	OPTIMIZATION_MODELS: "Optimization & Models",
	ENTITY_RESOURCES: "Entity & resources",
	AGENT_INTERFACE: "Agent Interface",
} as const;

/**
 * One heading per visible top-level command. Commands are not reordered:
 * Commander prints groups in the order their first command was registered.
 * `style`, `pack` and `pixelize` are not rows in the README table, so they
 * join the closest categories (palette/style work, resource-pack projects and
 * reference-image intake respectively).
 */
const HELP_GROUP_BY_COMMAND: Readonly<Partial<Record<string, string>>> = {
	analyze: HELP_GROUPS.VALIDATION,
	validate: HELP_GROUPS.VALIDATION,
	"validate-pack": HELP_GROUPS.VALIDATION,
	import: HELP_GROUPS.INTAKE_BUILD,
	render: HELP_GROUPS.INTAKE_BUILD,
	transform: HELP_GROUPS.TRANSFORM_GEOMETRY,
	"gui-scale": HELP_GROUPS.GENERATION_TILES,
	quantize: HELP_GROUPS.COLOR_CLEANUP,
	cleanup: HELP_GROUPS.COLOR_CLEANUP,
	palette: HELP_GROUPS.COLOR_CLEANUP,
	material: HELP_GROUPS.COLOR_CLEANUP,
	style: HELP_GROUPS.COLOR_CLEANUP,
	pack: HELP_GROUPS.ENTITY_RESOURCES,
	recolor: HELP_GROUPS.COLOR_CLEANUP,
	build: HELP_GROUPS.INTAKE_BUILD,
	pixelize: HELP_GROUPS.INTAKE_BUILD,
	variant: HELP_GROUPS.COLOR_CLEANUP,
	tile: HELP_GROUPS.GENERATION_TILES,
	generate: HELP_GROUPS.GENERATION_TILES,
	preview: HELP_GROUPS.GENERATION_TILES,
	studio: HELP_GROUPS.GENERATION_TILES,
	animate: HELP_GROUPS.ANIMATION,
	inspect: HELP_GROUPS.VALIDATION,
	mcp: HELP_GROUPS.AGENT_INTERFACE,
	completion: HELP_GROUPS.AGENT_INTERFACE,
	skills: HELP_GROUPS.AGENT_INTERFACE,
	optimize: HELP_GROUPS.OPTIMIZATION_MODELS,
	compare: HELP_GROUPS.VALIDATION,
	mcmeta: HELP_GROUPS.ANIMATION,
	particle: HELP_GROUPS.ENTITY_RESOURCES,
	model: HELP_GROUPS.OPTIMIZATION_MODELS,
	font: HELP_GROUPS.ENTITY_RESOURCES,
	entity: HELP_GROUPS.ENTITY_RESOURCES,
	equipment: HELP_GROUPS.ENTITY_RESOURCES,
	codegen: HELP_GROUPS.ENTITY_RESOURCES,
};

export function buildProgram(streams: OutputStreams = realStreams()): Command {
	const program = new Command();
	program
		.name("mc-asset")
		.description("Pixel-native Minecraft asset toolchain.")
		.version(VERSION)
		.option(
			"--json",
			"Emit a JSON envelope; logs and diagnostics go to stderr.",
		)
		.exitOverride();

	// Internal mount probe: registered hidden so `--help` only advertises the
	// commands a user can actually run, while the CLI skeleton keeps calling
	// it to exercise the output contract.
	const stub = new Command("stub")
		.description("Framework mount probe used by CLI skeleton tests.")
		.option("--output <path>", "Explicit output file path.")
		.option("--stdout", "Write artifact bytes to stdout.")
		.option("--force", "Allow overwriting an existing output file.")
		.option("--mkdir", "Create missing parent directories.")
		.option(
			"--in-place",
			"Target the input path (implies output+force semantics).",
		)
		.option("--input <path>", "Input path used with --in-place.")
		.option(
			"--profile <name>",
			"Asset profile (generic, minecraft:item, minecraft:block, minecraft:gui, minecraft:particle).",
		)
		.action(async (options: StubOptions, command: Command) => {
			const globals = command.optsWithGlobals<{ json?: boolean }>();
			const code = await runStub(options, globals.json === true, realStreams());
			process.exitCode = code;
		});
	program.addCommand(stub, { hidden: true });

	program
		.command("analyze <image>")
		.description(
			"Analyze an image and print a read-only report (predicted classification, never effective).",
		)
		.option(
			"--profile <name>",
			"Asset profile (generic, minecraft:item, minecraft:block, minecraft:gui, minecraft:particle).",
		)
		.option(
			"--minecraft-version <version>",
			"Target Minecraft version (release 1.19.3 through 26.3).",
			singleUseOption("--minecraft-version"),
		)
		.option(
			"--resource-pack-version <version>",
			"Target resource-pack version as N or N.M (e.g. 84, 97.1).",
			singleUseOption("--resource-pack-version"),
		)
		.action(
			async (
				image: string,
				options: AnalyzeCommandOptions,
				command: Command,
			) => {
				const globals = command.optsWithGlobals<{ json?: boolean }>();
				const code = await runAnalyze(
					image,
					options,
					globals.json === true,
					realStreams(),
				);
				process.exitCode = code;
			},
		);

	program
		.command("validate <asset>")
		.description(
			"Validate an asset file and print a read-only verdict (exit 3 when the asset fails).",
		)
		.option(
			"--profile <name>",
			"Asset profile (generic, minecraft:item, minecraft:block, minecraft:gui, minecraft:particle).",
		)
		.option(
			"--minecraft-version <version>",
			"Target Minecraft version (release 1.19.3 through 26.3).",
			singleUseOption("--minecraft-version"),
		)
		.option(
			"--resource-pack-version <version>",
			"Target resource-pack version as N or N.M (e.g. 84, 97.1).",
			singleUseOption("--resource-pack-version"),
		)
		.option(
			"--mcmeta <path>",
			"Explicit mcmeta path for texture and animation checks; a sibling file is never derived.",
		)
		.option(
			"--min-colors <N>",
			"Minimum opaque color budget (positive integer); unset keeps the frozen verdict.",
		)
		.option(
			"--max-colors <N>",
			"Maximum opaque color budget (positive integer); unset keeps the frozen verdict.",
		)
		.action(
			async (
				asset: string,
				options: ValidateCommandOptions,
				command: Command,
			) => {
				const globals = command.optsWithGlobals<{ json?: boolean }>();
				const code = await runValidate(
					asset,
					options,
					globals.json === true,
					realStreams(),
				);
				process.exitCode = code;
			},
		);

	program
		.command("validate-pack <path>")
		.description(
			"Validate a resource pack directory and print a read-only verdict (exit 3 when the pack fails).",
		)
		.addHelpText(
			"after",
			`
Examples:
  mc-asset validate-pack ./pack --minecraft-version 26.3 --json`,
		)
		.option(
			"--minecraft-version <version>",
			"Target Minecraft version (release 1.19.3 through 26.3).",
			singleUseOption("--minecraft-version"),
		)
		.option(
			"--resource-pack-version <version>",
			"Target resource-pack version as N or N.M (e.g. 84, 97.1).",
			singleUseOption("--resource-pack-version"),
		)
		.option(
			"--vanilla <path>",
			"Vanilla assets directory used to resolve minecraft references.",
			singleUseOption("--vanilla"),
		)
		.option(
			"--dependency <path>",
			"Dependency pack root; repeatable, first given wins.",
			(value: string, previous: string[]): string[] => [...previous, value],
			[] as string[],
		)
		.action(
			async (
				path: string,
				options: {
					minecraftVersion?: string | undefined;
					resourcePackVersion?: string | undefined;
					vanilla?: string | undefined;
					dependency?: string[] | undefined;
				},
				command: Command,
			) => {
				const globals = command.optsWithGlobals<{ json?: boolean }>();
				const dependencies = options.dependency ?? [];
				const code = await runValidatePack(
					path,
					{
						minecraftVersion: options.minecraftVersion,
						resourcePackVersion: options.resourcePackVersion,
						...(options.vanilla === undefined
							? {}
							: { vanillaPath: options.vanilla }),
						...(dependencies.length === 0
							? {}
							: { dependencyPaths: dependencies }),
					},
					globals.json === true,
					realStreams(),
				);
				process.exitCode = code;
			},
		);

	program
		.command("import <image>")
		.description("Decode a raster image into PNG and/or editable .mcpx.")
		.option("--output <path>", "Explicit PNG output file path.")
		.option("--stdout", "Write PNG bytes to stdout.")
		.option("--source <path>", "Write the editable .mcpx source file.")
		.option("--force", "Allow overwriting an existing output file.")
		.option("--mkdir", "Create missing parent directories.")
		.option(
			"--in-place",
			"Write the PNG back to the input path (implies force for that target).",
		)
		.option("--input <path>", "Input path used with --in-place.")
		.option(
			"--profile <name>",
			"Asset profile (generic, minecraft:item, minecraft:block, minecraft:gui, minecraft:particle).",
		)
		.option(
			"--operations <path>",
			'Batch operations JSON file ("-" reads stdin).',
		)
		.action(async (image: string, options: ImportOptions, command: Command) => {
			const globals = command.optsWithGlobals<{ json?: boolean }>();
			const code = await runImport(
				image,
				options,
				globals.json === true,
				realStreams(),
			);
			process.exitCode = code;
		});

	program
		.command("render <grid>")
		.description(
			"Render a hand-authored ASCII Grid file into PNG and/or .mcpx.",
		)
		.addHelpText(
			"after",
			`
Examples:
  mc-asset render sprite.grid --output sprite.png --source sprite.mcpx
  mc-asset render sprite.grid --output sprite.png --watch`,
		)
		.option("--output <path>", "Explicit PNG output file path.")
		.option("--stdout", "Write PNG bytes to stdout.")
		.option("--source <path>", "Write the editable .mcpx source file.")
		.option("--force", "Allow overwriting an existing output file.")
		.option("--mkdir", "Create missing parent directories.")
		.option(
			"--in-place",
			"Write the PNG back to the input path (implies force for that target).",
		)
		.option("--input <path>", "Input path used with --in-place.")
		.option(
			"--profile <name>",
			"Asset profile (generic, minecraft:item, minecraft:block, minecraft:gui, minecraft:particle).",
		)
		.option(
			"--operations <path>",
			'Batch operations JSON file ("-" reads stdin).',
		)
		.option(
			"--watch",
			"Re-run when the grid or operations file changes; stop with Ctrl+C (SIGINT).",
		)
		.action(async (grid: string, options: RenderOptions, command: Command) => {
			const globals = command.optsWithGlobals<{ json?: boolean }>();
			const json = globals.json === true;
			const streams = realStreams();
			const watch = options.watch === true;
			const paths = watchPathsOf([
				watchableInput(grid, options.input, "render"),
				options.operations,
			]);
			const runOptions = watchOptions(options, watch);
			process.exitCode = await runWithWatch({
				enabled: watch,
				paths,
				run: () => runRender(grid, runOptions, json, streams),
				report: watchReport(streams, json, options.stdout === true),
			});
		});

	program
		.command("transform <input>")
		.description(
			"Apply exactly one geometry operation (flip, rotate, crop, pad, resize, translate).",
		)
		.option("--flip <direction>", "Mirror horizontally (h) or vertically (v).")
		.option("--rotate <degrees>", "Rotate by 90, 180, or 270 degrees.")
		.option("--crop <x,y,w,h>", "Crop to an integer rectangle.")
		.option("--pad <l,t,r,b>", "Pad every side by integer amounts.")
		.option(
			"--pad-color <color>",
			"Pad fill (transparent, #RRGGBB, #RRGGBBAA).",
		)
		.option("--resize <WxH>", "Resize to WxH integer dimensions.")
		.option(
			"--resize-mode <mode>",
			"Resize sampling (nearest, box, pixel-aware).",
		)
		.option("--translate <dx,dy>", "Shift contents by integer offsets.")
		.option("--output <path>", "Explicit PNG output file path.")
		.option("--stdout", "Write PNG bytes to stdout.")
		.option("--source <path>", "Write the editable .mcpx source file.")
		.option("--force", "Allow overwriting an existing output file.")
		.option("--mkdir", "Create missing parent directories.")
		.option(
			"--in-place",
			"Rewrite the input in its own kind (implies force for that target).",
		)
		.option("--input <path>", "Input path used with --in-place.")
		.option(
			"--profile <name>",
			"Asset profile (generic, minecraft:item, minecraft:block, minecraft:gui, minecraft:particle).",
		)
		.option(
			"--selection <scope>",
			"Rejected with geometry (ARGUMENT_CONFLICT).",
		)
		.action(
			async (input: string, options: TransformOptions, command: Command) => {
				const globals = command.optsWithGlobals<{ json?: boolean }>();
				const code = await runTransform(
					input,
					options,
					globals.json === true,
					realStreams(),
				);
				process.exitCode = code;
			},
		);

	program
		.command("gui-scale <input>")
		.description(
			"Scale a GUI sprite to N or WxH with the mcmeta stretch/tile/nine_slice mapping (PNG only).",
		)
		.option("--size <size>", "Target size: N or WxH positive integers.")
		.option(
			"--mcmeta <path>",
			"Explicit mcmeta path for the scaling section; a sibling file is never derived.",
		)
		.option(
			"--minecraft-version <version>",
			"Target Minecraft version (release 1.19.3 through 26.3).",
			singleUseOption("--minecraft-version"),
		)
		.option(
			"--resource-pack-version <version>",
			"Target resource-pack version as N or N.M (e.g. 84, 97.1).",
			singleUseOption("--resource-pack-version"),
		)
		.option("--output <path>", "Explicit PNG output file path.")
		.option("--stdout", "Write PNG bytes to stdout.")
		.option("--force", "Allow overwriting an existing output file.")
		.option("--mkdir", "Create missing parent directories.")
		.option("--input <path>", "Input path used with --in-place.")
		.option(
			"--profile <name>",
			"Asset profile (generic, minecraft:item, minecraft:block, minecraft:gui, minecraft:particle).",
		)
		.action(
			async (input: string, options: GuiScaleOptions, command: Command) => {
				const globals = command.optsWithGlobals<{ json?: boolean }>();
				const code = await runGuiScale(
					input,
					options,
					globals.json === true,
					realStreams(),
				);
				process.exitCode = code;
			},
		);

	program
		.command("quantize <input>")
		.description(
			"Reduce the color count with the integer median-cut, or map onto an explicit palette.",
		)
		.addHelpText(
			"after",
			`
Examples:
  mc-asset quantize sprite.png --colors 8 --output quantized.png
  mc-asset quantize sprite.png --palette iron --output material.png`,
		)
		.option(
			"--colors <n>",
			"Color budget, an integer in [1, 4096]; give this or --palette.",
		)
		.option(
			"--palette <name|path>",
			"Explicit palette source (builtin material id or .mcpx path); conflicts with --colors.",
		)
		.option(
			"--keep-color <r,g,b,a>",
			"Reserved RGBA color kept byte-identical; repeatable.",
			(value: string, previous: string[]): string[] => [...previous, value],
			[] as string[],
		)
		.option("--output <path>", "Explicit PNG output file path.")
		.option("--stdout", "Write PNG bytes to stdout.")
		.option("--source <path>", "Write the editable .mcpx source file.")
		.option("--force", "Allow overwriting an existing output file.")
		.option("--mkdir", "Create missing parent directories.")
		.option(
			"--in-place",
			"Rewrite the input in its own kind (implies force for that target).",
		)
		.option("--input <path>", "Input path used with --in-place.")
		.option(
			"--profile <name>",
			"Asset profile (generic, minecraft:item, minecraft:block, minecraft:gui, minecraft:particle).",
		)
		.option(
			"--selection <scope>",
			"Scope pixel writes (rect:<x>,<y>,<w>,<h>, region:<id>, alpha:, color:, connected:, or a JSON expression starting with {).",
		)
		.action(
			async (input: string, options: QuantizeOptions, command: Command) => {
				const globals = command.optsWithGlobals<{ json?: boolean }>();
				const code = await runQuantize(
					input,
					options,
					globals.json === true,
					realStreams(),
				);
				process.exitCode = code;
			},
		);

	program
		.command("cleanup <input>")
		.description(
			"Detect pixel defects; fix only the --fix classes with explicit authorization.",
		)
		.option(
			"--report",
			"Detection only: print detected/fixed counts and write no files. Conflicts with --fix/--output/--stdout/--source/--in-place/--force/--mkdir.",
		)
		.option(
			"--fix <classes>",
			"Comma list of isolated, noise, cluster, fringe, outlier, hole, aa. Omitted means detect and report only.",
		)
		.option("--allow-render-pass-change", "Authorize alpha-affecting classes.")
		.option("--output <path>", "Explicit PNG output file path.")
		.option("--stdout", "Write PNG bytes to stdout.")
		.option("--source <path>", "Write the editable .mcpx source file.")
		.option("--force", "Allow overwriting an existing output file.")
		.option("--mkdir", "Create missing parent directories.")
		.option(
			"--in-place",
			"Rewrite the input in its own kind (implies force for that target).",
		)
		.option("--input <path>", "Input path used with --in-place.")
		.option(
			"--profile <name>",
			"Asset profile (generic, minecraft:item, minecraft:block, minecraft:gui, minecraft:particle).",
		)
		.option(
			"--selection <scope>",
			"Scope pixel writes (rect:<x>,<y>,<w>,<h>, region:<id>, alpha:, color:, connected:, or a JSON expression starting with {).",
		)
		.action(
			async (input: string, options: CleanupOptions, command: Command) => {
				const globals = command.optsWithGlobals<{ json?: boolean }>();
				const code = await runCleanup(
					input,
					options,
					globals.json === true,
					realStreams(),
				);
				process.exitCode = code;
			},
		);

	const palette = program
		.command("palette")
		.description("Read-only palette reports (no artifact files).");
	palette
		.command("extract <image>")
		.description("Report the distinct colors as an authoring palette.")
		.option("--output <path>", "Rejected: reports take no file flags.")
		.option("--stdout", "Rejected: reports take no file flags.")
		.option("--source <path>", "Rejected: reports take no file flags.")
		.option("--force", "Rejected: reports take no file flags.")
		.option("--mkdir", "Rejected: reports take no file flags.")
		.option("--in-place", "Rejected: reports take no file flags.")
		.option("--input <path>", "Rejected: reports take no file flags.")
		.option(
			"--profile <name>",
			"Asset profile (generic, minecraft:item, minecraft:block, minecraft:gui, minecraft:particle).",
		)
		.action(
			async (image: string, options: PaletteOptions, command: Command) => {
				const globals = command.optsWithGlobals<{ json?: boolean }>();
				const code = await runPalette(
					"extract",
					image,
					options,
					globals.json === true,
					realStreams(),
				);
				process.exitCode = code;
			},
		);
	palette
		.command("inspect <image>")
		.description("Report palette characteristics in the frozen shape.")
		.option("--output <path>", "Rejected: reports take no file flags.")
		.option("--stdout", "Rejected: reports take no file flags.")
		.option("--source <path>", "Rejected: reports take no file flags.")
		.option("--force", "Rejected: reports take no file flags.")
		.option("--mkdir", "Rejected: reports take no file flags.")
		.option("--in-place", "Rejected: reports take no file flags.")
		.option("--input <path>", "Rejected: reports take no file flags.")
		.option(
			"--profile <name>",
			"Asset profile (generic, minecraft:item, minecraft:block, minecraft:gui, minecraft:particle).",
		)
		.action(
			async (image: string, options: PaletteOptions, command: Command) => {
				const globals = command.optsWithGlobals<{ json?: boolean }>();
				const code = await runPalette(
					"inspect",
					image,
					options,
					globals.json === true,
					realStreams(),
				);
				process.exitCode = code;
			},
		);

	const material = program
		.command("material")
		.description("Read-only material queries (no artifact files).");
	material
		.command("list")
		.description("List the builtin material ids in registry order.")
		.option("--output <path>", "Rejected: reports take no file flags.")
		.option("--stdout", "Rejected: reports take no file flags.")
		.option("--source <path>", "Rejected: reports take no file flags.")
		.option("--force", "Rejected: reports take no file flags.")
		.option("--mkdir", "Rejected: reports take no file flags.")
		.option("--in-place", "Rejected: reports take no file flags.")
		.option("--input <path>", "Rejected: reports take no file flags.")
		.option(
			"--profile <name>",
			"Asset profile (generic, minecraft:item, minecraft:block, minecraft:gui, minecraft:particle).",
		)
		.action(async (options: MaterialOptions, command: Command) => {
			const globals = command.optsWithGlobals<{ json?: boolean }>();
			const code = await runMaterial(
				"list",
				undefined,
				options,
				globals.json === true,
				realStreams(),
			);
			process.exitCode = code;
		});
	material
		.command("show <name>")
		.description("Show one builtin material definition.")
		.option("--output <path>", "Rejected: reports take no file flags.")
		.option("--stdout", "Rejected: reports take no file flags.")
		.option("--source <path>", "Rejected: reports take no file flags.")
		.option("--force", "Rejected: reports take no file flags.")
		.option("--mkdir", "Rejected: reports take no file flags.")
		.option("--in-place", "Rejected: reports take no file flags.")
		.option("--input <path>", "Rejected: reports take no file flags.")
		.option(
			"--profile <name>",
			"Asset profile (generic, minecraft:item, minecraft:block, minecraft:gui, minecraft:particle).",
		)
		.action(
			async (name: string, options: MaterialOptions, command: Command) => {
				const globals = command.optsWithGlobals<{ json?: boolean }>();
				const code = await runMaterial(
					"show",
					name,
					options,
					globals.json === true,
					realStreams(),
				);
				process.exitCode = code;
			},
		);

	const style = program
		.command("style")
		.description(
			"Style presets, the palette library, custom style files, and per-asset checks.",
		);
	style
		.command("list")
		.description("List the builtin style presets.")
		.action(async (_options: StyleOptions, command: Command) => {
			const globals = command.optsWithGlobals<{ json?: boolean }>();
			const code = await runStyle(
				"list",
				undefined,
				{},
				globals.json === true,
				realStreams(),
			);
			process.exitCode = code;
		});
	style
		.command("show <style>")
		.description("Show one resolved style (builtin id or .style.json path).")
		.action(
			async (source: string, _options: StyleOptions, command: Command) => {
				const globals = command.optsWithGlobals<{ json?: boolean }>();
				const code = await runStyle(
					"show",
					source,
					{},
					globals.json === true,
					realStreams(),
				);
				process.exitCode = code;
			},
		);
	style
		.command("export-palette <style>")
		.description("Export one family, or every family, as an .mcpx palette.")
		.option("--family <id|all>", "Family id, or all for every family.")
		.option("--output <path>", "Explicit .mcpx palette output file path.")
		.option("--force", "Allow overwriting an existing output file.")
		.option("--mkdir", "Create missing parent directories.")
		.action(async (source: string, options: StyleOptions, command: Command) => {
			const globals = command.optsWithGlobals<{ json?: boolean }>();
			const code = await runStyle(
				"export-palette",
				source,
				options,
				globals.json === true,
				realStreams(),
			);
			process.exitCode = code;
		});
	style
		.command("create")
		.description("Write a new .style.json document.")
		.option("--id <id>", "Style id written into the new document.")
		.option("--name <name>", "Display name; defaults to the id.")
		.option(
			"--extends <base>",
			"Builtin id or .style.json path to inherit; defaults to vanilla.",
		)
		.option("--output <path>", "Explicit .style.json output file path.")
		.option("--force", "Allow overwriting an existing output file.")
		.option("--mkdir", "Create missing parent directories.")
		.action(async (options: StyleOptions, command: Command) => {
			const globals = command.optsWithGlobals<{ json?: boolean }>();
			const code = await runStyle(
				"create",
				undefined,
				options,
				globals.json === true,
				realStreams(),
			);
			process.exitCode = code;
		});
	style
		.command("lint <path>")
		.description("Measure one image and check it against a style.")
		.option(
			"--style <id|path>",
			"Builtin id or .style.json path; defaults to vanilla.",
		)
		.option(
			"--category <name>",
			"Item category id, so its threshold overrides apply.",
		)
		.option("--mcmeta <path>", "Animation .mcmeta file for frame geometry.")
		.option("--frame-size <size>", "Animation frame size N or WxH.")
		.option("--first-frame", "Measure only the first frame of the strip.")
		.action(async (source: string, options: StyleOptions, command: Command) => {
			const globals = command.optsWithGlobals<{ json?: boolean }>();
			const code = await runStyle(
				"lint",
				source,
				options,
				globals.json === true,
				realStreams(),
			);
			process.exitCode = code;
		});
	style
		.command("audit <paths...>")
		.description("Audit a texture group for silhouette and palette drift.")
		.option("--style <id|path>", "Builtin id or .style.json path.")
		.option(
			"--baseline <path>",
			"Baseline member; defaults to the first input.",
		)
		.option(
			"--mode <mode>",
			"Audit mode: family (default) or distinct (duplicate silhouette detection).",
		)
		.option(
			"--max-overlap <permille>",
			"Distinct-only maximum silhouette IoU permille in 1..1000 (default 950).",
		)
		.option(
			"--first-frame",
			"Distinct-only: compare only the leading square frame of animation strips.",
		)
		.action(
			async (paths: string[], options: StyleOptions, command: Command) => {
				const globals = command.optsWithGlobals<{ json?: boolean }>();
				const code = await runStyle(
					"audit",
					undefined,
					{ ...options, inputs: paths },
					globals.json === true,
					realStreams(),
				);
				process.exitCode = code;
			},
		);

	const pack = program
		.command("pack")
		.description("Resource pack projects: skeleton, settings, and checks.");
	pack
		.command("build")
		.description("Build a pack project from its recipe(s).")
		.addHelpText(
			"after",
			`
Examples:
  mc-asset pack build --project ./demo-pack/mc-asset.pack.json`,
		)
		.option("--project <file>", "Project document (mc-asset.pack.json).")
		.option("--recipe <file>", "Single recipe file.")
		.option("--dry-run", "Plan only, write nothing.")
		.action(async (options: PackOptions, command: Command) => {
			const globals = command.optsWithGlobals<{ json?: boolean }>();
			const code = await runPack(
				"build",
				undefined,
				options,
				globals.json === true,
				realStreams(),
			);
			process.exitCode = code;
		});
	pack
		.command("dev [dir]")
		.description(
			"Watch a pack project, rebuild changed sources, and optionally mirror the built pack into a resource pack directory.",
		)
		.option("--project <file>", "Project document (mc-asset.pack.json).")
		.option("--recipe <file>", "Single recipe file.")
		.option(
			"--sync-to <dir>",
			"Safely mirror the built pack into this resource pack directory.",
		)
		.action(
			async (
				target: string | undefined,
				options: PackOptions,
				command: Command,
			) => {
				const globals = command.optsWithGlobals<{ json?: boolean }>();
				const code = await runPack(
					"dev",
					target,
					options,
					globals.json === true,
					realStreams(),
				);
				process.exitCode = code;
			},
		);
	pack
		.command("init <dir>")
		.description(
			"Write one project skeleton: the project document, the pack root metadata, the placeholder icon, and the resource pack directories.",
		)
		.option("--namespace <ns>", "Required resource namespace of the pack.")
		.option(
			"--minecraft-version <version>",
			"Required release version 1.19.3 through 26.3.",
		)
		.option("--name <name>", "Project name; defaults to the directory name.")
		.option("--description <text>", "Pack description; defaults to the name.")
		.option("--style <id|path>", "Builtin style id or .style.json path.")
		.option(
			"--resource-pack-version <N>",
			"Resource-pack format N or N.M, overriding the release version.",
		)
		.option(
			"--allow-minecraft-namespace",
			"Allow the reserved minecraft namespace.",
		)
		.action(async (target: string, options: PackOptions, command: Command) => {
			const globals = command.optsWithGlobals<{ json?: boolean }>();
			const code = await runPack(
				"init",
				target,
				options,
				globals.json === true,
				realStreams(),
			);
			process.exitCode = code;
		});
	pack
		.command("catalog")
		.description("List textures in a vanilla tree with mask families.")
		.requiredOption("--vanilla <path>", "Vanilla tree containing assets/.")
		.option("--category <c>", "Exact texture category filter.")
		.option("--page <n>", "Page number, starting at 1.")
		.option("--page-size <n>", "Entries per page, at most 1000.")
		.option("--include-families", "Include the mask family index.")
		.action(async (options: PackOptions, command: Command) => {
			const globals = command.optsWithGlobals<{ json?: boolean }>();
			const code = await runPack(
				"catalog",
				undefined,
				{
					...options,
					includeFamilies: options.includeFamilies === true ? true : undefined,
				},
				globals.json === true,
				realStreams(),
			);
			process.exitCode = code;
		});
	pack
		.command("extract")
		.description("Extract assets/ entries from a client jar.")
		.requiredOption("--jar <path>", "Caller-specified client jar path.")
		.requiredOption(
			"--output-dir <dir>",
			"Directory receiving assets/ entries.",
		)
		.option("--force", "Allow overwriting existing files.")
		.option("--mkdir", "Create missing parent directories.")
		.action(async (options: PackOptions, command: Command) => {
			const globals = command.optsWithGlobals<{ json?: boolean }>();
			const code = await runPack(
				"extract",
				undefined,
				options,
				globals.json === true,
				realStreams(),
			);
			process.exitCode = code;
		});
	pack
		.command("check")
		.description("Check a pack project with an ordered fix list.")
		.option("--project <file>", "Project document (mc-asset.pack.json).")
		.option("--vanilla <path>", "Vanilla tree containing assets/.")
		.action(async (options: PackOptions, command: Command) => {
			const globals = command.optsWithGlobals<{ json?: boolean }>();
			const code = await runPack(
				"check",
				undefined,
				options,
				globals.json === true,
				realStreams(),
			);
			process.exitCode = code;
		});
	pack
		.command("migrate <dir>")
		.description(
			"Migrate a resource pack to a newer release: overrides to items/, metadata, equipment paths.",
		)
		.option(
			"--from-version <version>",
			"Release version the pack targets now; inferred from pack.mcmeta when absent.",
		)
		.requiredOption("--to-version <version>", "Release version to migrate to.")
		.option("--dry-run", "Report the structured migration plan, write nothing.")
		.action(async (target: string, options: PackOptions, command: Command) => {
			const globals = command.optsWithGlobals<{ json?: boolean }>();
			const code = await runPack(
				"migrate",
				target,
				options,
				globals.json === true,
				realStreams(),
			);
			process.exitCode = code;
		});
	pack
		.command("fix <dir>")
		.description("Apply deterministic safe repairs to a resource pack.")
		.option("--metadata", "Create a missing pack.mcmeta.")
		.option(
			"--naming",
			"Fix non-compliant references that have an existing lowercase target.",
		)
		.option(
			"--optimize",
			"Re-encode PNGs only when the result is pixel-lossless and smaller.",
		)
		.option(
			"--minecraft-version <version>",
			"Format to pin when creating a missing pack.mcmeta.",
		)
		.option("--dry-run", "Report the repair plan, write nothing.")
		.action(async (target: string, options: PackOptions, command: Command) => {
			const globals = command.optsWithGlobals<{ json?: boolean }>();
			const code = await runPack(
				"fix",
				target,
				options,
				globals.json === true,
				realStreams(),
			);
			process.exitCode = code;
		});
	pack
		.command("package")
		.description("Package a built pack directory into a reproducible zip.")
		.option("--project <file>", "Project document (mc-asset.pack.json).")
		.requiredOption("--output <file.zip>", "Explicit .zip output path.")
		.option("--force", "Allow overwriting an existing output file.")
		.option("--mkdir", "Create missing parent directories.")
		.action(async (options: PackOptions, command: Command) => {
			const globals = command.optsWithGlobals<{ json?: boolean }>();
			const code = await runPack(
				"package",
				undefined,
				options,
				globals.json === true,
				realStreams(),
			);
			process.exitCode = code;
		});

	program
		.command("recolor <source>")
		.description("Recolor an editable .mcpx source with a builtin material.")
		.option("--material <name>", "Builtin material id.")
		.option("--family <name>", "Palette family id to recolor with.")
		.option(
			"--style <id|path>",
			"Style preset id or .style.json file path (defaults to vanilla).",
		)
		.option("--region <id>", "Limit the write to one region id.")
		.option("--output <path>", "Explicit PNG output file path.")
		.option("--stdout", "Write PNG bytes to stdout.")
		.option("--source <path>", "Write the editable .mcpx source file.")
		.option("--force", "Allow overwriting an existing output file.")
		.option("--mkdir", "Create missing parent directories.")
		.option(
			"--in-place",
			"Rewrite the input .mcpx (implies force for that target).",
		)
		.option("--input <path>", "Input path used with --in-place.")
		.option(
			"--profile <name>",
			"Asset profile (generic, minecraft:item, minecraft:block, minecraft:gui, minecraft:particle).",
		)
		.option(
			"--selection <scope>",
			"Scope pixel writes (rect:<x>,<y>,<w>,<h>, region:<id>, alpha:, color:, connected:, or a JSON expression starting with {).",
		)
		.action(
			async (source: string, options: RecolorOptions, command: Command) => {
				const globals = command.optsWithGlobals<{ json?: boolean }>();
				const code = await runRecolor(
					source,
					options,
					globals.json === true,
					realStreams(),
				);
				process.exitCode = code;
			},
		);

	program
		.command("build [source]")
		.description("Build a .mcpx source file (or stdin) into PNG and/or .mcpx.")
		.addHelpText(
			"after",
			`
Examples:
  mc-asset build sprite.mcpx --output sprite.png
  mc-asset build sprite.mcpx --operations ops.json --output edited.png`,
		)
		.option("--stdin", "Read the .mcpx source from stdin.")
		.option("--output <path>", "Explicit PNG output file path.")
		.option("--stdout", "Write PNG bytes to stdout.")
		.option("--source <path>", "Write the re-serialized .mcpx source file.")
		.option("--force", "Allow overwriting an existing output file.")
		.option("--mkdir", "Create missing parent directories.")
		.option(
			"--in-place",
			"Rewrite the input .mcpx with the new source (implies force for that target).",
		)
		.option("--input <path>", "Input path used with --in-place.")
		.option(
			"--profile <name>",
			"Asset profile (generic, minecraft:item, minecraft:block, minecraft:gui, minecraft:particle).",
		)
		.option(
			"--operations <path>",
			'Batch operations JSON file ("-" reads stdin).',
		)
		.option(
			"--watch",
			"Re-run when the source or operations file changes; stop with Ctrl+C (SIGINT).",
		)
		.action(
			async (
				source: string | undefined,
				options: BuildOptions,
				command: Command,
			) => {
				const globals = command.optsWithGlobals<{ json?: boolean }>();
				const json = globals.json === true;
				const streams = realStreams();
				const watch = options.watch === true;
				const paths = watchPathsOf([
					options.stdin === true
						? undefined
						: watchableInput(source, options.input, "build"),
					options.operations,
				]);
				const runOptions = watchOptions(options, watch);
				process.exitCode = await runWithWatch({
					enabled: watch,
					paths,
					run: () => runBuild(source, runOptions, json, streams),
					report: watchReport(streams, json, options.stdout === true),
				});
			},
		);

	program
		.command("pixelize <image>")
		.description("Run a reference image through the pixelize pipeline.")
		.option("--size <size>", "Output size: 16, 32, 64, 128, or WxH.")
		.option(
			"--preset <name>",
			"Processing preset: item, block, generic, gui, particle.",
		)
		.option(
			"--key-background <color>",
			"Background key for tolerance removal: auto or #RRGGBB.",
		)
		.option(
			"--key-tolerance <0..64>",
			"Chebyshev tolerance for --key-background (default 16).",
		)
		.option(
			"--colors <N>",
			"Quantize color budget override (1-4096); default is the preset budget.",
		)
		.option("--output <path>", "Explicit PNG output file path.")
		.option("--stdout", "Write PNG bytes to stdout.")
		.option("--source <path>", "Write the editable .mcpx source file.")
		.option("--force", "Allow overwriting an existing output file.")
		.option("--mkdir", "Create missing parent directories.")
		.option(
			"--in-place",
			"Write the PNG back to the input path (implies force for that target).",
		)
		.option("--input <path>", "Input path used with --in-place.")
		.option(
			"--profile <name>",
			"Asset profile (generic, minecraft:item, minecraft:block, minecraft:gui, minecraft:particle).",
		)
		.option(
			"--selection <scope>",
			"Rejected with pixelize (ARGUMENT_CONFLICT).",
		)
		.action(
			async (
				image: string,
				options: PixelizeCommandOptions,
				command: Command,
			) => {
				const globals = command.optsWithGlobals<{ json?: boolean }>();
				const code = await runPixelizeCommand(
					image,
					options,
					globals.json === true,
					realStreams(),
				);
				process.exitCode = code;
			},
		);

	program
		.command("variant <source>")
		.description("Recolor an editable .mcpx source into per-material variants.")
		.option("--materials <list>", "Comma-separated builtin material ids.")
		.option("--families <list>", "Comma-separated palette family ids.")
		.option(
			"--style <id|path>",
			"Style preset id or .style.json file path (defaults to vanilla).",
		)
		.option(
			"--selection <scope>",
			"Scope pixel writes (rect:<x>,<y>,<w>,<h>, region:<id>, alpha:, color:, connected:, or a JSON expression starting with {).",
		)
		.option("--region <id>", "Limit the write to one region id.")
		.option(
			"--name-template <template>",
			"Output filename template using {stem} and {name} (default: {stem}_{name}).",
		)
		.option("--output-dir <path>", "Required explicit output directory.")
		.option("--output <path>", "Rejected on variant (ARGUMENT_CONFLICT).")
		.option("--force", "Allow overwriting existing variant files.")
		.option("--mkdir", "Create missing parent directories.")
		.option(
			"--profile <name>",
			"Asset profile (generic, minecraft:item, minecraft:block, minecraft:gui, minecraft:particle).",
		)
		.action(
			async (source: string, options: VariantOptions, command: Command) => {
				const globals = command.optsWithGlobals<{ json?: boolean }>();
				const code = await runVariant(
					source,
					options,
					globals.json === true,
					realStreams(),
				);
				process.exitCode = code;
			},
		);

	program
		.command("tile <input>")
		.description(
			"Analyze block-texture seams and repetition; optionally write a corrected tile or an NxN preview PNG.",
		)
		.option("--preview <size>", "Repeat preview size: 2x2, 4x4, or 8x8.")
		.option(
			"--edge-match <axis>",
			"Align seam edge pixels: horizontal, vertical, or both.",
		)
		.option(
			"--brightness-match <axis>",
			"Align seam edge brightness: horizontal, vertical, or both.",
		)
		.option("--output <path>", "Explicit PNG output file path.")
		.option("--stdout", "Write PNG bytes to stdout.")
		.option("--force", "Allow overwriting an existing output file.")
		.option("--mkdir", "Create missing parent directories.")
		.option("--input <path>", "Input path aliasing the positional input.")
		.option(
			"--profile <name>",
			"Asset profile (generic, minecraft:item, minecraft:block, minecraft:gui, minecraft:particle).",
		)
		.action(async (input: string, options: TileOptions, command: Command) => {
			const globals = command.optsWithGlobals<{ json?: boolean }>();
			const code = await runTile(
				input,
				options,
				globals.json === true,
				realStreams(),
			);
			process.exitCode = code;
		});

	program
		.command("generate <pattern>")
		.description(
			"Synthesize a deterministic pattern swatch from a palette and seed.",
		)
		.option("--size <size>", "Required canvas size: N or WxH.")
		.option(
			"--palette <name|path>",
			"Required builtin material id or .mcpx palette path.",
		)
		.option("--seed <int>", "Required integer seed in [0, 4294967295].")
		.option("--output <path>", "Explicit PNG output file path.")
		.option("--stdout", "Write PNG bytes to stdout.")
		.option("--source <path>", "Write the editable .mcpx source file.")
		.option("--force", "Allow overwriting an existing output file.")
		.option("--mkdir", "Create missing parent directories.")
		.option(
			"--profile <name>",
			"Asset profile (generic, minecraft:item, minecraft:block, minecraft:gui, minecraft:particle).",
		)
		.action(
			async (pattern: string, options: GenerateOptions, command: Command) => {
				const globals = command.optsWithGlobals<{ json?: boolean }>();
				const code = await runGenerate(
					pattern,
					options,
					globals.json === true,
					realStreams(),
				);
				process.exitCode = code;
			},
		);

	program
		.command("preview <input>")
		.description(
			"Preview an image as an ASCII document, palette map, scaled PNG, nine-slice report, contact sheet, block/inventory context, or a side-by-side comparison.",
		)
		.option(
			"--ascii",
			"Report the flattened canvas as a .grid-compatible ASCII document.",
		)
		.option("--palette-map", "Report the palette map JSON.")
		.option(
			"--scale <N>",
			"Integer nearest-neighbor upscale factor; needs --output or --stdout.",
		)
		.option(
			"--nine-slice",
			"Report the mcmeta nine-slice geometry, or write a 1:1 border-guide PNG with --output or --stdout; needs --mcmeta.",
		)
		.option(
			"--contact-sheet",
			"Write a labeled contact sheet PNG from --inputs; repeatable with {page} paging.",
		)
		.option("--inputs <paths...>", "Contact-sheet input image paths in order.")
		.option("--columns <n>", "Contact-sheet grid columns, 1 to 16.")
		.option("--background <name>", "Contact-sheet background: dark or light.")
		.option("--pair-mode <mode>", "Contact-sheet pairing: none or sequential.")
		.option(
			"--context <mode>",
			"Context preview: block (3x3 ring) or inventory (beveled item slot).",
		)
		.option(
			"--neighbor <path>",
			"Block context neighbor image; repeatable, up to eight in row-major order.",
			(value: string, previous: string[]) => [...previous, value],
			[] as string[],
		)
		.option(
			"--context-backfill <name>",
			"Unfilled context cells: gray (default) or procedural.",
		)
		.option("--seed <int>", "Seed for procedural context backfill (default 0).")
		.option(
			"--compare-with <path>",
			"Reference image for a side-by-side difference preview and metric report.",
		)
		.option(
			"--view-scale <N>",
			"Integer nearest-neighbor panel scale for context and comparison previews (1 to 16).",
		)
		.option(
			"--mcmeta <path>",
			"Explicit mcmeta path for --nine-slice; a sibling file is never derived.",
		)
		.option("--output <path>", "Explicit PNG output file path.")
		.option("--stdout", "Write PNG bytes to stdout.")
		.option("--force", "Allow overwriting an existing output file.")
		.option("--mkdir", "Create missing parent directories.")
		.option("--input <path>", "Input path aliasing the positional input.")
		.option(
			"--profile <name>",
			"Asset profile (generic, minecraft:item, minecraft:block, minecraft:gui, minecraft:particle).",
		)
		.action(
			async (
				input: string,
				options: PreviewOptions & { neighbor?: string[] | undefined },
				command: Command,
			) => {
				const globals = command.optsWithGlobals<{ json?: boolean }>();
				const code = await runPreview(
					input,
					{ ...options, neighbors: options.neighbor },
					globals.json === true,
					realStreams(),
				);
				process.exitCode = code;
			},
		);

	const animate = program
		.command("animate")
		.description(
			"FrameSet animation: pack / sweep / unpack / reorder / resize / validate / preview / build.",
		);
	animate
		.command("pack")
		.description("Pack a frames directory into a sprite sheet PNG.")
		.option("--frames-dir <dir>", "Frames directory (one .mcpx per frame).")
		.option("--layout <layout>", "Sheet layout: vertical, horizontal, grid.")
		.option("--columns <N>", "Grid column count (required with grid).")
		.option("--output <path>", "Explicit PNG output file path.")
		.option("--stdout", "Write PNG bytes to stdout.")
		.option("--force", "Allow overwriting an existing output file.")
		.option("--mkdir", "Create missing parent directories.")
		.option(
			"--profile <name>",
			"Asset profile (generic, minecraft:item, minecraft:block, minecraft:gui, minecraft:particle).",
		)
		.action(async (options: AnimateOptions, command: Command) => {
			const globals = command.optsWithGlobals<{ json?: boolean }>();
			const code = await runAnimate(
				"pack",
				undefined,
				options,
				globals.json === true,
				realStreams(),
			);
			process.exitCode = code;
		});
	animate
		.command("sweep <input>")
		.description(
			"Sweep a highlight band across one still image into a vertical sheet PNG.",
		)
		.option(
			"--style <id|path>",
			"Style preset id or .style.json path (default vanilla).",
		)
		.option("--angle <degrees>", "Band angle: 45, 90, 135, or 180.")
		.option("--width <N>", "Band width in pixels, 1 to 8.")
		.option("--color <#RRGGBB>", "Opaque band colour.")
		.option(
			"--frames <N>",
			"Frame count including the untouched first frame, 1 to 64.",
		)
		.option("--frametime <N>", "Ticks per frame of the generated document.")
		.option("--hold-ticks <N>", "Ticks the first frame rests for.")
		.option("--output <path>", "Explicit PNG output file path.")
		.option("--stdout", "Write PNG bytes to stdout.")
		.option(
			"--output-mcmeta <path>",
			"Optional companion .mcmeta output file path.",
		)
		.option("--force", "Allow overwriting an existing output file.")
		.option("--mkdir", "Create missing parent directories.")
		.option(
			"--profile <name>",
			"Asset profile (generic, minecraft:item, minecraft:block, minecraft:gui, minecraft:particle).",
		)
		.action(
			async (input: string, options: AnimateOptions, command: Command) => {
				const globals = command.optsWithGlobals<{ json?: boolean }>();
				const code = await runAnimate(
					"sweep",
					input,
					options,
					globals.json === true,
					realStreams(),
				);
				process.exitCode = code;
			},
		);
	animate
		.command("unpack <sheet>")
		.description("Unpack a sprite sheet PNG into a frames directory.")
		.option("--layout <layout>", "Sheet layout: vertical, horizontal, grid.")
		.option("--frame-size <size>", "Frame size: N or WxH.")
		.option("--columns <N>", "Grid column count (required with grid).")
		.option(
			"--format <format>",
			"Per-frame output format: mcpx (default) or png.",
		)
		.option("--output-dir <path>", "Required explicit output directory.")
		.option("--output <path>", "Rejected on unpack (ARGUMENT_CONFLICT).")
		.option(
			"--mcmeta <path>",
			"Explicit mcmeta path for the frame geometry guard; a sibling file is never derived.",
		)
		.option("--force", "Allow overwriting existing frame files.")
		.option("--mkdir", "Create missing parent directories.")
		.option(
			"--profile <name>",
			"Asset profile (generic, minecraft:item, minecraft:block, minecraft:gui, minecraft:particle).",
		)
		.action(
			async (sheet: string, options: AnimateOptions, command: Command) => {
				const globals = command.optsWithGlobals<{ json?: boolean }>();
				const code = await runAnimate(
					"unpack",
					sheet,
					options,
					globals.json === true,
					realStreams(),
				);
				process.exitCode = code;
			},
		);
	animate
		.command("reorder")
		.description("Reorder a frames directory with an explicit permutation.")
		.option("--frames-dir <dir>", "Frames directory (one .mcpx per frame).")
		.option("--order <list>", "Permutation of [0, count), e.g. 2,0,1.")
		.option("--output-dir <path>", "Required explicit output directory.")
		.option("--output <path>", "Rejected on reorder (ARGUMENT_CONFLICT).")
		.option("--force", "Allow overwriting existing frame files.")
		.option("--mkdir", "Create missing parent directories.")
		.option(
			"--profile <name>",
			"Asset profile (generic, minecraft:item, minecraft:block, minecraft:gui, minecraft:particle).",
		)
		.action(async (options: AnimateOptions, command: Command) => {
			const globals = command.optsWithGlobals<{ json?: boolean }>();
			const code = await runAnimate(
				"reorder",
				undefined,
				options,
				globals.json === true,
				realStreams(),
			);
			process.exitCode = code;
		});
	animate
		.command("resize")
		.description("Resize every frame in a frames directory.")
		.option("--frames-dir <dir>", "Frames directory (one .mcpx per frame).")
		.option("--frame-size <size>", "Target frame size: N or WxH.")
		.option(
			"--resize-mode <mode>",
			"Resize sampling (nearest, box, pixel-aware). Default nearest.",
		)
		.option("--output-dir <path>", "Required explicit output directory.")
		.option("--output <path>", "Rejected on resize (ARGUMENT_CONFLICT).")
		.option("--force", "Allow overwriting existing frame files.")
		.option("--mkdir", "Create missing parent directories.")
		.option(
			"--profile <name>",
			"Asset profile (generic, minecraft:item, minecraft:block, minecraft:gui, minecraft:particle).",
		)
		.action(async (options: AnimateOptions, command: Command) => {
			const globals = command.optsWithGlobals<{ json?: boolean }>();
			const code = await runAnimate(
				"resize",
				undefined,
				options,
				globals.json === true,
				realStreams(),
			);
			process.exitCode = code;
		});
	animate
		.command("validate [sheet]")
		.description(
			"Read-only geometry check of a frames directory or a sheet plus mcmeta.",
		)
		.option("--frames-dir <dir>", "Frames directory (one .mcpx per frame).")
		.option(
			"--frame-size <size>",
			"Sheet frame size N or WxH; inferred from --mcmeta or square division when omitted.",
		)
		.option(
			"--deltas",
			"Report adjacent frame changed-pixel counts and the loop seam delta.",
		)
		.option(
			"--mcmetas <paths>",
			"Semicolon-separated .mcmeta timelines for the shared LCM cycle (validate only).",
			collectPaths,
		)
		.option(
			"--mcmeta <path>",
			"Explicit mcmeta path for the frame correspondence check; a sibling file is never derived.",
		)
		.option("--output <path>", "Rejected: reports take no file flags.")
		.option("--stdout", "Rejected: reports take no file flags.")
		.option("--output-dir <path>", "Rejected: reports take no file flags.")
		.option("--force", "Rejected: reports take no file flags.")
		.option("--mkdir", "Rejected: reports take no file flags.")
		.option(
			"--profile <name>",
			"Asset profile (generic, minecraft:item, minecraft:block, minecraft:gui, minecraft:particle).",
		)
		.action(
			async (
				sheet: string | undefined,
				options: AnimateOptions,
				command: Command,
			) => {
				const globals = command.optsWithGlobals<{ json?: boolean }>();
				const code = await runAnimate(
					"validate",
					sheet,
					options,
					globals.json === true,
					realStreams(),
				);
				process.exitCode = code;
			},
		);
	animate
		.command("preview [sheet]")
		.description(
			"Read-only animation structure report, sheet ASCII, or APNG from a sheet + .mcmeta.",
		)
		.option("--frames-dir <dir>", "Frames directory (one .mcpx per frame).")
		.option(
			"--frame-size <size>",
			"Sheet frame size N or WxH; inferred from --mcmeta or square division when omitted.",
		)
		.option("--layout <layout>", "Sheet layout: vertical, horizontal, grid.")
		.option("--columns <N>", "Grid column count (required with grid).")
		.option("--ascii", "Sheet pixels as a .grid-compatible ASCII document.")
		.option(
			"--format <format>",
			"Preview format: sheet (default) or a playable APNG.",
		)
		.option(
			"--scale <N>",
			"Nearest-neighbour scale from 1 to 16 for APNG frames (default 1).",
		)
		.option(
			"--mcmeta <path>",
			"Explicit .mcmeta for APNG timing, frame order, and interpolation.",
		)
		.option(
			"--output <path>",
			"Optional sheet PNG; without it nothing is written.",
		)
		.option("--stdout", "Rejected: reports take no file flags.")
		.option("--output-dir <path>", "Rejected: reports take no file flags.")
		.option("--force", "Rejected: reports take no file flags.")
		.option("--mkdir", "Rejected: reports take no file flags.")
		.option(
			"--profile <name>",
			"Asset profile (generic, minecraft:item, minecraft:block, minecraft:gui, minecraft:particle).",
		)
		.action(
			async (
				sheet: string | undefined,
				options: AnimateOptions,
				command: Command,
			) => {
				const globals = command.optsWithGlobals<{ json?: boolean }>();
				const code = await runAnimate(
					"preview",
					sheet,
					options,
					globals.json === true,
					realStreams(),
				);
				process.exitCode = code;
			},
		);
	animate
		.command("build")
		.description(
			"Pack frames to a vertical sheet PNG, emit its .mcmeta, and optionally an APNG preview.",
		)
		.option(
			"--grids <path...>",
			"Explicit .grid frame files in order (repeatable, or a single space-separated list).",
		)
		.option(
			"--frames-dir <dir>",
			"Frames directory of .grid/.png/.mcpx frames in natural order.",
		)
		.option("--output <path>", "Vertical sheet PNG output.")
		.option("--output-mcmeta <path>", "Generated .mcmeta output.")
		.option("--output-apng <path>", "Optional APNG preview output.")
		.option("--frametime <N>", "Ticks per frame (default 1).")
		.option("--interpolate", "Blend between frames in the document and APNG.")
		.option("--preset <name>", "Timeline preset: linear or hold-last.")
		.option("--hold-ticks <N>", "Hold ticks for the hold-last preset.")
		.option("--frames <list>", "Explicit frame list, e.g. 0,1,1,2 or 0:3,1:2.")
		.option(
			"--scale <N>",
			"Nearest-neighbour scale from 1 to 16 for the APNG preview.",
		)
		.option("--force", "Overwrite existing outputs.")
		.option("--mkdir", "Create missing parent directories.")
		.option("--stdout", "Rejected: build writes files, never stdout.")
		.option(
			"--output-dir <path>",
			"Rejected: build takes explicit file outputs.",
		)
		.option(
			"--profile <name>",
			"Asset profile (generic, minecraft:item, minecraft:block, minecraft:gui, minecraft:particle).",
		)
		.action(async (options: AnimateOptions, command: Command) => {
			const globals = command.optsWithGlobals<{ json?: boolean }>();
			const code = await runAnimate(
				"build",
				undefined,
				options,
				globals.json === true,
				realStreams(),
			);
			process.exitCode = code;
		});

	program
		.command("inspect <input>")
		.description(
			"Inspect structure or the composited view of an image or .mcpx source (read-only, no artifact files).",
		)
		.option(
			"--mode <mode>",
			'Inspect mode: "structure" (default), "view", or "symmetry".',
		)
		.option(
			"--axis <axis>",
			"Symmetry-only axis: anti-diagonal, diagonal, vertical (default), horizontal, or radial.",
		)
		.option(
			"--first-frame",
			"Symmetry-only: measure the leading square frame of an animation strip.",
		)
		.option(
			"--crop <scope>",
			"View-only crop scope (rect:<x>,<y>,<w>,<h>, region:<id>, alpha:, color:, connected:, or a JSON expression starting with {).",
		)
		.option(
			"--scale <N>",
			"View-only integer upscale factor in [1, 16] with nearest sampling (default 1).",
		)
		.option("--output <path>", "Rejected: reports take no file flags.")
		.option("--stdout", "Rejected: reports take no file flags.")
		.option("--source <path>", "Rejected: reports take no file flags.")
		.option("--force", "Rejected: reports take no file flags.")
		.option("--mkdir", "Rejected: reports take no file flags.")
		.option("--in-place", "Rejected: reports take no file flags.")
		.option("--input <path>", "Rejected: reports take no file flags.")
		.option("--profile <name>", "Rejected: reports take no profile flag.")
		.action(
			async (input: string, options: InspectOptions, command: Command) => {
				const globals = command.optsWithGlobals<{ json?: boolean }>();
				const code = await runInspect(
					input,
					options,
					globals.json === true,
					realStreams(),
				);
				process.exitCode = code;
			},
		);

	const mcp = program
		.command("mcp")
		.description("Start the MCP server over stdio (tool surface for agents).")
		.option(
			"--toolsets <list>",
			"Load only these tool groups: core, textures, models, pack (repeatable or comma-separated; default all).",
			(value: string, previous: string[] | undefined): string[] => [
				...(previous ?? []),
				value,
			],
		);
	mcp
		.command("config <client>")
		.description(
			"Print a copy-paste MCP config snippet (claude-code, claude-desktop, cursor, opencode).",
		)
		.action(async (client: string, _options: unknown, command: Command) => {
			const globals = command.optsWithGlobals<{ json?: boolean }>();
			process.exitCode = await runMcpConfig(
				client,
				globals.json === true,
				streams,
			);
		});
	mcp.action(async (options: { toolsets?: string[] }) => {
		const code = await runMcpServer(options.toolsets);
		process.exitCode = code;
	});

	program
		.command("optimize [input...]")
		.description(
			"Losslessly re-encode PNGs into the smallest exact encoding, or keep the source when nothing is smaller.",
		)
		.addHelpText(
			"after",
			`
Examples:
  mc-asset optimize sprite.png --dry-run
  mc-asset optimize --input-dir ./textures --recursive --output-dir ./optimized --mkdir`,
		)
		.option("--input-dir <dir>")
		.option("--recursive")
		.option("--output <path>")
		.option("--output-dir <dir>")
		.option("--stdout")
		.option("--dry-run")
		.option("--mode <mode>", "Exact encoding mode", "auto")
		.option("--ancillary <policy>", "Metadata policy", "preserve")
		.option("--force")
		.option("--mkdir")
		.action(async (input, options, command) => {
			process.exitCode = await runOptimize(
				input,
				options,
				command.optsWithGlobals().json === true,
				streams,
			);
		});
	program
		.command("compare <before> <after>")
		.description(
			"Compare two same-size PNGs; --mode reference compares silhouettes across sizes.",
		)
		.option("--output <path>", "Explicit diagnostic .png path.")
		.option("--stdout", "Write diagnostic PNG to stdout.")
		.option("--scale <N>", "Nearest scale from 1 to 16.")
		.option("--force", "Replace an existing output.")
		.option("--mkdir", "Create missing output parents.")
		.option(
			"--mode <mode>",
			"Comparison mode: reference aligns different sizes and scores silhouette IoU.",
		)
		.option(
			"--background-key <color>",
			"Reference backdrop key for --mode reference: auto or #RRGGBB.",
		)
		.option(
			"--background-key-tolerance <0..64>",
			"Chebyshev tolerance for --background-key (default 16).",
		)
		.option(
			"--image <layout>",
			"Reference visual layout: overlay or side-by-side.",
		)
		.action(
			async (
				before: string,
				after: string,
				options: CompareCliOptions,
				current: Command,
			) => {
				process.exitCode = await runCompare(
					before,
					after,
					options,
					current.optsWithGlobals().json === true,
					streams,
				);
			},
		);
	const mcmeta = program
		.command("mcmeta")
		.description(
			"Generate a .mcmeta animation or GUI scaling document from a PNG.",
		);
	for (const mode of ["animation", "gui"] as const) {
		const command = mcmeta
			.command(`${mode} <png>`)
			.description(
				mode === "animation"
					? "Write an animation section for a sprite sheet."
					: "Write a gui.scaling section sized from the PNG.",
			);
		if (mode === "animation") {
			command
				.option(
					"--frame-size <size>",
					"Frame size: N or WxH (default: inferred square frames when the height divides by the width).",
				)
				.option(
					"--frametime <N>",
					"Ticks per frame, a positive integer (default 1).",
				)
				.option(
					"--frames <json>",
					"Playback order: JSON array of indices and/or {index,time} objects.",
				)
				.option(
					"--preset <preset>",
					"Timeline shape: hold-and-sweep, ping-pong, or pulse; conflicts with --frames.",
				)
				.option(
					"--hold-ticks <N>",
					"Ticks the first frame rests for with --preset.",
				)
				.option("--interpolate", "Blend between frames.");
		} else {
			command
				.option("--type <type>", "Scaling type: stretch, tile, or nine_slice.")
				.option(
					"--border <N|json>",
					"nine_slice border: N or {left,top,right,bottom}.",
				)
				.option("--stretch-inner", "nine_slice only: stretch the inner bands.");
		}
		command
			.option(
				"--minecraft-version <v>",
				"Minecraft version",
				singleUseOption("--minecraft-version"),
			)
			.option(
				"--resource-pack-version <v>",
				"Pack version",
				singleUseOption("--resource-pack-version"),
			)
			.option("--output <path>", "Explicit .mcmeta output file path.")
			.option("--stdout", "Write the document to stdout.")
			.option("--force", "Replace an existing output file as a whole.")
			.option("--mkdir", "Create missing parent directories.")
			.action(
				async (png: string, options: McmetaCliOptions, current: Command) => {
					process.exitCode = await runMcmeta(
						mode as McmetaMode,
						png,
						options,
						current.optsWithGlobals().json === true,
						streams,
					);
				},
			);
	}
	program
		.command("particle <frames>")
		.description(
			"Generate a particle definition and its frame textures from a directory of PNG/.mcpx frames or one frame file.",
		)
		.option("--id <id>", "Particle definition id (required).")
		.option("--namespace <namespace>", "Asset namespace (required).")
		.option(
			"--output-dir <dir>",
			"Resource pack root receiving assets/ (required).",
		)
		.option(
			"--texture-prefix <prefix>",
			"Sprite name prefix (default: the particle id).",
		)
		.option("--force", "Replace existing output files.")
		.option("--mkdir", "Create missing output directories.")
		.action(
			async (frames: string, options: ParticleCliOptions, current: Command) => {
				process.exitCode = await runParticle(
					frames,
					options,
					current.optsWithGlobals().json === true,
					streams,
				);
			},
		);
	const model = program.command("model");
	for (const mode of [
		"inspect",
		"validate",
		"create",
		"apply",
		"export",
		"preview",
		"import-bbmodel",
		"export-bbmodel",
	] as const) {
		const command = model.command(mode + (mode === "create" ? "" : " <file>"));
		if (mode !== "export-bbmodel") {
			command
				.option(
					"--minecraft-version <v>",
					"Minecraft version",
					singleUseOption("--minecraft-version"),
				)
				.option(
					"--resource-pack-version <v>",
					"Pack version",
					singleUseOption("--resource-pack-version"),
				);
		}
		if (
			mode === "inspect" ||
			mode === "validate" ||
			mode === "export" ||
			mode === "preview"
		)
			command.option("--pack <dir>");
		if (mode === "inspect" || mode === "validate" || mode === "preview")
			command
				.option("--vanilla <dir>")
				.option(
					"--dependency <dir>",
					"Dependency root",
					(value: string, previous: string[]) => [...previous, value],
					[],
				);
		if (mode === "create") command.requiredOption("--spec <file>");
		if (mode === "apply") command.requiredOption("--operations <file>");
		if (mode === "export")
			command
				.option("--binding <file>")
				.option("--item-output <file>")
				.option("--blockstate-output <file>");
		if (mode === "import-bbmodel")
			command
				.option("--output <file>", "Model JSON output path.")
				.option(
					"--textures <dir>",
					"Root for embedded PNGs, written under assets/<namespace>/textures/.",
				)
				.option("--stdout", "Write the model JSON to stdout.")
				.option("--force", "Replace an existing output file as a whole.")
				.option("--mkdir", "Create missing parent directories.");
		if (mode === "export-bbmodel")
			command
				.option("--output <file>", "Blockbench project (.bbmodel) output path.")
				.option(
					"--texture <key=path>",
					"PNG for a texture variable, or for a sprite a face names directly; repeatable.",
					(value: string, previous: string[]) => [...previous, value],
					[],
				)
				.option("--stdout", "Write the .bbmodel text to stdout.")
				.option("--force", "Replace an existing output file as a whole.")
				.option("--mkdir", "Create missing parent directories.");
		if (mode === "create" || mode === "apply" || mode === "export")
			command.option("--output <file>").option("--force").option("--mkdir");
		if (mode === "preview")
			command
				.option("--size <n>", "Panel edge: 64, 128, or 256 (default 64).")
				.option(
					"--view <view>",
					"Preview view: three-view (default) or isometric.",
				)
				.option(
					"--view-direction <direction>",
					"Isometric camera: south-east (default), south-west, north-west, or north-east.",
				)
				.option(
					"--display <slot>",
					"Game display slot: gui, firstperson_righthand, thirdperson_righthand, head, ground, or fixed.",
				)
				.option(
					"--lighting",
					"Apply the fixed per-face shade factors selected by gui_light.",
				)
				.option(
					"--tint <color>",
					"#RRGGBB colour for every face that declares tintindex.",
				)
				.option(
					"--tints <json>",
					"Inline JSON object mapping tintindex to #RRGGBB; exclusive with --tint.",
				)
				.option("--output <file>")
				.option("--force")
				.option("--mkdir")
				.option(
					"--watch",
					"Re-run when the model, pack, vanilla, or dependency files change; stop with Ctrl+C (SIGINT).",
				)
				.addHelpText(
					"after",
					`
Examples:
  mc-asset model preview shrine.json --pack ./pack --size 128 --output shrine-preview.png
  mc-asset model preview shrine.json --pack ./pack --output shrine-preview.png --watch`,
				);
		if (mode === "create" || mode === "apply" || mode === "preview")
			command.option("--stdout");
		command.action(async (...args: unknown[]) => {
			const current = args[args.length - 1] as Command;
			const input =
				mode === "create" ? undefined : (args[0] as string | undefined);
			const options = current.opts() as ModelCliOptions;
			const json = current.optsWithGlobals().json === true;
			const watch = mode === "preview" && options.watch === true;
			// --texture belongs to export-bbmodel; preview refuses it, so its
			// real inputs are the model file and the three resolution roots.
			const paths = watchPathsOf([
				input,
				options.pack,
				options.vanilla,
				...(options.dependency ?? []),
			]);
			const runOptions = watchOptions(options, watch);
			process.exitCode = await runWithWatch({
				enabled: watch,
				paths,
				run: () =>
					runModel(mode as ModelMode, input, runOptions, json, streams),
				report: watchReport(streams, json, options.stdout === true),
			});
		});
	}

	program
		.command("font <spec>")
		.description(
			"Lay icon images into grid-aligned bitmap font atlases and write the font definition, one atlas PNG per height/ascent group, and the icon-to-character table.",
		)
		.option("--output <path>", "Font definition .json output path (required).")
		.option("--atlas <path>", "Atlas .png output path; one atlas group only.")
		.option(
			"--output-dir <dir>",
			"Directory receiving one atlas .png per height/ascent group.",
		)
		.option(
			"--table <path>",
			"Icon-to-character table .json output path (required).",
		)
		.option("--force", "Allow overwriting existing output files.")
		.option("--mkdir", "Create missing parent directories.")
		.action(async (spec: string, options: FontCliOptions, command: Command) => {
			const globals = command.optsWithGlobals<{ json?: boolean }>();
			const code = await runFont(spec, options, globals.json === true, streams);
			process.exitCode = code;
		});

	const entity = program
		.command("entity")
		.description(
			"Entity box-UV layouts (the minecraft:entity profile): per-face templates, face inspection, and texture checks.",
		);
	const entityLayoutOption = [
		"--layout <id|path>",
		"Builtin layout id (player_wide, steve, player_slim, alex) or a layout .json path.",
		"player_wide",
	] as const;
	entity
		.command("inspect")
		.description("List every part and face rectangle for a layout.")
		.option(...entityLayoutOption)
		.action(async (options: EntityCliOptions, command: Command) => {
			const globals = command.optsWithGlobals<{ json?: boolean }>();
			const code = await runEntity(
				"inspect" as EntityMode,
				undefined,
				options,
				globals.json === true,
				streams,
			);
			process.exitCode = code;
		});
	entity
		.command("template")
		.description(
			"Write a face-colored template PNG and/or an editable .mcpx with one named region per face.",
		)
		.option(...entityLayoutOption)
		.option("--output <path>", "Explicit PNG output file path.")
		.option("--source <path>", "Explicit .mcpx output file path.")
		.option("--stdout", "Write PNG bytes to stdout.")
		.option(
			"--no-fill",
			"Leave face areas transparent instead of filling them with face colors.",
		)
		.option("--force", "Allow overwriting existing output files.")
		.option("--mkdir", "Create missing parent directories.")
		.action(async (options: EntityCliOptions, command: Command) => {
			const globals = command.optsWithGlobals<{ json?: boolean }>();
			const code = await runEntity(
				"template" as EntityMode,
				undefined,
				options,
				globals.json === true,
				streams,
			);
			process.exitCode = code;
		});
	entity
		.command("validate <texture>")
		.description(
			"Check a texture's size against a layout and report non-transparent pixels outside every face.",
		)
		.option(...entityLayoutOption)
		.action(
			async (texture: string, options: EntityCliOptions, command: Command) => {
				const globals = command.optsWithGlobals<{ json?: boolean }>();
				const code = await runEntity(
					"validate" as EntityMode,
					texture,
					options,
					globals.json === true,
					streams,
				);
				process.exitCode = code;
			},
		);

	entity
		.command("preview <texture>")
		.description(
			"Render four isometric views of a texture wrapped around the layout's parts as one labeled PNG.",
		)
		.option(...entityLayoutOption)
		.option("--size <n>", "Panel edge size: 64, 128, or 256.", "128")
		.option("--output <path>", "Explicit PNG output file path.")
		.option("--stdout", "Write PNG bytes to stdout.")
		.option("--force", "Allow overwriting an existing output file.")
		.option("--mkdir", "Create missing parent directories.")
		.action(
			async (texture: string, options: EntityCliOptions, command: Command) => {
				const globals = command.optsWithGlobals<{ json?: boolean }>();
				const code = await runEntity(
					"preview" as EntityMode,
					texture,
					options,
					globals.json === true,
					streams,
				);
				process.exitCode = code;
			},
		);

	program
		.command("equipment <id>")
		.description(
			"Generate an equipment definition and one armor or elytra texture template per layer entry, for the target pack format.",
		)
		.option("--namespace <namespace>", "Asset namespace (required).")
		.option(
			"--output-dir <dir>",
			"Resource pack root receiving assets/ (required).",
		)
		.option(
			"--minecraft-version <v>",
			"Minecraft version",
			singleUseOption("--minecraft-version"),
		)
		.option(
			"--resource-pack-version <v>",
			"Pack version",
			singleUseOption("--resource-pack-version"),
		)
		.option(
			"--layer <type[=texture]>",
			"Layer entry as a layer type, optionally with its texture leaf; repeat for more entries (required).",
			(value: string, previous: string[]) => [...previous, value],
			[],
		)
		.option(
			"--dyeable <type[=#RRGGBB]>",
			"Mark a layer type's entries dyeable, optionally with the undyed color; repeatable.",
			(value: string, previous: string[]) => [...previous, value],
			[],
		)
		.option(
			"--player-texture <type>",
			"Set use_player_texture on a layer type (the wings layer reads it); repeatable.",
			(value: string, previous: string[]) => [...previous, value],
			[],
		)
		.option(
			"--no-template",
			"Write the definition only, without texture templates.",
		)
		.option(
			"--no-fill",
			"Leave template face areas transparent instead of filling them with face colors.",
		)
		.option("--force", "Allow overwriting existing output files.")
		.option("--mkdir", "Create missing parent directories.")
		.action(
			async (id: string, options: EquipmentCliOptions, command: Command) => {
				const globals = command.optsWithGlobals<{ json?: boolean }>();
				process.exitCode = await runEquipment(
					id,
					options,
					globals.json === true,
					streams,
				);
			},
		);

	program
		.command("codegen <packDir>")
		.description(
			"Generate compile-time constants for a resource pack's assets as Java, Kotlin, or Rust source.",
		)
		.addHelpText(
			"after",
			`
Examples:
  mc-asset codegen ./pack --target java --out ./gen --package com.example.pack
  mc-asset codegen ./pack --target rust --out ./gen --module pack_assets --mkdir
  mc-asset codegen ./pack --target kotlin --out ./gen --class-name PackIds --force --json
The pack root is only read; the generated source file is the only write.
An existing target file is refused (OUTPUT_EXISTS) unless --force is given,
and a missing parent directory needs --mkdir.`,
		)
		.requiredOption(
			"--target <target>",
			"Target language: java, kotlin, or rust.",
			singleUseOption("--target"),
		)
		.requiredOption(
			"--out <dir>",
			"Directory receiving the generated source file.",
			singleUseOption("--out"),
		)
		.option(
			"--package <name>",
			"Java and Kotlin package name (default: mcasset.generated).",
		)
		.option(
			"--module <name>",
			"Rust module name, which is also the file stem (default: mc_assets).",
		)
		.option(
			"--class-name <name>",
			"Java and Kotlin top-level type name (default: PackAssets).",
		)
		.option("--force", "Replace an existing generated file.")
		.option("--mkdir", "Create missing parent directories.")
		.action(
			async (packDir: string, options: CodegenCliOptions, command: Command) => {
				const globals = command.optsWithGlobals<{ json?: boolean }>();
				process.exitCode = await runCodegen(
					packDir,
					options,
					globals.json === true,
					streams,
				);
			},
		);

	program
		.command("studio <path>")
		.description(
			"Serve a local workbench on 127.0.0.1 that previews a texture, model, or resource pack live, with opt-in pixel editing.",
		)
		.addHelpText(
			"after",
			`
Examples:
  mc-asset studio ./pack --open
  mc-asset studio sprite.mcpx --port 4310
  mc-asset studio ./src --allow-write`,
		)
		.option(
			"--port <n>",
			"Port on 127.0.0.1 (0, the default, picks a free port).",
			singleUseOption("--port"),
		)
		.option("--open", "Open the workbench in the default browser.")
		.option(
			"--allow-write",
			"Enable pixel editing that writes .mcpx / .grid sources and GUI .mcmeta borders back to disk.",
		)
		.action(async (path: string, options: StudioOptions, command: Command) => {
			const globals = command.optsWithGlobals<{ json?: boolean }>();
			const code = await runStudio(
				path,
				options,
				globals.json === true,
				realStreams(),
			);
			process.exitCode = code;
		});
	const skills = program
		.command("skills")
		.description(
			"Manage the agent skills bundled with mc-asset (use skills install).",
		);
	skills
		.command("install")
		.description(
			"Install the bundled mc-asset and minecraft-pixel-art skills into an agent skills directory.",
		)
		.addHelpText(
			"after",
			`
Examples:
  mc-asset skills install --target claude
  mc-asset skills install --target all --scope user --force
  mc-asset skills install --target opencode --dir ./my-project --json
Targets: claude=.claude/skills, agents=.agents/skills, agent=.agent/skills,
opencode=.opencode/skills, gemini=.gemini/skills, all=all five.
Project scope is relative to --dir or the working directory; user scope is relative to the home directory.
Existing skill directories are refused (OUTPUT_EXISTS) unless --force is given.
			`,
		)
		.requiredOption(
			"--target <target>",
			"Target agent: claude, agents, agent, opencode, gemini, or all.",
		)
		.option(
			"--scope <scope>",
			"Scope: project (default, relative to --dir or the working directory) or user (home directory).",
			"project",
		)
		.option(
			"--dir <path>",
			"Base directory for project scope (default: working directory).",
		)
		.option(
			"--force",
			"Replace existing skill directories instead of refusing with OUTPUT_EXISTS.",
		)
		.action(async (options: SkillsInstallOptions, command: Command) => {
			const globals = command.optsWithGlobals<{ json?: boolean }>();
			process.exitCode = await runSkillsInstall(
				options,
				globals.json === true,
				streams,
			);
		});
	skills.action(async (_options: unknown, command: Command) => {
		command.outputHelp();
	});
	program
		.command("completion <shell>")
		.description("Print a shell completion script (bash, zsh, or fish).")
		.action(async (shell: string, _options: unknown, command: Command) => {
			const globals = command.optsWithGlobals<{ json?: boolean }>();
			process.exitCode = await runCompletion(
				shell,
				globals.json === true,
				streams,
			);
		});

	for (const command of program.commands) {
		const group = HELP_GROUP_BY_COMMAND[command.name()];
		if (group !== undefined) command.helpGroup(group);
	}

	// Commander creates its `help` command lazily without a help group, which
	// would add a tenth "Commands:" heading next to the nine categories. Make
	// it explicit with the same name/description and place it with the other
	// interface command; no option or exit behaviour changes.
	program.commandsGroup(HELP_GROUPS.AGENT_INTERFACE);
	program.helpCommand("help [command]", "display help for command");

	return program;
}
