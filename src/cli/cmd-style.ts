import { dirname, resolve as resolvePath } from "node:path";
import { McAssetError } from "../core/errors.ts";
import {
	deriveAnimationGeometry,
	extractAnimationSection,
	parseMcmetaText,
} from "../core/mcmeta.ts";
import type { PixelCanvas } from "../core/types.ts";
import {
	auditDistinctSilhouettes,
	auditTextureFamily,
	parseDistinctMaxOverlap,
} from "../style/audit.ts";
import { buildPaletteMcpx } from "../style/export-palette.ts";
import { lintStyle } from "../style/lint.ts";
import {
	buildStyleFileText,
	isStyleSource,
	resolveStyle,
} from "../style/load.ts";
import { listStylePresets } from "../style/presets.ts";
import {
	type ResolvedStyle,
	STYLE_FILE_SUFFIX,
	type StyleCreateInput,
	type StyleSummary,
} from "../style/types.ts";
import { emitCommandFailure, readInputText } from "./artifacts.ts";
import { loadRasterCanvas } from "./canvas-input.ts";
import {
	emitEnvelope,
	emitLog,
	type OutputStreams,
	routeStreams,
} from "./channels.ts";
import { successEnvelope } from "./envelope.ts";
import {
	planOutputTargetsKeepingExtension,
	writePlannedTargets,
} from "./safe-output.ts";

/**
 * `style` subcommands: list and show report styles, export-palette writes a
 * family palette as `.mcpx`, and create writes a `.style.json` document.
 * The two writing modes preflight their target before the first byte: the
 * palette refuses an output that aliases the style it read, and create
 * refuses one that aliases the style it extends.
 */

export interface StyleOptions {
	mode?: string | undefined;
	maxOverlap?: string | undefined;
	category?: string | undefined;
	family?: string | undefined;
	style?: string | undefined;
	output?: string | undefined;
	id?: string | undefined;
	name?: string | undefined;
	extends?: string | undefined;
	overrides?: Record<string, unknown> | undefined;
	force?: boolean | undefined;
	mkdir?: boolean | undefined;
	inputs?: readonly string[] | undefined;
	baseline?: string | undefined;
	mcmeta?: string | undefined;
	frameSize?: string | undefined;
	firstFrame?: boolean | undefined;
}

function firstFrameCanvas(canvas: PixelCanvas): PixelCanvas {
	const side = Math.min(canvas.width, canvas.height);
	if (
		side === canvas.height ||
		canvas.layers === undefined ||
		canvas.layers.length === 0
	)
		return canvas;
	const layers = canvas.layers.map((layer) => {
		const out = new Uint8Array(side * side * 4);
		for (let y = 0; y < side; y += 1)
			out.set(
				layer.pixels.subarray(
					y * canvas.width * 4,
					y * canvas.width * 4 + side * 4,
				),
				y * side * 4,
			);
		return { ...layer, pixels: out };
	});
	return { ...canvas, height: side, layers } as typeof canvas;
}
export function parseStyleFrameSize(raw: string): {
	width: number;
	height: number;
} {
	const match = /^(\d+)(?:x(\d+))?$/.exec(raw.trim());
	if (match === null) {
		throw new McAssetError("INVALID_ARGUMENT", `Invalid frame size: ${raw}.`, {
			frameSize: raw,
		});
	}
	const width = Number.parseInt(match[1] as string, 10);
	const height = match[2] === undefined ? width : Number.parseInt(match[2], 10);
	if (width < 1 || height < 1) {
		throw new McAssetError("INVALID_ARGUMENT", `Invalid frame size: ${raw}.`, {
			frameSize: raw,
		});
	}
	return { width, height };
}

