import { basename } from "node:path";
import { addLayer, createCanvas, replaceLayerPixels } from "../core/canvas.ts";
import { buildContactSheet } from "../core/contact-sheet.ts";
import {
	buildComparisonPreview,
	buildContextPreview,
	CONTEXT_NEIGHBOR_SLOTS,
	type ContextImage,
	parseContextBackfill,
	parseContextMode,
	parseContextSeed,
	parseViewScale,
} from "../core/context-preview.ts";
import { McAssetError } from "../core/errors.ts";
import {
	deriveNineSliceRegions,
	extractGuiScaling,
	type NineSliceFinding,
	nineSliceGeometryError,
	paintNineSliceGuides,
	parseMcmetaText,
} from "../core/mcmeta.ts";
import { resize } from "../core/transform.ts";
import type { PixelCanvas, RGBA } from "../core/types.ts";
import { validateDimension } from "../core/validate.ts";
import { encodePng, flattenCanvas } from "../io/png.ts";
import { colorKeyOf } from "../mcpx/index.ts";
import {
	assertMinecraftOutputPath,
	emitCommandFailure,
	preflightArtifactTargets,
	readInputText,
	resolveArtifactTargets,
	resolveInputPath,
	type WarningNote,
	writeArtifactPayloads,
} from "./artifacts.ts";
import { buildAsciiDoc, toHex } from "./ascii-doc.ts";
import { loadEditableCanvas, loadRasterCanvas } from "./canvas-input.ts";
import {
	emitArtifact,
	emitEnvelope,
	emitLog,
	type OutputStreams,
	routeStreams,
} from "./channels.ts";
import { successEnvelope } from "./envelope.ts";
import { atomicWriteFile } from "./filesystem.ts";
import { parseProfile } from "./profiles.ts";

export interface PreviewOptions {
	ascii?: boolean | undefined;
	paletteMap?: boolean | undefined;
	scale?: string | undefined;
	nineSlice?: boolean | undefined;
	contactSheet?: boolean | undefined;
	context?: string | undefined;
	neighbors?: readonly string[] | undefined;
	contextBackfill?: string | undefined;
	seed?: string | undefined;
	compareWith?: string | undefined;
	viewScale?: string | undefined;
	inputs?: readonly string[] | undefined;
	columns?: string | undefined;
	background?: string | undefined;
	pairMode?: string | undefined;
	mcmeta?: string | undefined;
	output?: string | undefined;
	stdout?: boolean | undefined;
	force?: boolean | undefined;
	mkdir?: boolean | undefined;
	input?: string | undefined;
	profile?: string | undefined;
}

/** One list for both the missing-mode and the too-many-modes error. */
const PREVIEW_MODES =
	"--ascii, --palette-map, --scale N, --nine-slice, --contact-sheet, --context, or --compare-with";

/** Report modes take no file flags; the scale mode owns the PNG channel. */
function rejectReportFileFlags(options: PreviewOptions): void {
	if (
		(options.output !== undefined && options.output !== "") ||
		options.stdout === true ||
		options.force === true ||
		options.mkdir === true ||
		(options.input !== undefined && options.input !== "")
	) {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			"preview reports take no file flags; --scale writes the PNG.",
		);
	}
}

/** Context-only flags have no meaning in comparison mode; refuse rather than ignore. */
function rejectCompareContextFlags(options: PreviewOptions): void {
	if (
		(options.neighbors !== undefined && options.neighbors.length > 0) ||
		(options.contextBackfill !== undefined && options.contextBackfill !== "") ||
		(options.seed !== undefined && options.seed !== "")
	) {
		throw new McAssetError(
			"ARGUMENT_CONFLICT",
			"--neighbor, --context-backfill, and --seed apply only to --context, not --compare-with.",
		);
	}
}

function parseScaleFactor(raw: string): number {
	const value = Number(raw);
	if (!Number.isInteger(value)) {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			`--scale must be an integer, got "${raw}".`,
			{ scale: raw },
		);
	}
	if (value < 1) {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			`--scale must be a positive integer, got "${raw}".`,
			{ scale: raw },
		);
	}
	return value;
}

/**
 * Read-only previews with exactly one mode: --ascii prints a
 * .grid-compatible document, --palette-map reports the frozen JSON shape,
 * --scale writes an integer nearest-neighbor PNG, and --nine-slice reports
 * the mcmeta nine-slice geometry (plus a 1:1 border-guide PNG when an
 * output channel is given). Nothing here writes back to the input;
 * --in-place and --source stay undeclared on purpose.
 */
export async function runPreview(
	input: string | undefined,
	options: PreviewOptions,
	globalJson: boolean,
	streams: OutputStreams,
): Promise<number> {
	if (input === "contact-sheet") {
		options = { ...options, contactSheet: true };
		input = undefined;
	}
	const ascii = options.ascii === true;
	const paletteMap = options.paletteMap === true;
	const scaled = options.scale !== undefined;
	const nineSlice = options.nineSlice === true;
	const contactSheet = options.contactSheet === true;
	const context =
		options.context !== undefined && options.context !== ""
			? options.context
			: undefined;
	const compareWith =
		options.compareWith !== undefined && options.compareWith !== ""
			? options.compareWith
			: undefined;
	// --scale is a modifier of contact-sheet, not a mode of its own there:
	// buildContactSheet reads options.scale directly, so only count it
	// when contact-sheet is absent.
	const modeCount =
		(ascii ? 1 : 0) +
		(paletteMap ? 1 : 0) +
		(scaled && !contactSheet ? 1 : 0) +
		(nineSlice ? 1 : 0) +
		(contactSheet ? 1 : 0) +
		(context !== undefined ? 1 : 0) +
		(compareWith !== undefined ? 1 : 0);
	if (modeCount === 0) {
		const route = routeStreams({ json: globalJson, stdoutArtifact: false });
		return emitCommandFailure(
			streams,
			route,
			globalJson,
			new McAssetError(
				"INVALID_ARGUMENT",
				`preview needs exactly one of ${PREVIEW_MODES}.`,
			),
		);
	}
	if (modeCount > 1) {
		const route = routeStreams({ json: globalJson, stdoutArtifact: false });
		return emitCommandFailure(
			streams,
			route,
			globalJson,
			new McAssetError(
				"ARGUMENT_CONFLICT",
				`preview takes exactly one of ${PREVIEW_MODES}.`,
			),
		);
	}
	if (ascii || paletteMap) {
		return runPreviewReport(
			input,
			options,
			globalJson,
			streams,
			ascii ? "ascii" : "palette-map",
		);
	}
	if (nineSlice) {
		return runPreviewNineSlice(input, options, globalJson, streams);
	}
	if (contactSheet) {
		return runPreviewContactSheet(input, options, globalJson, streams);
	}
	if (context !== undefined) {
		return runPreviewContext(context, input, options, globalJson, streams);
	}
	if (compareWith !== undefined) {
		try {
			rejectCompareContextFlags(options);
		} catch (error) {
			const route = routeStreams({ json: globalJson, stdoutArtifact: false });
			return emitCommandFailure(streams, route, globalJson, error);
		}
		return runPreviewCompare(compareWith, input, options, globalJson, streams);
	}
	return runPreviewScale(input, options, globalJson, streams);
}