async function resolveStyleLintFrameSize(
	options: StyleOptions,
	canvas: { width: number; height: number },
): Promise<{ width: number; height: number } | undefined> {
	if (options.frameSize !== undefined && options.frameSize !== "") {
		return parseStyleFrameSize(options.frameSize);
	}
	if (options.mcmeta !== undefined && options.mcmeta !== "") {
		const text = await readInputText(options.mcmeta, "mcmeta");
		const animation = extractAnimationSection(
			parseMcmetaText(text, options.mcmeta),
		);
		if (!animation.present) {
			throw new McAssetError(
				"INVALID_ARGUMENT",
				"mcmeta has no animation section.",
				{ path: options.mcmeta },
			);
		}
		const geometry = deriveAnimationGeometry(
			canvas.width,
			canvas.height,
			animation,
		);
		return { width: geometry.frameWidth, height: geometry.frameHeight };
	}
	return undefined;
}

export interface StylePaletteWriteRequest {
	readonly style: string;
	readonly family: string;
	readonly outputPath: string;
	readonly force: boolean;
	readonly mkdir: boolean;
	readonly baseDir?: string | undefined;
}

export interface StyleCreateWriteRequest extends StyleCreateInput {
	readonly outputPath: string;
	readonly force: boolean;
	readonly mkdir: boolean;
}

export interface StylePaletteWriteResult {
	readonly style: string;
	readonly family: string;
	readonly output: string;
}

export interface StyleCreateWriteResult {
	readonly id: string;
	readonly output: string;
}

/** Absolute form of a style source, or the empty string for a preset id. */
function styleInputPath(source: string): string {
	return isStyleSource(source) ? resolvePath(source) : "";
}

/** Export targets must carry the `.mcpx` suffix the consumers read. */
export function assertPaletteOutputPath(path: string): void {
	if (!path.toLowerCase().endsWith(".mcpx")) {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			`Palette output must end in .mcpx: ${path}.`,
			{ path },
		);
	}
}

/** Style files are recognized by their suffix, so create requires it too. */
export function assertStyleOutputPath(path: string): void {
	if (!path.toLowerCase().endsWith(STYLE_FILE_SUFFIX)) {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			`Style file must end in ${STYLE_FILE_SUFFIX}: ${path}.`,
			{ path },
		);
	}
}

async function writePlannedText(
	path: string,
	text: string,
	inputs: readonly string[],
	force: boolean,
	mkdir: boolean,
): Promise<void> {
	const plan = await planOutputTargetsKeepingExtension(
		[{ path, allowOverwrite: force }],
		{ inputs: inputs.filter((input) => input !== ""), mkdir },
	);
	await writePlannedTargets(plan, new Map([[path, text]]), { mkdir });
}

/**
 * Resolve the style, build the palette text, then write it through the
 * shared output guard. The style source is an input, so it can never be the
 * target.
 */
export async function writeStylePalette(
	request: StylePaletteWriteRequest,
): Promise<StylePaletteWriteResult> {
	assertPaletteOutputPath(request.outputPath);
	if (request.style === "") {
		throw new McAssetError("INVALID_ARGUMENT", "export-palette needs a style.");
	}
	if (request.family === "") {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			"export-palette needs a family.",
		);
	}
	const style = await resolveStyle(request.style, {
		baseDir: request.baseDir,
	});
	const text = buildPaletteMcpx(style, request.family);
	await writePlannedText(
		request.outputPath,
		text,
		[styleInputPath(request.style)],
		request.force,
		request.mkdir,
	);
	return {
		style: style.id,
		family: request.family,
		output: request.outputPath,
	};
}

/**
 * Validate the requested document, then write it through the shared output
 * guard. A create target may not be the style it extends, so the base file
 * is an input of the same preflight.
 */
export async function writeStyleFile(
	request: StyleCreateWriteRequest,
): Promise<StyleCreateWriteResult> {
	assertStyleOutputPath(request.outputPath);
	if (request.id === "") {
		throw new McAssetError("INVALID_ARGUMENT", "create needs an id.");
	}
	const baseDir = dirname(resolvePath(request.outputPath));
	const text = await buildStyleFileText(
		{
			id: request.id,
			name: request.name,
			extends: request.extends,
			overrides: request.overrides,
		},
		{ baseDir },
	);
	await writePlannedText(
		request.outputPath,
		text,
		[styleInputPath(request.extends ?? "")],
		request.force,
		request.mkdir,
	);
	return { id: request.id, output: request.outputPath };
}