async function runPreviewReport(
	input: string | undefined,
	options: PreviewOptions,
	globalJson: boolean,
	streams: OutputStreams,
	mode: "ascii" | "palette-map",
): Promise<number> {
	// The ASCII document owns stdout as its only payload, so human logs
	// move to stderr; the JSON envelope keeps stdout in --json mode.
	const route = routeStreams({
		json: globalJson,
		stdoutArtifact: mode === "ascii" && !globalJson,
	});
	try {
		const profile = parseProfile(options.profile);
		rejectReportFileFlags(options);
		const inputPath = resolveInputPath(input, undefined, "preview");
		const loaded = await loadEditableCanvas(inputPath);
		const warnings: WarningNote[] = loaded.warnings;
		const canvas = loaded.canvas;
		const pixels = flattenCanvas(canvas);
		if (mode === "ascii") {
			const existing = (canvas.palette?.entries ?? []).map((entry) => ({
				id: entry.id,
				color: { ...entry.color },
			}));
			const doc = buildAsciiDoc(existing, pixels, canvas.width, canvas.height);
			if (globalJson) {
				emitEnvelope(
					successEnvelope({
						command: "preview",
						mode: "ascii",
						profile,
						width: canvas.width,
						height: canvas.height,
						ascii: doc.lines,
						palette: doc.palette,
					}),
					streams,
					route,
				);
			} else {
				emitArtifact(
					new TextEncoder().encode(`${doc.lines.join("\n")}\n`),
					streams,
					route,
				);
				for (const warning of warnings) {
					emitLog(
						`warning [${warning.code}] ${warning.message}`,
						streams,
						route,
					);
				}
			}
			return 0;
		}
		const indexFor = new Map<string, number>();
		const colors: Array<{ index: number; color: string; count: number }> = [];
		const rows: number[][] = [];
		for (let y = 0; y < canvas.height; y += 1) {
			const row: number[] = [];
			for (let x = 0; x < canvas.width; x += 1) {
				const offset = (y * canvas.width + x) * 4;
				const color: RGBA = {
					r: pixels[offset] as number,
					g: pixels[offset + 1] as number,
					b: pixels[offset + 2] as number,
					a: pixels[offset + 3] as number,
				};
				const key = colorKeyOf(color);
				let index = indexFor.get(key);
				if (index === undefined) {
					index = colors.length;
					indexFor.set(key, index);
					colors.push({ index, color: toHex(color), count: 0 });
				}
				(colors[index] as { count: number }).count += 1;
				row.push(index);
			}
			rows.push(row);
		}
		const result = {
			command: "preview",
			mode: "palette-map",
			profile,
			width: canvas.width,
			height: canvas.height,
			colors,
			rows,
		};
		if (globalJson) {
			emitEnvelope(successEnvelope(result), streams, route);
		} else {
			emitLog(
				`ok preview profile=${profile} mode=palette-map colors=${colors.length} size=${canvas.width}x${canvas.height}`,
				streams,
				route,
			);
			for (const warning of warnings) {
				emitLog(`warning [${warning.code}] ${warning.message}`, streams, route);
			}
		}
		return 0;
	} catch (error) {
		return emitCommandFailure(streams, route, globalJson, error);
	}
}

/**
 * Nine-slice preview: the sprite PNG plus an explicit --mcmeta report the
 * frozen nine-slice shape (scaling type, border, stretchInner, nine
 * regions, findings). Without --output/--stdout the command is a read-only
 * report with zero files; with a channel it writes a 1:1 preview PNG that
 * keeps every sprite pixel and paints the four 1px border guides.
 *
 * Findings never change the exit code: border overflow is an error finding
 * and stretch_inner only warns, but preview stays out of the exit-3
 * validate family. The input is never modified.
 */
async function runPreviewNineSlice(
	input: string | undefined,
	options: PreviewOptions,
	globalJson: boolean,
	streams: OutputStreams,
): Promise<number> {
	const route = routeStreams({
		json: globalJson,
		stdoutArtifact: options.stdout === true,
	});
	try {
		const profile = parseProfile(options.profile);
		const mcmetaPath = options.mcmeta;
		if (mcmetaPath === undefined || mcmetaPath === "") {
			throw new McAssetError(
				"INVALID_ARGUMENT",
				"--nine-slice needs --mcmeta <path>; sibling files are never derived.",
			);
		}
		const hasOutputTarget =
			(options.output !== undefined && options.output !== "") ||
			options.stdout === true;
		if (!hasOutputTarget) {
			rejectReportFileFlags(options);
		}
		const targets = hasOutputTarget
			? resolveArtifactTargets({
					command: "import",
					output: options.output,
					stdout: options.stdout,
					source: undefined,
					force: options.force,
					inPlace: undefined,
					inputPath: undefined,
				})
			: undefined;
		if (options.output !== undefined && options.output !== "") {
			assertMinecraftOutputPath(profile, options.output);
		}
		const inputPath = resolveInputPath(input, options.input, "preview");
		const loaded = await loadEditableCanvas(inputPath);
		const warnings: WarningNote[] = loaded.warnings;
		const canvas = loaded.canvas;
		const pixels = flattenCanvas(canvas);
		const scaling = extractGuiScaling(
			parseMcmetaText(await readInputText(mcmetaPath, "mcmeta"), mcmetaPath),
		);
		const findings: NineSliceFinding[] = [];
		const result: Record<string, unknown> = {
			command: "preview",
			mode: "nine-slice",
			profile,
			width: canvas.width,
			height: canvas.height,
			mcmeta: basename(mcmetaPath),
			scaling: { type: scaling.kind === "none" ? "none" : scaling.kind },
			findings,
		};
		let guides = false;
		if (scaling.kind === "nine_slice") {
			result.nineSlice = {
				border: { ...scaling.border },
				stretchInner: scaling.stretchInner,
			};
			if (scaling.stretchInner) {
				findings.push({
					level: "warning",
					code: "STRETCH_INNER_IGNORED",
					message:
						"stretch_inner is parsed and reported but never applied in this version.",
				});
			}
			const overflow = nineSliceGeometryError(
				canvas.width,
				canvas.height,
				scaling.border,
			);
			if (overflow !== undefined) {
				findings.push({
					level: "error",
					code: "NINE_SLICE_BORDER_OVERFLOW",
					message: overflow,
				});
			} else {
				result.regions = deriveNineSliceRegions(
					canvas.width,
					canvas.height,
					scaling.border,
				);
				guides = true;
			}
		} else if (scaling.kind === "none") {
			findings.push({
				level: "warning",
				code: "NO_NINE_SLICE_SCALING",
				message:
					"mcmeta carries no scaling section; reporting sprite bounds only.",
			});
		} else {
			findings.push({
				level: "warning",
				code: "NON_NINE_SLICE_SCALING",
				message: `mcmeta scaling is ${scaling.kind}; nine-slice regions need a nine_slice scaling.`,
			});
		}
		let pngBytes: Uint8Array | undefined;
		if (targets !== undefined) {
			const outPixels = pixels.slice();
			if (guides && scaling.kind === "nine_slice") {
				paintNineSliceGuides(outPixels, canvas.width, canvas.height, {
					...scaling.border,
				});
			}
			const outCanvas = createCanvas(canvas.width, canvas.height);
			const outLayer = addLayer(outCanvas, { id: "base" });
			replaceLayerPixels(outCanvas, outLayer.id, outPixels);
			pngBytes = encodePng(outCanvas);
			// File-target preflight runs before any stdout artifact byte, so a
			// refusal keeps stdout empty (same TOCTOU note as the tile path).
			await preflightArtifactTargets(targets, {
				inputPath,
				inPlace: undefined,
				mkdir: options.mkdir,
			});
			if (targets.pngStdout && pngBytes !== undefined) {
				emitArtifact(pngBytes, streams, route);
			}
			await writeArtifactPayloads(
				targets.pngFiles.length > 0 && pngBytes !== undefined
					? [{ targets: targets.pngFiles, data: pngBytes }]
					: [],
				options.mkdir,
			);
			if (targets.pngFiles[0] !== undefined) {
				result.output = targets.pngFiles[0].path;
			}
			if (targets.pngStdout) {
				result.stdout = true as const;
			}
		}
		if (globalJson) {
			emitEnvelope(successEnvelope(result), streams, route);
		} else {
			const scalingType = (result.scaling as { type: string }).type;
			const parts = [
				`ok preview profile=${profile} mode=nine-slice size=${canvas.width}x${canvas.height} scaling=${scalingType}`,
			];
			if (typeof result.output === "string") {
				parts.push(`output=${result.output}`);
			}
			if (result.stdout === true) {
				parts.push("stdout=true");
			}
			emitLog(parts.join(" "), streams, route);
			for (const finding of findings) {
				emitLog(
					`finding [${finding.level}] [${finding.code}] ${finding.message}`,
					streams,
					route,
				);
			}
			for (const warning of warnings) {
				emitLog(`warning [${warning.code}] ${warning.message}`, streams, route);
			}
		}
		return 0;
	} catch (error) {
		return emitCommandFailure(streams, route, globalJson, error);
	}
}