function familyLine(family: string, ramp: Record<string, string>): string {
	return `family ${family} outline=${ramp.outline ?? ""} shadow=${ramp.shadow ?? ""} dark=${ramp.dark ?? ""} base=${ramp.base ?? ""} light=${ramp.light ?? ""} highlight=${ramp.highlight ?? ""}`;
}

/**
 * CLI entry for the `style` group. `list` and `show` report without
 * writing; `export-palette` and `create` require an explicit `--output` and
 * return its path.
 */
export async function runStyle(
	mode: string,
	source: string | undefined,
	options: StyleOptions,
	globalJson: boolean,
	streams: OutputStreams,
): Promise<number> {
	const route = routeStreams({ json: globalJson, stdoutArtifact: false });
	try {
		if (mode === "list") {
			if (source !== undefined && source !== "") {
				throw new McAssetError(
					"INVALID_ARGUMENT",
					"style list takes no style argument.",
					{ style: source },
				);
			}
			const presets: StyleSummary[] = listStylePresets();
			const result = { command: "style", mode: "list", presets };
			if (globalJson) {
				emitEnvelope(successEnvelope(result), streams, route);
			} else {
				emitLog(`ok style list count=${presets.length}`, streams, route);
				for (const preset of presets) {
					emitLog(`style ${preset.id} ${preset.name}`, streams, route);
				}
			}
			return 0;
		}
		if (mode === "show") {
			if (source === undefined || source === "") {
				throw new McAssetError("INVALID_ARGUMENT", "style show needs a style.");
			}
			const style: ResolvedStyle = await resolveStyle(source);
			const families = Object.keys(style.palettes);
			const result = { command: "style", mode: "show", style };
			if (globalJson) {
				emitEnvelope(successEnvelope(result), streams, route);
			} else {
				emitLog(
					`ok style show id=${style.id} families=${families.length}`,
					streams,
					route,
				);
				for (const family of families) {
					emitLog(
						familyLine(family, style.palettes[family] ?? {}),
						streams,
						route,
					);
				}
			}
			return 0;
		}
		if (mode === "export-palette") {
			if (options.output === undefined || options.output === "") {
				throw new McAssetError(
					"OUTPUT_REQUIRED",
					"style export-palette needs --output <file.mcpx>.",
				);
			}
			const written = await writeStylePalette({
				style: source ?? "",
				family: options.family ?? "",
				outputPath: options.output,
				force: options.force === true,
				mkdir: options.mkdir === true,
			});
			const result = { command: "style", mode: "export-palette", ...written };
			if (globalJson) {
				emitEnvelope(successEnvelope(result), streams, route);
			} else {
				emitLog(
					`ok style export-palette style=${written.style} family=${written.family}`,
					streams,
					route,
				);
				emitLog(`output=${written.output}`, streams, route);
			}
			return 0;
		}
		if (mode === "create") {
			if (options.output === undefined || options.output === "") {
				throw new McAssetError(
					"OUTPUT_REQUIRED",
					"style create needs --output <file.style.json>.",
				);
			}
			const written = await writeStyleFile({
				id: options.id ?? "",
				name: options.name,
				extends: options.extends,
				outputPath: options.output,
				force: options.force === true,
				mkdir: options.mkdir === true,
			});
			const result = { command: "style", mode: "create", ...written };
			if (globalJson) {
				emitEnvelope(successEnvelope(result), streams, route);
			} else {
				emitLog(`ok style create id=${written.id}`, streams, route);
				emitLog(`output=${written.output}`, streams, route);
			}
			return 0;
		}
		if (mode === "lint") {
			if (source === undefined || source === "") {
				throw new McAssetError(
					"INVALID_ARGUMENT",
					"style lint needs an image path.",
				);
			}
			const loaded = await loadRasterCanvas(source);
			const style = await resolveStyle(options.style ?? "vanilla");
			const frameSize = await resolveStyleLintFrameSize(options, loaded.canvas);
			const report = lintStyle({
				canvas: loaded.canvas,
				path: source,
				style,
				category: options.category ?? null,
				frameSize,
				firstFrame: options.firstFrame === true,
			});
			const result = { command: "style", ...report };
			if (globalJson) {
				emitEnvelope(successEnvelope(result), streams, route);
			} else {
				emitLog(
					`ok style lint path=${report.path} style=${report.style} category=${report.category ?? "-"} findings=${report.findings.length} verdict=${report.verdict}`,
					streams,
					route,
				);
				for (const finding of report.findings) {
					emitLog(
						`${finding.level} ${finding.code} measured=${finding.measured} threshold=${finding.threshold} ${finding.message}`,
						streams,
						route,
					);
				}
			}
			// An error-level finding is an asset validation failure, the same
			// outcome `validate` reports, so it shares that exit code.
			return report.verdict === "fail" ? 3 : 0;
		}
		if (mode === "audit") {
			const auditMode = options.mode ?? "family";
			if (auditMode !== "family" && auditMode !== "distinct")
				throw new McAssetError(
					"INVALID_ARGUMENT",
					"style audit --mode must be family or distinct.",
					{ mode: auditMode },
				);
			const inputPaths = options.inputs ?? [];
			if (inputPaths.length < 2) {
				throw new McAssetError(
					"INVALID_ARGUMENT",
					"style audit requires at least two input image paths.",
				);
			}
			const firstFrame = options.firstFrame === true;
			const loadedCanvases = [];
			for (const p of inputPaths) {
				const loaded = await loadRasterCanvas(p);
				loadedCanvases.push(
					firstFrame ? firstFrameCanvas(loaded.canvas) : loaded.canvas,
				);
			}
			if (auditMode === "distinct") {
				const maxOverlapPermille = parseDistinctMaxOverlap(options.maxOverlap);
				const dReport = auditDistinctSilhouettes({
					inputs: loadedCanvases,
					names: inputPaths,
					maxOverlapPermille,
				});
				const { mode: _dm, ...dRest } = dReport;
				const result = {
					command: "style",
					mode: "audit" as const,
					auditMode: "distinct" as const,
					...dRest,
				};
				if (globalJson) {
					emitEnvelope(successEnvelope(result), streams, route);
				} else {
					emitLog(
						`ok style audit mode=distinct pairs=${dReport.pairs.length} duplicates=${dReport.duplicatePairs.length} maxOverlap=${maxOverlapPermille}`,
						streams,
						route,
					);
					for (const f of dReport.findings)
						emitLog(`warning [${f.code}] ${f.message}`, streams, route);
				}
				return dReport.findings.length > 0 ? 3 : 0;
			}
			if (options.maxOverlap !== undefined && options.maxOverlap !== "")
				throw new McAssetError(
					"INVALID_ARGUMENT",
					"style audit --max-overlap applies only to --mode distinct.",
					{ mode: auditMode },
				);
			const report = auditTextureFamily({
				inputs: loadedCanvases,
				names: inputPaths,
				baselinePath: options.baseline,
			});
			const result = { command: "style", mode: "audit", ...report };
			if (globalJson) {
				emitEnvelope(successEnvelope(result), streams, route);
			} else {
				emitLog(
					`ok style audit baseline=${report.baseline} pairs=${report.pairs.length} minOverlap=${report.minOverlapPermille} minPaletteOverlap=${report.minPaletteOverlapPermille}`,
					streams,
					route,
				);
			}
			return report.findings.length > 0 ? 3 : 0;
		}
		throw new McAssetError(
			"INVALID_ARGUMENT",
			"style takes list, show, export-palette, create, lint, or audit.",
			{ mode },
		);
	} catch (error) {
		return emitCommandFailure(streams, route, globalJson, error);
	}
}