async function runPreviewScale(
	input: string | undefined,
	options: PreviewOptions,
	globalJson: boolean,
	streams: OutputStreams,
): Promise<number> {
	const route = routeStreams({
		json: globalJson,
		stdoutArtifact: options.stdout === true,
	});
	try {
		const profile = parseProfile(options.profile);
		const factor = parseScaleFactor(options.scale as string);
		// Union output guard before any pixel work: a missing channel is
		// OUTPUT_REQUIRED with zero files, mirroring tile --preview.
		const targets = resolveArtifactTargets({
			command: "import",
			output: options.output,
			stdout: options.stdout,
			source: undefined,
			force: options.force,
			inPlace: undefined,
			inputPath: undefined,
		});
		if (options.output !== undefined && options.output !== "") {
			assertMinecraftOutputPath(profile, options.output);
		}
		const inputPath = resolveInputPath(input, options.input, "preview");
		const loaded = await loadEditableCanvas(inputPath);
		const warnings: WarningNote[] = loaded.warnings;
		const canvas = loaded.canvas;
		const outWidth = canvas.width * factor;
		const outHeight = canvas.height * factor;
		validateDimension(outWidth);
		validateDimension(outHeight);
		resize(canvas, outWidth, outHeight, "nearest");
		const pngBytes = encodePng(canvas);
		// File-target preflight runs before any stdout artifact byte, so a
		// refusal keeps stdout empty (same TOCTOU note as the tile path).
		await preflightArtifactTargets(targets, {
			inputPath,
			inPlace: undefined,
			mkdir: options.mkdir,
		});
		if (targets.pngStdout) {
			emitArtifact(pngBytes, streams, route);
		}
		await writeArtifactPayloads(
			targets.pngFiles.length > 0
				? [{ targets: targets.pngFiles, data: pngBytes }]
				: [],
			options.mkdir,
		);
		const result: Record<string, unknown> = {
			command: "preview",
			mode: "scale",
			profile,
			width: outWidth,
			height: outHeight,
			scale: factor,
			...(targets.pngFiles[0] !== undefined
				? { output: targets.pngFiles[0].path }
				: {}),
			...(targets.pngStdout ? { stdout: true as const } : {}),
		};
		if (globalJson) {
			emitEnvelope(successEnvelope(result), streams, route);
		} else {
			const parts = [
				`ok preview profile=${profile} mode=scale size=${outWidth}x${outHeight} scale=${factor}`,
			];
			if (typeof result.output === "string") {
				parts.push(`output=${result.output}`);
			}
			if (result.stdout === true) {
				parts.push("stdout=true");
			}
			emitLog(parts.join(" "), streams, route);
			for (const warning of warnings) {
				emitLog(`warning [${warning.code}] ${warning.message}`, streams, route);
			}
		}
		return 0;
	} catch (error) {
		return emitCommandFailure(streams, route, globalJson, error);
	}
}

async function runPreviewContactSheet(
	input: string | undefined,
	options: PreviewOptions,
	globalJson: boolean,
	streams: OutputStreams,
): Promise<number> {
	const route = routeStreams({ json: globalJson, stdoutArtifact: false });
	try {
		if (input !== undefined && input !== "") {
			throw new McAssetError(
				"ARGUMENT_CONFLICT",
				"preview --contact-sheet takes --inputs, not a positional input.",
			);
		}
		const inputPaths = options.inputs ?? [];
		if (inputPaths.length === 0) {
			throw new McAssetError(
				"INVALID_ARGUMENT",
				"preview --contact-sheet needs at least one --inputs path.",
			);
		}
		const canvases = [];
		for (const p of inputPaths) {
			const loaded = await loadRasterCanvas(p);
			canvases.push(loaded.canvas);
		}
		const columns =
			options.columns !== undefined ? Number(options.columns) : undefined;
		const scale =
			options.scale !== undefined ? Number(options.scale) : undefined;
		const background = options.background === "light" ? "light" : "dark";
		const pairMode = options.pairMode === "sequential" ? "sequential" : "none";

		const report = buildContactSheet({
			inputs: canvases,
			names: inputPaths,
			columns,
			scale,
			background,
			pairMode,
		});

		if (
			report.pageCount > 1 &&
			options.output !== undefined &&
			!options.output.includes("{page}")
		) {
			throw new McAssetError(
				"INVALID_ARGUMENT",
				"Multi-page contact sheet output path must contain {page}.",
			);
		}

		const writtenFiles: string[] = [];
		for (let i = 0; i < report.pages.length; i += 1) {
			const page = report.pages[i];
			if (page === undefined) continue;
			const pngBytes = encodePng(page.canvas);
			if (options.output !== undefined) {
				const target = options.output.includes("{page}")
					? options.output.replace("{page}", String(i + 1))
					: options.output;
				await atomicWriteFile(target, pngBytes, {
					force: options.force === true,
					mkdir: options.mkdir === true,
				});
				writtenFiles.push(target);
			} else if (options.stdout === true && i === 0) {
				emitArtifact(pngBytes, streams, route);
			}
		}

		const result = {
			command: "preview",
			mode: "contact-sheet",
			pageCount: report.pageCount,
			labelFallbacks: report.labelFallbacks,
			...(writtenFiles.length > 0 ? { files: writtenFiles } : {}),
		};

		if (globalJson) {
			emitEnvelope(successEnvelope(result), streams, route);
		} else {
			emitLog(
				`ok preview mode=contact-sheet pages=${report.pageCount} fallbacks=${report.labelFallbacks}`,
				streams,
				route,
			);
			for (const file of writtenFiles) {
				emitLog(`output=${file}`, streams, route);
			}
		}
		return 0;
	} catch (error) {
		return emitCommandFailure(streams, route, globalJson, error);
	}
}

function imageFromCanvas(canvas: PixelCanvas): ContextImage {
	return {
		pixels: flattenCanvas(canvas),
		width: canvas.width,
		height: canvas.height,
	};
}

function canvasFromImage(image: ContextImage): PixelCanvas {
	const canvas = createCanvas(image.width, image.height);
	const layer = addLayer(canvas, { id: "base" });
	replaceLayerPixels(canvas, layer.id, image.pixels);
	return canvas;
}

function previewArtifactTargets(options: PreviewOptions) {
	return resolveArtifactTargets({
		command: "import",
		output: options.output,
		stdout: options.stdout,
		source: undefined,
		force: options.force,
		inPlace: undefined,
		inputPath: undefined,
	});
}

function emitPreviewWarnings(
	warnings: readonly WarningNote[],
	streams: OutputStreams,
	route: ReturnType<typeof routeStreams>,
): void {
	for (const warning of warnings) {
		emitLog(`warning [${warning.code}] ${warning.message}`, streams, route);
	}
}

/**
 * Context modes add read-only previews only: the input is never modified,
 * and the PNG goes through the same output guard as --scale. Neighbor
 * images are supplied explicitly and fill the ring in row-major order.
 */
async function runPreviewContext(
	rawMode: string,
	input: string | undefined,
	options: PreviewOptions,
	globalJson: boolean,
	streams: OutputStreams,
): Promise<number> {
	const route = routeStreams({
		json: globalJson,
		stdoutArtifact: options.stdout === true,
	});
	try {
		const profile = parseProfile(options.profile);
		const mode = parseContextMode(rawMode);
		const backfill = parseContextBackfill(options.contextBackfill);
		const seed = parseContextSeed(options.seed);
		const scale = parseViewScale(options.viewScale);
		const neighborPaths = options.neighbors ?? [];
		if (neighborPaths.length > CONTEXT_NEIGHBOR_SLOTS.length) {
			throw new McAssetError(
				"INVALID_ARGUMENT",
				`--neighbor takes at most ${CONTEXT_NEIGHBOR_SLOTS.length} images.`,
				{ count: neighborPaths.length },
			);
		}
		if (mode === "inventory" && neighborPaths.length > 0) {
			throw new McAssetError(
				"ARGUMENT_CONFLICT",
				"--neighbor applies only to --context block.",
			);
		}
		const targets = previewArtifactTargets(options);
		if (options.output !== undefined && options.output !== "") {
			assertMinecraftOutputPath(profile, options.output);
		}
		const inputPath = resolveInputPath(input, options.input, "preview");
		const loaded = await loadEditableCanvas(inputPath);
		const warnings: WarningNote[] = loaded.warnings;
		const neighbors: ContextImage[] = [];
		for (const neighborPath of neighborPaths) {
			const neighbor = await loadEditableCanvas(
				resolveInputPath(neighborPath, undefined, "preview"),
			);
			neighbors.push(imageFromCanvas(neighbor.canvas));
		}
		const result = buildContextPreview({
			mode,
			target: imageFromCanvas(loaded.canvas),
			neighbors,
			backfill,
			seed,
			scale,
		});
		const pngBytes = encodePng(canvasFromImage(result.image));
		await preflightArtifactTargets(targets, {
			inputPath,
			inPlace: undefined,
			mkdir: options.mkdir,
		});
		if (targets.pngStdout) {
			emitArtifact(pngBytes, streams, route);
		}
		await writeArtifactPayloads(
			targets.pngFiles.length > 0
				? [{ targets: targets.pngFiles, data: pngBytes }]
				: [],
			options.mkdir,
		);
		const report = result.report;
		const previewResult: Record<string, unknown> = {
			command: "preview",
			mode: `context-${report.mode}`,
			profile,
			width: report.width,
			height: report.height,
			context: {
				backfill: report.backfill,
				seed: report.seed,
				scale: report.scale,
				targetSize: report.targetSize,
				neighborSlots: report.neighborSlots,
				...(report.slotOuter !== null
					? {
							slotOuter: report.slotOuter,
							slotInner: report.slotInner,
						}
					: {}),
			},
			...(targets.pngFiles[0] !== undefined
				? { output: targets.pngFiles[0].path }
				: {}),
			...(targets.pngStdout ? { stdout: true as const } : {}),
		};
		if (globalJson) {
			emitEnvelope(successEnvelope(previewResult), streams, route);
		} else {
			const parts = [
				`ok preview profile=${profile} mode=context-${report.mode} size=${report.width}x${report.height} scale=${report.scale} backfill=${report.backfill}`,
			];
			if (typeof previewResult.output === "string") {
				parts.push(`output=${previewResult.output}`);
			}
			if (targets.pngStdout) {
				parts.push("stdout=true");
			}
			emitLog(parts.join(" "), streams, route);
			emitPreviewWarnings(warnings, streams, route);
		}
		return 0;
	} catch (error) {
		return emitCommandFailure(streams, route, globalJson, error);
	}
}

/** Side-by-side reference, candidate, and marker panels plus metric report. */
async function runPreviewCompare(
	referencePath: string,
	input: string | undefined,
	options: PreviewOptions,
	globalJson: boolean,
	streams: OutputStreams,
): Promise<number> {
	const route = routeStreams({
		json: globalJson,
		stdoutArtifact: options.stdout === true,
	});
	try {
		const profile = parseProfile(options.profile);
		const scale = parseViewScale(options.viewScale);
		const targets = previewArtifactTargets(options);
		if (options.output !== undefined && options.output !== "") {
			assertMinecraftOutputPath(profile, options.output);
		}
		const inputPath = resolveInputPath(input, options.input, "preview");
		const referenceInputPath = resolveInputPath(
			referencePath,
			undefined,
			"preview",
		);
		const loaded = await loadEditableCanvas(inputPath);
		const reference = await loadEditableCanvas(referenceInputPath);
		const warnings: WarningNote[] = [...loaded.warnings, ...reference.warnings];
		const result = buildComparisonPreview({
			reference: imageFromCanvas(reference.canvas),
			candidate: imageFromCanvas(loaded.canvas),
			scale,
		});
		const pngBytes = encodePng(canvasFromImage(result.image));
		await preflightArtifactTargets(targets, {
			inputPath,
			inPlace: undefined,
			mkdir: options.mkdir,
		});
		if (targets.pngStdout) {
			emitArtifact(pngBytes, streams, route);
		}
		await writeArtifactPayloads(
			targets.pngFiles.length > 0
				? [{ targets: targets.pngFiles, data: pngBytes }]
				: [],
			options.mkdir,
		);
		const report = result.report;
		const previewResult: Record<string, unknown> = {
			command: "preview",
			mode: "compare",
			profile,
			width: report.width,
			height: report.height,
			compareWith: basename(referencePath),
			scale: report.scale,
			colorCount: report.colorCount,
			luminance: report.luminance,
			pixelDiff: report.pixelDiff,
			...(targets.pngFiles[0] !== undefined
				? { output: targets.pngFiles[0].path }
				: {}),
			...(targets.pngStdout ? { stdout: true as const } : {}),
		};
		if (globalJson) {
			emitEnvelope(successEnvelope(previewResult), streams, route);
		} else {
			const parts = [
				`ok preview profile=${profile} mode=compare size=${report.width}x${report.height} colors=${report.colorCount.reference}/${report.colorCount.candidate} diff=${report.pixelDiff.differing}/${report.pixelDiff.total}`,
			];
			if (typeof previewResult.output === "string") {
				parts.push(`output=${previewResult.output}`);
			}
			if (targets.pngStdout) {
				parts.push("stdout=true");
			}
			emitLog(parts.join(" "), streams, route);
			emitPreviewWarnings(warnings, streams, route);
		}
		return 0;
	} catch (error) {
		return emitCommandFailure(streams, route, globalJson, error);
	}
}
