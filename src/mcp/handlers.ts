import { Buffer } from "node:buffer";
import { mkdir, readdir, readFile, stat } from "node:fs/promises";
import { basename, join as joinPath } from "node:path";
import type { z } from "zod";
import {
	buildFeedback,
	inspectStructure,
	inspectSymmetry,
	normalizeFeedbackRequest,
	renderInspectView,
	snapshotCanvas,
} from "../analyze/inspect.ts";
import { analyzeCanvas } from "../analyze/metrics.ts";
import {
	applyBatchText,
	assertMinecraftOutputPath,
	defaultLayerFor,
	ensureMcpxText,
	readInputFile,
	readInputText,
	type WarningNote,
} from "../cli/artifacts.ts";
import { buildAsciiDoc, toHex } from "../cli/ascii-doc.ts";
import {
	cloneCanvas,
	loadEditableCanvas,
	loadRasterCanvas,
	resolveCommandSelection,
	restoreUnselectedPixels,
	snapshotLayerBytes,
} from "../cli/canvas-input.ts";
import { generateCodegenOutput } from "../cli/cmd-codegen.ts";
import { runFontRequest } from "../cli/cmd-font.ts";
import { generateParticleAsset } from "../cli/cmd-particle.ts";
import { resolveStyleFamilyRamps } from "../cli/cmd-recolor.ts";
import { writeStyleFile, writeStylePalette } from "../cli/cmd-style.ts";
import { expandVariantName } from "../cli/cmd-variant.ts";
import {
	prepareCompare,
	prepareReferenceCompare,
	writeCompare,
} from "../cli/compare-request.ts";
import { atomicWriteFile } from "../cli/filesystem.ts";
import { parseGridFile } from "../cli/grid.ts";
import {
	planMcmetaOutput,
	prepareMcmeta,
	writeMcmetaOutput,
} from "../cli/mcmeta-request.ts";
import { parseOperationsJson } from "../cli/operations-json.ts";
import { parseProfile } from "../cli/profiles.ts";
import {
	quantizeCanvasScope,
	resolveLayerQuantizeScope,
} from "../cli/quantize-canvas.ts";
import {
	planQuantizeOutputs,
	writeQuantizeOutputs,
} from "../cli/quantize-output.ts";
import { resolveQuantizePalette } from "../cli/quantize-palette-source.ts";
import type { ValidateMcmetaSection } from "../cli/validate.ts";
import {
	formatVersionTarget,
	resolveVersionTarget,
	versionReportShape,
} from "../cli/version-options.ts";
import { applyOperations, type BatchReport } from "../core/batch.ts";
import { addLayer, createCanvas, replaceLayerPixels } from "../core/canvas.ts";
import {
	CLEANUP_CLASSES,
	type CleanupClass,
	detectCleanup,
	fixCleanup,
} from "../core/cleanup.ts";
import { buildContactSheet } from "../core/contact-sheet.ts";
import { McAssetError } from "../core/errors.ts";
import {
	buildApngPreviewFrames,
	computeFrameDeltas,
	createFrameSet,
	describeFrameSet,
	frameFileName,
	frameOutputFileName,
	naturalFrameNameCompare,
	packFrameSet,
	parseAnimationLayout,
	parseFrameOrder,
	parseFrameOutputFormat,
	parseFrameSize,
	parseGridColumns,
	parsePreviewScale,
	reorderFrames,
	resizeFrameSet,
	resolveFrameSize,
	unpackSheetToFrameSet,
} from "../core/frameset.ts";
import { parseGuiSize, scaleGuiCanvas } from "../core/gui-scaling.ts";
import {
	getMaterial,
	getMaterialPalette,
	isBuiltinMaterialId,
	listMaterialIds,
} from "../core/material.ts";
import {
	checkAnimationFrameIndices,
	computeCycleLcm,
	deriveAnimationCycle,
	deriveAnimationGeometry,
	deriveNineSliceRegions,
	extractAnimationSection,
	extractGuiScaling,
	extractTextureSection,
	type GuiScaling,
	mipmapCutoutMeanWarning,
	type NineSliceFinding,
	nineSliceGeometryError,
	paintNineSliceGuides,
	parseMcmetaText,
} from "../core/mcmeta.ts";
import { generateAnimationMcmeta } from "../core/mcmeta-generate.ts";
import { POLYGON_MAX_POINTS } from "../core/ops.ts";
import { extractPalette, inspectPalette } from "../core/palette.ts";
import {
	describePixelizePreset,
	parsePixelizeSize,
	runPixelize,
} from "../core/pixelize.ts";
import {
	generateProcedural,
	parseGeneratePattern,
	parseGenerateSeed,
} from "../core/procedural.ts";
import { normalizeKeepColors } from "../core/quantize-palette.ts";
import {
	assertMcpxPaletteCapacity,
	validateColorsOption,
} from "../core/quantizer.ts";
import {
	recolorCanvasByFamily,
	recolorLayer,
	recolorRolelessCanvas,
} from "../core/recolor.ts";
import { generateSweepFrames, parseSweepColor } from "../core/sweep.ts";
import {
	applyTileCorrections,
	buildTilePreview,
	formatTileScore,
	parsePreviewSize,
	parseTileAxis,
	repetitionScore,
	seamMetrics,
	type TileAxis,
	type TileRepetitionReport,
	type TileSeamReport,
} from "../core/tile.ts";
import {
	crop,
	flipHorizontal,
	flipVertical,
	pad,
	type ResizeMode,
	resize,
	rotate90,
	rotate180,
	rotate270,
	translate,
} from "../core/transform.ts";
import type { PixelCanvas, Rect, RGBA } from "../core/types.ts";
import { validateDimension } from "../core/validate.ts";
import { encodeApng } from "../io/apng.ts";
import { decodePng, encodePng, flattenCanvas } from "../io/png.ts";
import { collectCanvasColors, colorKeyOf, parseMcpx } from "../mcpx/index.ts";
import { executePackBuild, planPackBuild } from "../pack/build.ts";
import { catalogVanillaTextures } from "../pack/catalog.ts";
import { checkResourcePack } from "../pack/check.ts";
import { extractVanillaJar } from "../pack/extract.ts";
import { initializePackProject } from "../pack/index.ts";
import { packageResourcePack } from "../pack/package.ts";
import { GUI_STRETCH_INNER_FACT, isFactActive } from "../profiles/versions.ts";
import {
	auditDistinctSilhouettes,
	auditTextureFamily,
} from "../style/audit.ts";
import { buildPaletteMcpx } from "../style/export-palette.ts";
import { lintStyle } from "../style/lint.ts";
import { resolveStyle } from "../style/load.ts";
import { listStylePresets } from "../style/presets.ts";
import type { StyleSummary } from "../style/types.ts";
import type { ValidateFinding, ValidateReport } from "../validate/checks.ts";
import { validateCanvas } from "../validate/checks.ts";
import { scanPack } from "../validate/pack.ts";
import { errorHint } from "./error-hints.ts";
import {
	type InlinePngArtifact,
	inlinePngArtifacts,
	inlinePngResult,
	type McpContentBlock,
	pngImageBlock,
} from "./image-block.ts";
import type {
	CodegenAssetInput,
	CompareAssetsInput,
	FontAssetInput,
	McmetaAssetInput,
	ParticleAssetInput,
	TOOL_INPUT_SCHEMAS,
} from "./schema.ts";

/**
 * MCP tool handlers: thin composition over the existing Core and CLI
 * helpers. No image logic is reimplemented here; every tool delegates to
 * the same functions the CLI commands use, then packs the outcome into a
 * deterministic JSON text block (fixed key order, no timestamps).
 *
 * Output rule: an artifact is written to disk only when its explicit path
 * is provided; otherwise PNG bytes travel as a standard image content
 * block and `.mcpx` as text. Missing parents are FILESYSTEM_ERROR without
 * auto-creation, and existing files are OUTPUT_EXISTS without overwrite.
 */

export interface McpTextResult {
	[k: string]: unknown;
	content: McpContentBlock[];
	isError?: boolean | undefined;
}

export type AnalyzeAssetInput = z.infer<
	z.ZodObject<typeof TOOL_INPUT_SCHEMAS.analyze_asset>
>;
export type PixelizeAssetInput = z.infer<
	z.ZodObject<typeof TOOL_INPUT_SCHEMAS.pixelize_asset>
>;
export type RenderPixelAssetInput = z.infer<
	z.ZodObject<typeof TOOL_INPUT_SCHEMAS.render_pixel_asset>
>;
export type ApplyAssetOperationsInput = z.infer<
	z.ZodObject<typeof TOOL_INPUT_SCHEMAS.apply_asset_operations>
>;
export type RecolorAssetInput = z.infer<
	z.ZodObject<typeof TOOL_INPUT_SCHEMAS.recolor_asset>
>;
export type CreateVariantsInput = z.infer<
	z.ZodObject<typeof TOOL_INPUT_SCHEMAS.create_variants>
>;
export type ValidateAssetInput = z.infer<
	z.ZodObject<typeof TOOL_INPUT_SCHEMAS.validate_asset>
>;
export type ImportAssetInput = z.infer<
	z.ZodObject<typeof TOOL_INPUT_SCHEMAS.import_asset>
>;
export type BuildAssetInput = z.infer<
	z.ZodObject<typeof TOOL_INPUT_SCHEMAS.build_asset>
>;
export type TransformAssetInput = z.infer<
	z.ZodObject<typeof TOOL_INPUT_SCHEMAS.transform_asset>
>;
export type QuantizeAssetInput = z.infer<
	z.ZodObject<typeof TOOL_INPUT_SCHEMAS.quantize_asset>
>;
export type CleanupAssetInput = z.infer<
	z.ZodObject<typeof TOOL_INPUT_SCHEMAS.cleanup_asset>
>;
export type PaletteAssetInput = z.infer<
	z.ZodObject<typeof TOOL_INPUT_SCHEMAS.palette_asset>
>;
export type MaterialAssetInput = z.infer<
	z.ZodObject<typeof TOOL_INPUT_SCHEMAS.material_asset>
>;
export type TileAssetInput = z.infer<
	z.ZodObject<typeof TOOL_INPUT_SCHEMAS.tile_asset>
>;
export type GenerateAssetInput = z.infer<
	z.ZodObject<typeof TOOL_INPUT_SCHEMAS.generate_asset>
>;
export type PreviewAssetInput = z.infer<
	z.ZodObject<typeof TOOL_INPUT_SCHEMAS.preview_asset>
>;
export type AnimateAssetInput = z.infer<
	z.ZodObject<typeof TOOL_INPUT_SCHEMAS.animate_asset>
>;
export type ValidatePackAssetInput = z.infer<
	z.ZodObject<typeof TOOL_INPUT_SCHEMAS.validate_pack_asset>
>;
export type ScaleGuiAssetInput = z.infer<
	z.ZodObject<typeof TOOL_INPUT_SCHEMAS.scale_gui_asset>
>;
export type InspectAssetInput = z.infer<
	z.ZodObject<typeof TOOL_INPUT_SCHEMAS.inspect_asset>
>;
export type StyleAssetInput = z.infer<
	z.ZodObject<typeof TOOL_INPUT_SCHEMAS.style_asset>
>;
export type PackAssetInput = z.infer<
	z.ZodObject<typeof TOOL_INPUT_SCHEMAS.pack_asset>
>;

function stripCodePrefix(message: string): string {
	return message.replace(/^\[[A-Z0-9_]+\] /, "");
}

/**
 * MCP has no --force/--mkdir flags, so the CLI hint sentences attached to
 * OUTPUT_EXISTS and FILESYSTEM_ERROR are unactionable here and get dropped.
 * Codes, shapes, and the remaining wording stay identical; the neutral
 * remainder matches the assertOutputDirectory style below.
 */
function toMcpMessage(code: string, message: string): string {
	if (code === "OUTPUT_EXISTS") {
		return message.replace(" Pass --force to overwrite.", "");
	}
	if (code === "FILESYSTEM_ERROR") {
		return message.replace(" Pass --mkdir to create it.", "");
	}
	return message;
}

export function errorResult(error: unknown): McpTextResult {
	if (error instanceof McAssetError) {
		const message = toMcpMessage(error.code, stripCodePrefix(error.message));
		const hint = errorHint(error.code, message);
		return {
			content: [
				{
					type: "text",
					text: JSON.stringify({
						code: error.code,
						message,
						...(error.details === undefined ? {} : { details: error.details }),
						...(hint === undefined ? {} : { hint }),
					}),
				},
			],
			isError: true,
		};
	}
	const message = error instanceof Error ? error.message : String(error);
	return {
		content: [
			{
				type: "text",
				text: JSON.stringify({ code: "INTERNAL_ERROR", message }),
			},
		],
		isError: true,
	};
}

function textResult(value: Record<string, unknown>): McpTextResult {
	return { content: [{ type: "text", text: JSON.stringify(value) }] };
}

/**
 * Guarded single-file write. Omitting both flags keeps the historical MCP
 * behavior byte for byte: no parent creation and no overwrite. `force`
 * replaces the whole file atomically; `mkdir` creates missing parents.
 * Neither flag invents a filename.
 */
async function writeMcpArtifact(
	path: string,
	data: Uint8Array | string,
	options: { force?: boolean | undefined; mkdir?: boolean | undefined } = {},
): Promise<void> {
	await atomicWriteFile(path, data, {
		force: options.force === true,
		mkdir: options.mkdir === true,
	});
}

/** Carry the caller's output policy into every write of one tool call. */
function mcpWriteOptions(args: {
	force?: boolean | undefined;
	mkdir?: boolean | undefined;
}): { force: boolean; mkdir: boolean } {
	return { force: args.force === true, mkdir: args.mkdir === true };
}

/** One sheet buffer as PNG bytes, 1:1 and never resampled. */
function sheetPngBytes(
	pixels: Uint8Array,
	width: number,
	height: number,
): Uint8Array {
	const canvas = createCanvas(width, height);
	const layer = addLayer(canvas, { id: "base" });
	replaceLayerPixels(canvas, layer.id, pixels);
	return encodePng(canvas);
}

async function assertOutputDirectory(
	outputDir: string,
	makeParents = false,
): Promise<void> {
	let dirStat: Awaited<ReturnType<typeof stat>> | undefined;
	try {
		dirStat = await stat(outputDir);
	} catch {
		if (makeParents) {
			try {
				await mkdir(outputDir, { recursive: true });
			} catch {
				throw new McAssetError(
					"FILESYSTEM_ERROR",
					`Cannot create output directory: ${outputDir}.`,
					{ path: outputDir },
				);
			}
			return;
		}
		throw new McAssetError(
			"FILESYSTEM_ERROR",
			`Output directory is missing: ${outputDir}.`,
			{ path: outputDir },
		);
	}
	if (!dirStat.isDirectory()) {
		throw new McAssetError(
			"FILESYSTEM_ERROR",
			`Output directory is not a directory: ${outputDir}.`,
			{ path: outputDir },
		);
	}
}

function requireMcpxSource(command: string, sourcePath: string): void {
	if (!sourcePath.toLowerCase().endsWith(".mcpx")) {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			`${command} reads an editable .mcpx source.`,
			{ input: sourcePath },
		);
	}
}

function requireEditableOrPngSource(command: string, sourcePath: string): void {
	const lower = sourcePath.toLowerCase();
	if (!lower.endsWith(".mcpx") && !lower.endsWith(".png")) {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			`${command} reads an editable .mcpx or .png source.`,
			{ input: sourcePath },
		);
	}
}

/** Read-only report over a raster input; never writes. */
export async function handleAnalyzeAsset(
	args: AnalyzeAssetInput,
): Promise<McpTextResult> {
	try {
		const profile = parseProfile(args.profile);
		const target = resolveVersionTarget({
			...(args.minecraftVersion === undefined
				? {}
				: { minecraftVersion: args.minecraftVersion }),
			...(args.resourcePackVersion === undefined
				? {}
				: { resourcePackVersion: args.resourcePackVersion }),
		});
		const loaded = await loadRasterCanvas(args.path);
		const report = analyzeCanvas(loaded.canvas, {
			profile,
			packFormat: target.packFormat,
			sourceWarnings: loaded.warnings,
		});
		return textResult({
			...report,
			version: versionReportShape(target),
			target: formatVersionTarget(target),
		});
	} catch (error) {
		return errorResult(error);
	}
}

/** Deterministic pixelize pipeline; artifacts embed unless paths are explicit. */
export async function handlePixelizeAsset(
	args: PixelizeAssetInput,
): Promise<McpTextResult> {
	try {
		const profile = parseProfile(args.profile);
		if (args.outputPngPath !== undefined) {
			assertMinecraftOutputPath(profile, args.outputPngPath);
		}
		const loaded = await loadRasterCanvas(args.inputPath);
		const warnings: WarningNote[] = [...loaded.warnings];
		const report = runPixelize(loaded.canvas, {
			size: args.size,
			preset: args.preset,
			keyBackground: args.keyBackground,
			keyTolerance: args.keyTolerance,
			colors: args.colors,
		});
		if (report.nonStandardResolution) {
			warnings.push({
				code: "NON_STANDARD_RESOLUTION",
				message: `non-standard resolution ${report.width}x${report.height}; recommendation only, the texture remains loadable.`,
			});
		}
		assertMcpxPaletteCapacity(collectCanvasColors(report.canvas).length);
		const pngBytes = encodePng(report.canvas);
		const mcpxText = ensureMcpxText(report.canvas, (warning) => {
			warnings.push({ code: warning.code, message: warning.message });
		});
		if (args.outputPngPath !== undefined) {
			await writeMcpArtifact(
				args.outputPngPath,
				pngBytes,
				mcpWriteOptions(args),
			);
		}
		if (args.outputMcpxPath !== undefined) {
			await writeMcpArtifact(
				args.outputMcpxPath,
				mcpxText,
				mcpWriteOptions(args),
			);
		}
		return inlinePngResult(
			{
				profile,
				preset: report.preset,
				presetDetail: describePixelizePreset(report.preset),
				width: report.width,
				height: report.height,
				colors: report.colors,
				colorCount: report.colorCount,
				stages: report.stages,
				warnings,
				...(args.outputPngPath !== undefined
					? { output: args.outputPngPath }
					: {}),
				...(args.outputMcpxPath !== undefined
					? { source: args.outputMcpxPath }
					: { mcpxText }),
			},
			pngBytes,
			{ outputPath: args.outputPngPath },
		);
	} catch (error) {
		return errorResult(error);
	}
}

/** ASCII Grid render with an optional batch applied after parsing. */
export async function handleRenderPixelAsset(
	args: RenderPixelAssetInput,
): Promise<McpTextResult> {
	try {
		const profile = parseProfile(args.profile);
		const hasPath = args.gridPath !== undefined && args.gridPath !== "";
		const hasText = args.gridText !== undefined && args.gridText !== "";
		if (hasPath && hasText) {
			throw new McAssetError(
				"ARGUMENT_CONFLICT",
				"Pass exactly one of gridPath and gridText, not both.",
			);
		}
		if (!hasPath && !hasText) {
			throw new McAssetError(
				"INVALID_ARGUMENT",
				"One of gridPath and gridText is required.",
			);
		}
		if (args.outputPngPath !== undefined) {
			assertMinecraftOutputPath(profile, args.outputPngPath);
		}
		const gridInput =
			hasPath && args.gridPath !== undefined
				? await readInputText(args.gridPath, "grid file")
				: (args.gridText as string);
		const canvas = parseGridFile(gridInput);
		const warnings: WarningNote[] = [];
		let applied = 0;
		let operations: BatchReport["operations"] = [];
		if (args.operations !== undefined && args.operations !== "") {
			const batch = applyBatchText(
				canvas,
				args.operations,
				defaultLayerFor(canvas),
			);
			applied = batch.applied;
			operations = batch.operations;
		}
		assertMcpxPaletteCapacity(collectCanvasColors(canvas).length);
		const pngBytes = encodePng(canvas);
		const mcpxText = ensureMcpxText(canvas, (warning) => {
			warnings.push({ code: warning.code, message: warning.message });
		});
		if (args.outputPngPath !== undefined) {
			await writeMcpArtifact(
				args.outputPngPath,
				pngBytes,
				mcpWriteOptions(args),
			);
		}
		if (args.outputMcpxPath !== undefined) {
			await writeMcpArtifact(
				args.outputMcpxPath,
				mcpxText,
				mcpWriteOptions(args),
			);
		}
		return inlinePngResult(
			{
				profile,
				applied,
				operations,
				warnings,
				width: canvas.width,
				height: canvas.height,
				...(args.outputPngPath !== undefined
					? { output: args.outputPngPath }
					: {}),
				...(args.outputMcpxPath !== undefined
					? { source: args.outputMcpxPath }
					: { mcpxText }),
			},
			pngBytes,
			{ outputPath: args.outputPngPath },
		);
	} catch (error) {
		return errorResult(error);
	}
}

/**
 * Input-size preflight for the batch entry: an oversized polygonFill
 * refuses before the whole batch is serialized and per-point objects are
 * mapped. Only the frozen length cap is checked here; shape and field
 * errors stay with the CLI parser and the core.
 */
function assertBatchPointBudgets(operations: unknown): void {
	if (!Array.isArray(operations)) {
		return;
	}
	for (let index = 0; index < operations.length; index += 1) {
		const entry = operations[index] as { type?: unknown; points?: unknown };
		if (
			typeof entry === "object" &&
			entry !== null &&
			entry.type === "polygonFill" &&
			Array.isArray(entry.points) &&
			entry.points.length > POLYGON_MAX_POINTS
		) {
			throw new McAssetError(
				"RESOURCE_LIMIT_EXCEEDED",
				`Polygon needs at most ${POLYGON_MAX_POINTS} points; split the shape instead.`,
				{
					path: `operations[${index}].points`,
					count: entry.points.length,
					limit: POLYGON_MAX_POINTS,
				},
			);
		}
	}
}

/**
 * Single-call batch edit over an `.mcpx` source. Atomic by default: the
 * first failure rolls the canvas back and the whole call fails with the
 * original error code plus the batch position in details.
 *
 * Without `feedback` the result shape is frozen (applied, failed,
 * operations, warnings, then the PNG and source artifacts): an inline PNG
 * travels as a standard image content block, and a written PNG keeps its
 * path in the text block. With `feedback` an included image likewise
 * travels as an image block instead of duplicate text bytes, and the
 * `feedback` object carries the flags plus the optional diff summary.
 */
export async function handleApplyAssetOperations(
	args: ApplyAssetOperationsInput,
): Promise<McpTextResult> {
	try {
		requireMcpxSource("apply_asset_operations", args.sourcePath);
		const canvas = parseMcpx(
			await readInputText(args.sourcePath, "mcpx source"),
		);
		const before = snapshotCanvas(canvas);
		assertBatchPointBudgets(args.operations);
		const typed = parseOperationsJson(
			JSON.stringify({ operations: args.operations }),
			defaultLayerFor(canvas),
		);
		const feedbackRequest = normalizeFeedbackRequest(args.feedback);
		const report = applyOperations(canvas, typed, {
			atomic: args.atomic ?? true,
		});
		assertMcpxPaletteCapacity(collectCanvasColors(canvas).length);
		const pngBytes = encodePng(canvas);
		const mcpxText = ensureMcpxText(canvas, () => undefined);
		// The full feedback response builds before any artifact write, so
		// an invalid crop, an empty crop, or an over-limit image refuses
		// with zero files created or modified.
		const feedback =
			feedbackRequest === undefined
				? undefined
				: buildFeedback(before, canvas, typed, feedbackRequest);
		if (args.outputPngPath !== undefined) {
			await writeMcpArtifact(
				args.outputPngPath,
				pngBytes,
				mcpWriteOptions(args),
			);
		}
		if (args.outputMcpxPath !== undefined) {
			await writeMcpArtifact(
				args.outputMcpxPath,
				mcpxText,
				mcpWriteOptions(args),
			);
		}
		if (feedback === undefined) {
			return inlinePngResult(
				{
					applied: report.applied,
					failed: report.failed,
					operations: report.operations,
					warnings: [],
					...(args.outputPngPath !== undefined
						? { output: args.outputPngPath }
						: {}),
					...(args.outputMcpxPath !== undefined
						? { source: args.outputMcpxPath }
						: { mcpxText }),
				},
				pngBytes,
				{ outputPath: args.outputPngPath },
			);
		}
		const body: Record<string, unknown> = {
			applied: report.applied,
			failed: report.failed,
			operations: report.operations,
			warnings: [],
			feedback: feedback.feedback,
		};
		if (args.outputPngPath !== undefined) {
			body.output = args.outputPngPath;
		}
		if (args.outputMcpxPath !== undefined) {
			body.source = args.outputMcpxPath;
		} else {
			body.mcpxText = mcpxText;
		}
		const content: McpTextResult["content"] = [
			{ type: "text", text: JSON.stringify(body) },
		];
		if (feedback.pngBytes !== undefined) {
			content.push(pngImageBlock(feedback.pngBytes));
		}
		return { content };
	} catch (error) {
		return errorResult(error);
	}
}

/**
 * Read-only inspection over an `.mcpx` source or raster image (raster
 * reads as a single base layer, the same intake the CLI commands use).
 * Structure returns the frozen layer/region report; view returns the
 * composited PNG as a standard image block plus the six-key metadata and
 * never embeds the same bytes in the text block. Nothing here writes.
 */
export async function handleInspectAsset(
	args: InspectAssetInput,
): Promise<McpTextResult> {
	try {
		if (
			args.mode !== "structure" &&
			args.mode !== "view" &&
			args.mode !== "symmetry"
		) {
			throw new McAssetError(
				"INVALID_ARGUMENT",
				'inspect_asset mode must be "structure", "view", or "symmetry".',
				{ mode: args.mode },
			);
		}
		if (
			args.mode !== "symmetry" &&
			(args.axis !== undefined || args.firstFrame !== undefined)
		) {
			throw new McAssetError(
				"INVALID_ARGUMENT",
				"inspect_asset axis and firstFrame apply only to mode symmetry.",
				{ mode: args.mode },
			);
		}
		if (
			args.mode === "structure" &&
			(args.crop !== undefined || args.scale !== undefined)
		) {
			throw new McAssetError(
				"INVALID_ARGUMENT",
				"inspect_asset structure takes no crop or scale; use mode view.",
				{ mode: args.mode },
			);
		}
		const loaded = await loadEditableCanvas(args.inputPath);
		const canvas = loaded.canvas;
		if (args.mode === "structure") {
			return textResult({ ...inspectStructure(canvas) });
		}
		if (args.mode === "symmetry") {
			if (args.crop !== undefined || args.scale !== undefined)
				throw new McAssetError(
					"INVALID_ARGUMENT",
					"inspect_asset symmetry takes no crop or scale.",
					{ mode: args.mode },
				);
			return textResult({
				...inspectSymmetry(canvas, {
					...(args.axis === undefined ? {} : { axis: args.axis }),
					firstFrame: args.firstFrame === true,
				}),
			});
		}
		const view = renderInspectView(canvas, {
			...(args.crop === undefined ? {} : { crop: args.crop }),
			...(args.scale === undefined ? {} : { scale: args.scale }),
		});
		return {
			content: [
				{ type: "text", text: JSON.stringify(view.metadata) },
				pngImageBlock(view.pngBytes),
			],
		};
	} catch (error) {
		return errorResult(error);
	}
}

/**
 * Material or family recolor over every layer, optionally limited to one
 * region and scoped by a selection.
 */
export async function handleRecolorAsset(
	args: RecolorAssetInput,
): Promise<McpTextResult> {
	try {
		const profile = parseProfile(args.profile);
		const hasMaterial = args.material !== undefined && args.material !== "";
		const hasFamily = args.family !== undefined && args.family !== "";
		if (!hasMaterial && !hasFamily) {
			throw new McAssetError(
				"INVALID_ARGUMENT",
				"recolor_asset needs either material or family.",
			);
		}
		if (hasMaterial && hasFamily) {
			throw new McAssetError(
				"ARGUMENT_CONFLICT",
				"recolor_asset takes either material or family, not both.",
				{ material: args.material, family: args.family },
			);
		}
		if (hasMaterial && !isBuiltinMaterialId(args.material as string)) {
			throw new McAssetError("INVALID_ARGUMENT", "Unknown material id.", {
				id: args.material,
			});
		}
		const material = args.material as string;
		const family = args.family as string;
		const regionId =
			args.region === undefined || args.region === "" ? undefined : args.region;
		requireEditableOrPngSource("recolor_asset", args.sourcePath);
		if (args.outputPngPath !== undefined) {
			assertMinecraftOutputPath(profile, args.outputPngPath);
		}
		const loaded = await loadEditableCanvas(args.sourcePath);
		const canvas = loaded.canvas;
		const warnings: WarningNote[] = [...loaded.warnings];
		const selection = resolveCommandSelection(canvas, args.selection, false);
		const before = snapshotLayerBytes(canvas);
		if (hasMaterial) {
			if (args.sourcePath.toLowerCase().endsWith(".mcpx")) {
				for (const layer of canvas.layers) {
					recolorLayer(canvas, layer.id, material, {
						...(regionId !== undefined ? { regionId } : {}),
					});
				}
			} else {
				recolorRolelessCanvas(canvas, material, {
					...(regionId !== undefined ? { regionId } : {}),
				});
			}
		} else {
			// The style is resolved here; the core family path receives the ramp.
			const ramps = await resolveStyleFamilyRamps(args.style, [family]);
			const ramp = ramps.get(family);
			recolorCanvasByFamily(canvas, family, {
				...(regionId !== undefined ? { regionId } : {}),
				...(ramp !== undefined ? { ramp } : {}),
			});
		}
		// Selection (and region-external pixels already skipped by the
		// engine) return to their input bytes; the count describes what
		// stayed changed.
		const pixelsChanged = restoreUnselectedPixels(canvas, before, selection);
		assertMcpxPaletteCapacity(collectCanvasColors(canvas).length);
		const pngBytes = encodePng(canvas);
		const mcpxText = ensureMcpxText(canvas, (warning) => {
			warnings.push({ code: warning.code, message: warning.message });
		});
		if (args.outputPngPath !== undefined) {
			await writeMcpArtifact(
				args.outputPngPath,
				pngBytes,
				mcpWriteOptions(args),
			);
		}
		if (args.outputMcpxPath !== undefined) {
			await writeMcpArtifact(
				args.outputMcpxPath,
				mcpxText,
				mcpWriteOptions(args),
			);
		}
		return inlinePngResult(
			{
				profile,
				...(hasMaterial ? { material } : { family }),
				...(regionId !== undefined ? { region: regionId } : {}),
				pixelsChanged,
				warnings,
				...(args.outputPngPath !== undefined
					? { output: args.outputPngPath }
					: {}),
				...(args.outputMcpxPath !== undefined
					? { source: args.outputMcpxPath }
					: { mcpxText }),
			},
			pngBytes,
			{ outputPath: args.outputPngPath },
		);
	} catch (error) {
		return errorResult(error);
	}
}

/**
 * Variant fan-out: each material and family starts from the pristine
 * source, so reruns stay byte-identical. Files land as `<name>.png` plus
 * `.mcpx` under the explicit output directory, where `<name>` is the
 * nameTemplate expansion (`{stem}_{name}` by default).
 */
export async function handleCreateVariants(
	args: CreateVariantsInput,
): Promise<McpTextResult> {
	try {
		const profile = parseProfile(args.profile);
		const rawMaterials = args.materials ?? [];
		const rawFamilies = args.families ?? [];
		if (rawMaterials.length === 0 && rawFamilies.length === 0) {
			throw new McAssetError(
				"INVALID_ARGUMENT",
				"create_variants needs at least one material or family via materials or families.",
			);
		}
		const seen = new Set<string>();
		for (const id of rawMaterials) {
			if (!isBuiltinMaterialId(id)) {
				throw new McAssetError("INVALID_ARGUMENT", "Unknown material id.", {
					id,
				});
			}
			if (seen.has(id)) {
				throw new McAssetError(
					"ARGUMENT_CONFLICT",
					`Duplicate material: ${id}. List each material once.`,
				);
			}
			seen.add(id);
		}
		requireEditableOrPngSource("create_variants", args.sourcePath);
		await assertOutputDirectory(args.outputDir, args.mkdir === true);
		const isMcpx = args.sourcePath.toLowerCase().endsWith(".mcpx");
		const stem = basename(args.sourcePath).replace(/\.(mcpx|png)$/i, "");
		if (stem === "") {
			throw new McAssetError(
				"INVALID_ARGUMENT",
				"create_variants needs a named source.",
				{ input: args.sourcePath },
			);
		}
		const regionId =
			args.region === undefined || args.region === "" ? undefined : args.region;
		const entries: Array<{ name: string; family: boolean }> = [
			...rawMaterials.map((name) => ({ name, family: false })),
			...rawFamilies.map((name) => ({ name, family: true })),
		];
		const baseNames = new Set<string>();
		for (const entry of entries) {
			const base = expandVariantName(args.nameTemplate, stem, entry.name);
			if (base === "") {
				throw new McAssetError(
					"INVALID_ARGUMENT",
					"create_variants needs a non-empty output name.",
					{ nameTemplate: args.nameTemplate },
				);
			}
			if (baseNames.has(base)) {
				throw new McAssetError(
					"ARGUMENT_CONFLICT",
					`Duplicate variant name: ${base}. List each material and family once.`,
				);
			}
			baseNames.add(base);
		}
		// Styles are resolved here; the core family path receives the ramp.
		const ramps = await resolveStyleFamilyRamps(args.style, rawFamilies);
		const sourceText = isMcpx
			? await readInputText(args.sourcePath, "canvas input")
			: undefined;
		const pristineCanvas = !isMcpx
			? (await loadEditableCanvas(args.sourcePath)).canvas
			: undefined;
		const warnings: WarningNote[] = [];
		const files: Array<{
			material: string;
			png: string;
			mcpx: string;
			pixelsChanged: number;
		}> = [];
		for (const entry of entries) {
			const canvas = isMcpx
				? parseMcpx(sourceText as string)
				: cloneCanvas(pristineCanvas as PixelCanvas);
			const selection = resolveCommandSelection(canvas, args.selection, false);
			const before = snapshotLayerBytes(canvas);
			if (entry.family) {
				const ramp = ramps.get(entry.name);
				recolorCanvasByFamily(canvas, entry.name, {
					...(regionId !== undefined ? { regionId } : {}),
					...(ramp !== undefined ? { ramp } : {}),
				});
			} else if (isMcpx) {
				for (const layer of canvas.layers) {
					recolorLayer(canvas, layer.id, entry.name, {
						...(regionId !== undefined ? { regionId } : {}),
					});
				}
			} else {
				recolorRolelessCanvas(canvas, entry.name, {
					...(regionId !== undefined ? { regionId } : {}),
				});
			}
			const pixelsChanged = restoreUnselectedPixels(canvas, before, selection);
			const base = expandVariantName(args.nameTemplate, stem, entry.name);
			const pngPath = joinPath(args.outputDir, `${base}.png`);
			const mcpxPath = joinPath(args.outputDir, `${base}.mcpx`);
			const pngBytes = encodePng(canvas);
			const mcpxText = ensureMcpxText(canvas, (warning) => {
				warnings.push({ code: warning.code, message: warning.message });
			});
			await writeMcpArtifact(pngPath, pngBytes, mcpWriteOptions(args));
			await writeMcpArtifact(mcpxPath, mcpxText, mcpWriteOptions(args));
			files.push({
				material: entry.name,
				png: pngPath,
				mcpx: mcpxPath,
				pixelsChanged,
			});
		}
		return textResult({
			profile,
			materials: [...rawMaterials],
			families: [...rawFamilies],
			outputDir: args.outputDir,
			files,
			warnings,
		});
	} catch (error) {
		return errorResult(error);
	}
}

/**
 * Explicit `--mcmeta`-style wiring for the read-only verdict: the mcmeta
 * path is used verbatim and neither input is written. A `fail` verdict is
 * a normal result carrying findings, never an error.
 */
async function readMcmetaSection(
	mcmetaPath: string,
	report: ValidateReport,
): Promise<{ mcmeta: ValidateMcmetaSection; findings: ValidateFinding[] }> {
	let text: string;
	try {
		text = new TextDecoder("utf-8").decode(await readFile(mcmetaPath));
	} catch {
		throw new McAssetError(
			"FILESYSTEM_ERROR",
			`Cannot read mcmeta: ${mcmetaPath}.`,
			{ path: mcmetaPath },
		);
	}
	const document = parseMcmetaText(text, mcmetaPath);
	const texture = extractTextureSection(document);
	const animation = extractAnimationSection(document);
	const section: ValidateMcmetaSection = {
		path: basename(mcmetaPath),
		texture: {
			present: texture.present,
			...(texture.mipmapStrategy !== undefined
				? { mipmapStrategy: texture.mipmapStrategy }
				: {}),
			...(texture.alphaCutoffBias !== undefined
				? { alphaCutoffBias: texture.alphaCutoffBias }
				: {}),
		},
		animation: { present: animation.present },
		mipmap: {
			predictedClassification: report.alpha.predictedClassification,
			...(texture.mipmapStrategy !== undefined
				? { strategy: texture.mipmapStrategy }
				: {}),
			...(texture.alphaCutoffBias !== undefined
				? { bias: texture.alphaCutoffBias }
				: {}),
		},
	};
	const findings: ValidateFinding[] = [];
	const mipmapWarning = mipmapCutoutMeanWarning(
		report.alpha.predictedClassification,
		texture,
	);
	if (mipmapWarning !== undefined) {
		findings.push({ ...mipmapWarning });
	}
	if (animation.present) {
		const geometry = deriveAnimationGeometry(
			report.dimensions.width,
			report.dimensions.height,
			animation,
		);
		checkAnimationFrameIndices(animation, geometry.frameCount);
		const cycle = deriveAnimationCycle(animation, geometry.frameCount);
		const cycleSpread = {
			cycleTicks: cycle.cycleTicks,
			cycleMs: cycle.cycleMs,
			loopClosed: cycle.loopClosed,
		};
		section.animation = {
			present: true,
			...(animation.frametime !== undefined
				? { frametime: animation.frametime }
				: {}),
			...(animation.interpolate !== undefined
				? { interpolate: animation.interpolate }
				: {}),
			...(animation.width !== undefined ? { width: animation.width } : {}),
			...(animation.height !== undefined ? { height: animation.height } : {}),
			frameCount: geometry.frameCount,
			frameWidth: geometry.frameWidth,
			frameHeight: geometry.frameHeight,
			layout: geometry.layout,
			frameIndices: animation.frames.map((frame) => frame.index),
			...cycleSpread,
		};
		if (!cycle.loopClosed) {
			findings.push({
				code: "ANIMATION_LOOP_NOT_CLOSED",
				level: "warning",
				message:
					"animation playback starts and ends on different frames; seamless display may jump at the wrap.",
			});
		}
		// Playback-sequence length is independent of the physical frame count:
		// repeated or partial indices are legal; only out-of-range indices
		// fail via checkAnimationFrameIndices above.
	}
	const scaling = extractGuiScaling(document);
	if (scaling.kind === "nine_slice") {
		// The border is judged against the declared design dimensions, and
		// structural scaling problems throw INVALID_MCMETA above.
		const geometry = nineSliceGeometryError(
			scaling.width,
			scaling.height,
			scaling.border,
		);
		if (geometry !== undefined) {
			findings.push({
				code: "PACK_GUI_SCALING_BORDER",
				level: "error",
				message: geometry,
			});
		}
	}
	return { mcmeta: section, findings };
}

async function computeMcmetasLcmMcp(paths: string[]) {
	const cycles = [];
	for (const path of paths) {
		const animation = extractAnimationSection(
			parseMcmetaText(await readInputText(path, "mcmeta"), path),
		);
		const frameCount = animation.hasExplicitFrames
			? Math.max(0, ...animation.frames.map((frame) => frame.index + 1))
			: 0;
		cycles.push(deriveAnimationCycle(animation, frameCount));
	}
	return computeCycleLcm(cycles);
}

/** Read-only verdict with findings; never writes. */
export async function handleValidateAsset(
	args: ValidateAssetInput,
): Promise<McpTextResult> {
	try {
		const profile = parseProfile(args.profile);
		const target = resolveVersionTarget({
			...(args.minecraftVersion === undefined
				? {}
				: { minecraftVersion: args.minecraftVersion }),
			...(args.resourcePackVersion === undefined
				? {}
				: { resourcePackVersion: args.resourcePackVersion }),
		});
		let input: Uint8Array;
		try {
			input = new Uint8Array(await readFile(args.path));
		} catch {
			throw new McAssetError(
				"FILESYSTEM_ERROR",
				`Cannot read input: ${args.path}.`,
			);
		}
		const decoded = decodePng(input);
		const base = validateCanvas(decoded.canvas, {
			profile,
			packFormat: target.packFormat,
			sourceWarnings: decoded.warnings,
			filename: args.path,
			...(args.minColors !== undefined ? { minColors: args.minColors } : {}),
			...(args.maxColors !== undefined ? { maxColors: args.maxColors } : {}),
		});
		let report: ValidateReport = base;
		let mcmeta: ValidateMcmetaSection | undefined;
		if (args.mcmetaPath !== undefined && args.mcmetaPath !== "") {
			const wired = await readMcmetaSection(args.mcmetaPath, base);
			mcmeta = wired.mcmeta;
			const findings = [...base.findings, ...wired.findings];
			const verdict = findings.some((finding) => finding.level === "error")
				? "fail"
				: base.verdict;
			report = { ...base, findings, verdict };
		}
		return textResult({
			...report,
			version: versionReportShape(target),
			target: formatVersionTarget(target),
			coverage: { status: "complete", skipped: [] },
			...(mcmeta !== undefined ? { mcmeta } : {}),
		});
	} catch (error) {
		return errorResult(error);
	}
}

/**
 * Raster entry: decode the image, run the optional inline batch, then
 * write or embed the PNG bytes and the `.mcpx` source. Mirrors the
 * cmd-import.ts middle (decode, batch, encode, serialize) without the
 * CLI target/streaming machinery.
 */
export async function handleImportAsset(
	args: ImportAssetInput,
): Promise<McpTextResult> {
	try {
		const profile = parseProfile(args.profile);
		if (args.outputPngPath !== undefined) {
			assertMinecraftOutputPath(profile, args.outputPngPath);
		}
		const loaded = await loadRasterCanvas(args.inputPath);
		const canvas = loaded.canvas;
		const warnings: WarningNote[] = [...loaded.warnings];
		let applied = 0;
		let operations: BatchReport["operations"] = [];
		if (args.operations !== undefined && args.operations !== "") {
			const batch = applyBatchText(
				canvas,
				args.operations,
				defaultLayerFor(canvas),
			);
			applied = batch.applied;
			operations = batch.operations;
		}
		assertMcpxPaletteCapacity(collectCanvasColors(canvas).length);
		const pngBytes = encodePng(canvas);
		const mcpxText = ensureMcpxText(canvas, (warning) => {
			warnings.push({ code: warning.code, message: warning.message });
		});
		if (args.outputPngPath !== undefined) {
			await writeMcpArtifact(
				args.outputPngPath,
				pngBytes,
				mcpWriteOptions(args),
			);
		}
		if (args.outputMcpxPath !== undefined) {
			await writeMcpArtifact(
				args.outputMcpxPath,
				mcpxText,
				mcpWriteOptions(args),
			);
		}
		return inlinePngResult(
			{
				profile,
				applied,
				operations,
				warnings,
				...(args.outputPngPath !== undefined
					? { output: args.outputPngPath }
					: {}),
				...(args.outputMcpxPath !== undefined
					? { source: args.outputMcpxPath }
					: { mcpxText }),
			},
			pngBytes,
			{ outputPath: args.outputPngPath },
		);
	} catch (error) {
		return errorResult(error);
	}
}

/**
 * Editable-source entry: parse the `.mcpx` source, run the optional
 * inline batch, then write or embed the PNG bytes and the re-serialized
 * source. Mirrors the cmd-build.ts middle without stdin/file-flag support.
 */
export async function handleBuildAsset(
	args: BuildAssetInput,
): Promise<McpTextResult> {
	try {
		const profile = parseProfile(args.profile);
		requireMcpxSource("build_asset", args.sourcePath);
		if (args.outputPngPath !== undefined) {
			assertMinecraftOutputPath(profile, args.outputPngPath);
		}
		const loaded = await loadEditableCanvas(args.sourcePath);
		const canvas = loaded.canvas;
		const warnings: WarningNote[] = [...loaded.warnings];
		let applied = 0;
		let operations: BatchReport["operations"] = [];
		if (args.operations !== undefined && args.operations !== "") {
			const batch = applyBatchText(
				canvas,
				args.operations,
				defaultLayerFor(canvas),
			);
			applied = batch.applied;
			operations = batch.operations;
		}
		assertMcpxPaletteCapacity(collectCanvasColors(canvas).length);
		const pngBytes = encodePng(canvas);
		const mcpxText = ensureMcpxText(canvas, (warning) => {
			warnings.push({ code: warning.code, message: warning.message });
		});
		if (args.outputPngPath !== undefined) {
			await writeMcpArtifact(
				args.outputPngPath,
				pngBytes,
				mcpWriteOptions(args),
			);
		}
		if (args.outputMcpxPath !== undefined) {
			await writeMcpArtifact(
				args.outputMcpxPath,
				mcpxText,
				mcpWriteOptions(args),
			);
		}
		return inlinePngResult(
			{
				profile,
				applied,
				operations,
				warnings,
				...(args.outputPngPath !== undefined
					? { output: args.outputPngPath }
					: {}),
				...(args.outputMcpxPath !== undefined
					? { source: args.outputMcpxPath }
					: { mcpxText }),
			},
			pngBytes,
			{ outputPath: args.outputPngPath },
		);
	} catch (error) {
		return errorResult(error);
	}
}

function parseMcpDecimalInteger(text: string, what: string): number {
	if (!/^-?\d+$/.test(text)) {
		throw new McAssetError(
			"INVALID_COORDINATE",
			`${what} must be an integer, without rounding.`,
			{ value: text },
		);
	}
	return Number.parseInt(text, 10);
}

function splitMcpParts(raw: string, count: number, what: string): string[] {
	const parts = raw.split(",");
	if (parts.length !== count) {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			`${what} needs ${count} comma-separated integers.`,
			{ value: raw },
		);
	}
	return parts;
}

function parseMcpCropRect(raw: string): Rect {
	const parts = splitMcpParts(raw, 4, "crop");
	const rect: Rect = {
		x: parseMcpDecimalInteger(parts[0] as string, "Crop x"),
		y: parseMcpDecimalInteger(parts[1] as string, "Crop y"),
		width: parseMcpDecimalInteger(parts[2] as string, "Crop width"),
		height: parseMcpDecimalInteger(parts[3] as string, "Crop height"),
	};
	if (rect.width < 1 || rect.height < 1) {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			"Crop width and height must be at least 1.",
			{ value: raw },
		);
	}
	return rect;
}

function parseMcpPadAmounts(raw: string): {
	left: number;
	top: number;
	right: number;
	bottom: number;
} {
	const parts = splitMcpParts(raw, 4, "pad");
	return {
		left: parseMcpDecimalInteger(parts[0] as string, "Pad left"),
		top: parseMcpDecimalInteger(parts[1] as string, "Pad top"),
		right: parseMcpDecimalInteger(parts[2] as string, "Pad right"),
		bottom: parseMcpDecimalInteger(parts[3] as string, "Pad bottom"),
	};
}

function parseMcpPadColor(raw: string): RGBA {
	if (raw === "transparent") {
		return { r: 0, g: 0, b: 0, a: 0 };
	}
	const match = /^#([0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.exec(raw);
	if (match === null || match[1] === undefined) {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			"padColor must be transparent, #RRGGBB, or #RRGGBBAA.",
			{ value: raw },
		);
	}
	const digits = match[1];
	const byte = (index: number): number =>
		Number.parseInt(digits.slice(index, index + 2), 16);
	return {
		r: byte(0),
		g: byte(2),
		b: byte(4),
		a: digits.length === 8 ? byte(6) : 255,
	};
}

function parseMcpResizeSize(raw: string): { width: number; height: number } {
	const match = /^(\d+)x(\d+)$/i.exec(raw.trim());
	if (match === null || match[1] === undefined || match[2] === undefined) {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			"resize must look like WxH with positive integers.",
			{ value: raw },
		);
	}
	return {
		width: Number.parseInt(match[1], 10),
		height: Number.parseInt(match[2], 10),
	};
}

function parseMcpResizeMode(raw: string | undefined): ResizeMode | undefined {
	if (raw === undefined || raw === "") {
		return undefined;
	}
	if (raw !== "nearest" && raw !== "box" && raw !== "pixel-aware") {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			"resizeMode must be nearest, box, or pixel-aware.",
			{ value: raw },
		);
	}
	return raw;
}

function parseMcpTranslate(raw: string): { dx: number; dy: number } {
	const parts = splitMcpParts(raw, 2, "translate");
	return {
		dx: parseMcpDecimalInteger(parts[0] as string, "Translate dx"),
		dy: parseMcpDecimalInteger(parts[1] as string, "Translate dy"),
	};
}

/**
 * Single-geometry entry over a raster or `.mcpx` input: exactly one of
 * flip/rotate/crop/pad/resize/translate runs per call. Mirrors the
 * cmd-transform.ts validation order (selection conflict, exactly-one
 * count, resizeMode/padColor dependencies) and the same Core calls.
 */
export async function handleTransformAsset(
	args: TransformAssetInput,
): Promise<McpTextResult> {
	try {
		const profile = parseProfile(args.profile);
		if (args.outputPngPath !== undefined) {
			assertMinecraftOutputPath(profile, args.outputPngPath);
		}
		const hasSelection = args.selection !== undefined && args.selection !== "";
		const geometries = [
			args.flip,
			args.rotate,
			args.crop,
			args.pad,
			args.resize,
			args.translate,
		].filter((flag) => flag !== undefined && flag !== "");
		if (hasSelection && geometries.length > 0) {
			throw new McAssetError(
				"ARGUMENT_CONFLICT",
				"selection cannot be combined with geometry operations.",
			);
		}
		if (geometries.length === 0) {
			throw new McAssetError(
				"INVALID_ARGUMENT",
				"transform_asset needs exactly one geometry field: flip, rotate, crop, pad, resize, or translate.",
			);
		}
		if (geometries.length > 1) {
			throw new McAssetError(
				"ARGUMENT_CONFLICT",
				"transform_asset takes exactly one geometry operation per invocation; run them in separate calls.",
			);
		}
		if (
			args.resizeMode !== undefined &&
			(args.resize === undefined || args.resize === "")
		) {
			throw new McAssetError("INVALID_ARGUMENT", "resizeMode needs resize.");
		}
		if (
			args.padColor !== undefined &&
			args.padColor !== "" &&
			(args.pad === undefined || args.pad === "")
		) {
			throw new McAssetError("INVALID_ARGUMENT", "padColor needs pad.");
		}
		const loaded = await loadEditableCanvas(args.inputPath);
		const canvas = loaded.canvas;
		const warnings: WarningNote[] = [...loaded.warnings];
		resolveCommandSelection(canvas, args.selection, true);
		let detail = "";
		if (args.flip !== undefined) {
			if (args.flip === "h") {
				flipHorizontal(canvas);
			} else {
				flipVertical(canvas);
			}
			detail = `flip:${args.flip}`;
		} else if (args.rotate !== undefined) {
			if (args.rotate === 90) {
				rotate90(canvas);
			} else if (args.rotate === 180) {
				rotate180(canvas);
			} else {
				rotate270(canvas);
			}
			detail = `rotate:${args.rotate}`;
		} else if (args.crop !== undefined && args.crop !== "") {
			crop(canvas, parseMcpCropRect(args.crop));
			detail = `crop:${args.crop}`;
		} else if (args.pad !== undefined && args.pad !== "") {
			const amounts = parseMcpPadAmounts(args.pad);
			if (args.padColor !== undefined && args.padColor !== "") {
				pad(canvas, { ...amounts, color: parseMcpPadColor(args.padColor) });
			} else {
				pad(canvas, amounts);
			}
			detail = `pad:${args.pad}`;
		} else if (args.resize !== undefined && args.resize !== "") {
			const size = parseMcpResizeSize(args.resize);
			resize(
				canvas,
				size.width,
				size.height,
				parseMcpResizeMode(args.resizeMode),
			);
			detail = `resize:${args.resize}`;
		} else {
			const delta = parseMcpTranslate(args.translate as string);
			translate(canvas, delta.dx, delta.dy);
			detail = `translate:${args.translate}`;
		}
		assertMcpxPaletteCapacity(collectCanvasColors(canvas).length);
		const pngBytes = encodePng(canvas);
		const mcpxText = ensureMcpxText(canvas, (warning) => {
			warnings.push({ code: warning.code, message: warning.message });
		});
		if (args.outputPngPath !== undefined) {
			await writeMcpArtifact(
				args.outputPngPath,
				pngBytes,
				mcpWriteOptions(args),
			);
		}
		if (args.outputMcpxPath !== undefined) {
			await writeMcpArtifact(
				args.outputMcpxPath,
				mcpxText,
				mcpWriteOptions(args),
			);
		}
		return inlinePngResult(
			{
				profile,
				applied: 0,
				operations: [],
				warnings,
				geometry: detail,
				width: canvas.width,
				height: canvas.height,
				...(args.outputPngPath !== undefined
					? { output: args.outputPngPath }
					: {}),
				...(args.outputMcpxPath !== undefined
					? { source: args.outputMcpxPath }
					: { mcpxText }),
			},
			pngBytes,
			{ outputPath: args.outputPngPath },
		);
	} catch (error) {
		return errorResult(error);
	}
}

/**
 * Color-budget or explicit-palette entry over a raster or `.mcpx` input.
 * Mirrors the cmd-quantize.ts middle through the shared quantize-canvas
 * wiring: exactly one of colors or palette is required, reserved colors
 * stay byte-identical, and the selection restores unselected pixels
 * verbatim. Every source, budget, and output check runs before any file
 * is written.
 */
export async function handleQuantizeAsset(
	args: QuantizeAssetInput,
): Promise<McpTextResult> {
	try {
		const profile = parseProfile(args.profile);
		if (args.outputPngPath !== undefined) {
			assertMinecraftOutputPath(profile, args.outputPngPath);
		}
		const palettePath = args.palette === "" ? undefined : args.palette;
		if (args.colors !== undefined && palettePath !== undefined) {
			throw new McAssetError(
				"ARGUMENT_CONFLICT",
				"colors and palette cannot be combined; pass one.",
				{},
			);
		}
		const keepColors = normalizeKeepColors(args.keepColors ?? []);
		const colors =
			args.colors === undefined ? undefined : validateColorsOption(args.colors);
		const resolvedPalette =
			palettePath === undefined
				? undefined
				: await resolveQuantizePalette(palettePath);
		const scope = resolveLayerQuantizeScope({
			colors,
			palette: resolvedPalette?.colors,
			keepColors,
		});
		const loaded = await loadEditableCanvas(args.inputPath);
		const canvas = loaded.canvas;
		const warnings: WarningNote[] = [...loaded.warnings];
		const selection = resolveCommandSelection(canvas, args.selection, false);
		const before = snapshotLayerBytes(canvas);
		const colorCount = quantizeCanvasScope(canvas, selection, scope);
		const modifiedPixels = restoreUnselectedPixels(canvas, before, selection);
		assertMcpxPaletteCapacity(collectCanvasColors(canvas).length);
		const pngBytes = encodePng(canvas);
		const mcpxText = ensureMcpxText(canvas, (warning) => {
			warnings.push({ code: warning.code, message: warning.message });
		});
		const policy = mcpWriteOptions(args);
		const targets = {
			pngStdout: false,
			pngFiles:
				args.outputPngPath === undefined
					? []
					: [{ path: args.outputPngPath, force: policy.force }],
			mcpxFiles:
				args.outputMcpxPath === undefined
					? []
					: [{ path: args.outputMcpxPath, force: policy.force }],
		};
		const outputPlan = await planQuantizeOutputs(targets, {
			inputPath: args.inputPath,
			palette: palettePath,
			mkdir: policy.mkdir,
		});
		await writeQuantizeOutputs(
			outputPlan,
			targets,
			pngBytes,
			mcpxText,
			policy.mkdir,
		);
		return inlinePngResult(
			{
				profile,
				applied: 0,
				operations: [],
				warnings,
				...(scope.kind === "colors" ? { colors: scope.colors } : {}),
				...(resolvedPalette === undefined
					? {}
					: { palette: resolvedPalette.label }),
				colorCount,
				modifiedPixels,
				...(scope.keepColors.length > 0
					? { keepColors: scope.keepColors.map((color) => ({ ...color })) }
					: {}),
				...(selection.kind !== "all" ? { selection: args.selection } : {}),
				...(args.outputPngPath !== undefined
					? { output: args.outputPngPath }
					: {}),
				...(args.outputMcpxPath !== undefined
					? { source: args.outputMcpxPath }
					: { mcpxText }),
			},
			pngBytes,
			{ outputPath: args.outputPngPath },
		);
	} catch (error) {
		return errorResult(error);
	}
}

/** Detection-only report mode: refuse every write-side argument up front. */
function assertCleanupReportCompatible(args: CleanupAssetInput): boolean {
	if (args.reportOnly !== true) {
		return false;
	}
	const conflicts: string[] = [];
	if (args.fix !== undefined && args.fix !== "") {
		conflicts.push("fix");
	}
	if (args.outputPngPath !== undefined) {
		conflicts.push("outputPngPath");
	}
	if (args.outputMcpxPath !== undefined) {
		conflicts.push("outputMcpxPath");
	}
	if (args.force === true) {
		conflicts.push("force");
	}
	if (args.mkdir === true) {
		conflicts.push("mkdir");
	}
	if (conflicts.length > 0) {
		throw new McAssetError(
			"ARGUMENT_CONFLICT",
			`reportOnly cannot be combined with ${conflicts.join(", ")}.`,
			{ conflicts },
		);
	}
	return true;
}

function parseMcpFixClasses(
	raw: string | undefined,
): CleanupClass[] | undefined {
	if (raw === undefined || raw === "") {
		return undefined;
	}
	const names = raw.split(",").map((part) => part.trim());
	const out: CleanupClass[] = [];
	for (const name of names) {
		if (!(CLEANUP_CLASSES as readonly string[]).includes(name)) {
			throw new McAssetError(
				"INVALID_ARGUMENT",
				`Unknown cleanup class: ${name}. Expected one of ${CLEANUP_CLASSES.join(", ")}.`,
				{ class: name },
			);
		}
		const className = name as CleanupClass;
		if (!out.includes(className)) {
			out.push(className);
		}
	}
	return out;
}

/**
 * Detect-and-optionally-fix entry over a raster or `.mcpx` input.
 * Without `fix` the call still returns the artifacts with pixels
 * unchanged (detect and report only). Alpha-affecting classes need
 * allowRenderPassChange; the engine rejects the whole call otherwise.
 * With `reportOnly` the call is detection-only: it returns counts with
 * no image block and no file writes. Mirrors the cmd-cleanup.ts middle.
 */
export async function handleCleanupAsset(
	args: CleanupAssetInput,
): Promise<McpTextResult> {
	try {
		const reportOnly = assertCleanupReportCompatible(args);
		const profile = parseProfile(args.profile);
		if (args.outputPngPath !== undefined) {
			assertMinecraftOutputPath(profile, args.outputPngPath);
		}
		const fix = reportOnly ? undefined : parseMcpFixClasses(args.fix);
		const loaded = await loadEditableCanvas(args.inputPath);
		const canvas = loaded.canvas;
		const warnings: WarningNote[] = [...loaded.warnings];
		const selection = resolveCommandSelection(canvas, args.selection, false);
		const before = snapshotLayerBytes(canvas);
		const detected: Record<string, number> = {};
		const fixed: Record<string, number> = {};
		for (const name of CLEANUP_CLASSES) {
			detected[name] = 0;
			fixed[name] = 0;
		}
		if (fix === undefined) {
			for (const layer of canvas.layers) {
				const report = detectCleanup(canvas, layer.id);
				for (const name of CLEANUP_CLASSES) {
					detected[name] = (detected[name] as number) + report.detected[name];
				}
			}
		} else {
			for (const layer of canvas.layers) {
				const result = fixCleanup(canvas, layer.id, {
					fix,
					...(args.allowRenderPassChange === true
						? { allowRenderPassChange: true as const }
						: {}),
				});
				for (const name of CLEANUP_CLASSES) {
					detected[name] = (detected[name] as number) + result.detected[name];
					fixed[name] = (fixed[name] as number) + result.fixed[name];
				}
			}
		}
		const modifiedPixels = restoreUnselectedPixels(canvas, before, selection);
		if (reportOnly) {
			return textResult({
				profile,
				applied: 0,
				operations: [],
				warnings,
				detected,
				fixed,
				modifiedPixels,
				...(selection.kind !== "all" ? { selection: args.selection } : {}),
			});
		}
		assertMcpxPaletteCapacity(collectCanvasColors(canvas).length);
		const pngBytes = encodePng(canvas);
		const mcpxText = ensureMcpxText(canvas, (warning) => {
			warnings.push({ code: warning.code, message: warning.message });
		});
		if (args.outputPngPath !== undefined) {
			await writeMcpArtifact(
				args.outputPngPath,
				pngBytes,
				mcpWriteOptions(args),
			);
		}
		if (args.outputMcpxPath !== undefined) {
			await writeMcpArtifact(
				args.outputMcpxPath,
				mcpxText,
				mcpWriteOptions(args),
			);
		}
		return inlinePngResult(
			{
				profile,
				applied: 0,
				operations: [],
				warnings,
				detected,
				fixed,
				modifiedPixels,
				...(fix !== undefined ? { fix: [...fix] } : {}),
				...(selection.kind !== "all" ? { selection: args.selection } : {}),
				...(args.outputPngPath !== undefined
					? { output: args.outputPngPath }
					: {}),
				...(args.outputMcpxPath !== undefined
					? { source: args.outputMcpxPath }
					: { mcpxText }),
			},
			pngBytes,
			{ outputPath: args.outputPngPath },
		);
	} catch (error) {
		return errorResult(error);
	}
}

/**
 * Read-only palette reports over a raster or `.mcpx` input: extract
 * returns the distinct colors as an authoring palette, inspect returns
 * the frozen characteristic shape. Never writes.
 */
export async function handlePaletteAsset(
	args: PaletteAssetInput,
): Promise<McpTextResult> {
	try {
		if (args.mode !== "extract" && args.mode !== "inspect") {
			throw new McAssetError(
				"INVALID_ARGUMENT",
				"palette_asset mode must be extract or inspect.",
				{ mode: args.mode },
			);
		}
		const profile = parseProfile(undefined);
		const loaded = await loadEditableCanvas(args.inputPath);
		const pixels = flattenCanvas(loaded.canvas);
		if (args.mode === "extract") {
			const palette = extractPalette(pixels);
			return textResult({
				mode: "extract",
				profile,
				colorCount: palette.entries.length,
				entries: palette.entries.map((entry) => ({
					id: entry.id,
					color: toHex(entry.color),
					...(entry.role !== undefined ? { role: entry.role } : {}),
				})),
			});
		}
		const report = inspectPalette(pixels, loaded.canvas.palette);
		return textResult({ mode: "inspect", profile, ...report });
	} catch (error) {
		return errorResult(error);
	}
}

/**
 * Read-only material queries: list names the frozen builtins in registry
 * order, show prints one definition. Unknown ids are INVALID_ARGUMENT
 * via the material registry. Never writes.
 */
export async function handleMaterialAsset(
	args: MaterialAssetInput,
): Promise<McpTextResult> {
	try {
		const profile = parseProfile(undefined);
		if (args.mode === "list") {
			if (args.name !== undefined && args.name !== "") {
				throw new McAssetError(
					"INVALID_ARGUMENT",
					"material_asset list takes no name.",
					{ name: args.name },
				);
			}
			return textResult({
				mode: "list",
				profile,
				materials: listMaterialIds(),
			});
		}
		if (args.mode === "show") {
			if (args.name === undefined || args.name === "") {
				throw new McAssetError(
					"INVALID_ARGUMENT",
					"material_asset show needs a material name.",
				);
			}
			const definition = getMaterial(args.name);
			return textResult({
				mode: "show",
				profile,
				id: definition.id,
				characteristics: definition.characteristics,
				palette: definition.palette.entries.map((entry) => ({
					id: entry.id,
					color: toHex(entry.color),
					...(entry.role !== undefined ? { role: entry.role } : {}),
				})),
			});
		}
		throw new McAssetError(
			"INVALID_ARGUMENT",
			"material_asset mode must be list or show.",
			{ mode: args.mode },
		);
	} catch (error) {
		return errorResult(error);
	}
}

function tileSeamJson(report: TileSeamReport): Record<string, unknown> {
	const shape = (entry: { raw: number; pairs: number; score: number }) => ({
		raw: entry.raw,
		pairs: entry.pairs,
		score: formatTileScore(entry.score),
	});
	return {
		horizontal: shape(report.horizontal),
		vertical: shape(report.vertical),
		corner: shape(report.corner),
	};
}

function tileRepeatJson(report: TileRepetitionReport): Record<string, unknown> {
	return {
		score: formatTileScore(report.score),
		periodX: report.periodX,
		periodY: report.periodY,
	};
}

/**
 * Tile report and synthesis over a raster or `.mcpx` input: the seam and
 * repeat sections always describe the loaded input, and a corrected
 * section describes the written pixels when correction flags are given.
 * The PNG artifact (corrected pixels, or the NxN preview grid when
 * preview is set) is written to the explicit path or embedded; unlike
 * the CLI `--preview` flag, a preview without an output path embeds
 * instead of failing with OUTPUT_REQUIRED.
 */
export async function handleTileAsset(
	args: TileAssetInput,
): Promise<McpTextResult> {
	try {
		const profile = parseProfile(args.profile);
		if (args.outputPngPath !== undefined) {
			assertMinecraftOutputPath(profile, args.outputPngPath);
		}
		let previewTimes: 2 | 4 | 8 | undefined;
		if (args.preview !== undefined) {
			previewTimes = parsePreviewSize(args.preview);
		}
		let edge: TileAxis | undefined;
		if (args.edgeMatch !== undefined) {
			edge = parseTileAxis(args.edgeMatch, "--edge-match");
		}
		let brightness: TileAxis | undefined;
		if (args.brightnessMatch !== undefined) {
			brightness = parseTileAxis(args.brightnessMatch, "--brightness-match");
		}
		const loaded = await loadEditableCanvas(args.inputPath);
		const warnings: WarningNote[] = [...loaded.warnings];
		const canvas = loaded.canvas;
		const width = canvas.width;
		const height = canvas.height;
		const inputPixels = flattenCanvas(canvas);
		const seam = seamMetrics(inputPixels, width, height);
		const repeat = repetitionScore(inputPixels, width, height);
		const { pixels: correctedPixels, corrections } = applyTileCorrections(
			inputPixels,
			width,
			height,
			edge,
			brightness,
		);
		const corrected =
			corrections.length > 0
				? {
						seam: tileSeamJson(seamMetrics(correctedPixels, width, height)),
						repeat: tileRepeatJson(
							repetitionScore(correctedPixels, width, height),
						),
					}
				: undefined;
		let artifactPixels = correctedPixels;
		let artifactWidth = width;
		let artifactHeight = height;
		if (previewTimes !== undefined) {
			const preview = buildTilePreview(
				correctedPixels,
				width,
				height,
				previewTimes,
			);
			artifactPixels = preview.pixels;
			artifactWidth = preview.width;
			artifactHeight = preview.height;
			validateDimension(artifactWidth);
			validateDimension(artifactHeight);
		}
		const artifactCanvas = createCanvas(artifactWidth, artifactHeight);
		const layer = addLayer(artifactCanvas, { id: "base" });
		replaceLayerPixels(artifactCanvas, layer.id, artifactPixels);
		const pngBytes = encodePng(artifactCanvas);
		if (args.outputPngPath !== undefined) {
			await writeMcpArtifact(
				args.outputPngPath,
				pngBytes,
				mcpWriteOptions(args),
			);
		}
		return inlinePngResult(
			{
				profile,
				width,
				height,
				...(previewTimes !== undefined ? { preview: args.preview } : {}),
				seam: tileSeamJson(seam),
				repeat: tileRepeatJson(repeat),
				corrections,
				...(corrected !== undefined ? { corrected } : {}),
				warnings,
				...(args.outputPngPath !== undefined
					? { output: args.outputPngPath }
					: {}),
			},
			pngBytes,
			{ outputPath: args.outputPngPath },
		);
	} catch (error) {
		return errorResult(error);
	}
}

async function resolveMcpGeneratePalette(
	raw: string,
): Promise<{ colors: RGBA[]; label: string }> {
	if (isBuiltinMaterialId(raw)) {
		const entries = getMaterialPalette(raw).entries;
		return {
			colors: entries.map((entry) => ({ ...entry.color })),
			label: raw,
		};
	}
	if (!raw.toLowerCase().endsWith(".mcpx")) {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			`palette must be a builtin material id or an .mcpx path, got "${raw}".`,
			{ palette: raw },
		);
	}
	const text = await readInputText(raw, "palette file");
	const canvas = parseMcpx(text);
	const colors = (canvas.palette?.entries ?? []).map((entry) => ({
		...entry.color,
	}));
	if (colors.length === 0) {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			`Palette file has no [palette] colors: ${raw}.`,
			{ palette: raw },
		);
	}
	return { colors, label: raw };
}

/**
 * Deterministic pattern synthesis: no input file, pattern/size/palette/
 * seed drive the frozen procedural engine, and the PNG plus `.mcpx`
 * artifacts are written to the explicit paths or embedded. Mirrors the
 * cmd-generate.ts middle; the CLI OUTPUT_REQUIRED gate becomes
 * write-or-embed here.
 */
export async function handleGenerateAsset(
	args: GenerateAssetInput,
): Promise<McpTextResult> {
	try {
		const profile = parseProfile(args.profile);
		const pattern = parseGeneratePattern(args.pattern);
		const { width, height } = parsePixelizeSize(args.size);
		const seed = parseGenerateSeed(String(args.seed));
		if (args.outputPngPath !== undefined) {
			assertMinecraftOutputPath(profile, args.outputPngPath);
		}
		const resolved = await resolveMcpGeneratePalette(args.palette);
		const generated = generateProcedural(pattern, {
			width,
			height,
			seed,
			palette: resolved.colors,
		});
		const canvas = createCanvas(generated.width, generated.height);
		const layer = addLayer(canvas, { id: "base" });
		replaceLayerPixels(canvas, layer.id, generated.pixels);
		const warnings: WarningNote[] = [];
		assertMcpxPaletteCapacity(collectCanvasColors(canvas).length);
		const pngBytes = encodePng(canvas);
		const mcpxText = ensureMcpxText(canvas, (warning) => {
			warnings.push({ code: warning.code, message: warning.message });
		});
		if (args.outputPngPath !== undefined) {
			await writeMcpArtifact(
				args.outputPngPath,
				pngBytes,
				mcpWriteOptions(args),
			);
		}
		if (args.outputMcpxPath !== undefined) {
			await writeMcpArtifact(
				args.outputMcpxPath,
				mcpxText,
				mcpWriteOptions(args),
			);
		}
		return inlinePngResult(
			{
				profile,
				applied: 0,
				operations: [],
				warnings,
				pattern,
				seed,
				width: generated.width,
				height: generated.height,
				palette: resolved.label,
				...(args.outputPngPath !== undefined
					? { output: args.outputPngPath }
					: {}),
				...(args.outputMcpxPath !== undefined
					? { source: args.outputMcpxPath }
					: { mcpxText }),
			},
			pngBytes,
			{ outputPath: args.outputPngPath },
		);
	} catch (error) {
		return errorResult(error);
	}
}

/**
 * Image previews over a raster or `.mcpx` input: ascii and palette-map
 * are read-only reports, scale and nine-slice produce PNGs that are
 * written to the explicit path or embedded (the CLI OUTPUT_REQUIRED
 * gate becomes write-or-embed here). Nine-slice needs the explicit
 * mcmeta path; sibling files are never derived.
 */
export async function handlePreviewAsset(
	args: PreviewAssetInput,
): Promise<McpTextResult> {
	try {
		const profile = parseProfile(args.profile);
		if (args.mode === "ascii" || args.mode === "palette-map") {
			if (args.inputPath === undefined || args.inputPath === "") {
				throw new McAssetError(
					"INVALID_ARGUMENT",
					`preview_asset ${args.mode} mode needs inputPath.`,
				);
			}
			const loaded = await loadEditableCanvas(args.inputPath);
			const warnings: WarningNote[] = [...loaded.warnings];
			const canvas = loaded.canvas;
			const pixels = flattenCanvas(canvas);
			if (args.mode === "ascii") {
				const existing = (canvas.palette?.entries ?? []).map((entry) => ({
					id: entry.id,
					color: { ...entry.color },
				}));
				const doc = buildAsciiDoc(
					existing,
					pixels,
					canvas.width,
					canvas.height,
				);
				return textResult({
					mode: "ascii",
					profile,
					width: canvas.width,
					height: canvas.height,
					ascii: doc.lines,
					palette: doc.palette,
					warnings,
				});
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
			return textResult({
				mode: "palette-map",
				profile,
				width: canvas.width,
				height: canvas.height,
				colors,
				rows,
				warnings,
			});
		}
		if (args.mode === "scale") {
			if (args.scale === undefined) {
				throw new McAssetError(
					"INVALID_ARGUMENT",
					"preview_asset scale mode needs scale.",
				);
			}
			if (!Number.isInteger(args.scale) || args.scale < 1) {
				throw new McAssetError(
					"INVALID_ARGUMENT",
					`scale must be a positive integer, got "${args.scale}".`,
					{ scale: args.scale },
				);
			}
			if (args.outputPngPath !== undefined) {
				assertMinecraftOutputPath(profile, args.outputPngPath);
			}
			if (args.inputPath === undefined || args.inputPath === "") {
				throw new McAssetError(
					"INVALID_ARGUMENT",
					"preview_asset scale mode needs inputPath.",
				);
			}
			const loaded = await loadEditableCanvas(args.inputPath);
			const warnings: WarningNote[] = [...loaded.warnings];
			const canvas = loaded.canvas;
			const outWidth = canvas.width * args.scale;
			const outHeight = canvas.height * args.scale;
			validateDimension(outWidth);
			validateDimension(outHeight);
			resize(canvas, outWidth, outHeight, "nearest");
			const pngBytes = encodePng(canvas);
			if (args.outputPngPath !== undefined) {
				await writeMcpArtifact(
					args.outputPngPath,
					pngBytes,
					mcpWriteOptions(args),
				);
			}
			return inlinePngResult(
				{
					mode: "scale",
					profile,
					width: outWidth,
					height: outHeight,
					scale: args.scale,
					warnings,
					...(args.outputPngPath !== undefined
						? { output: args.outputPngPath }
						: {}),
				},
				pngBytes,
				{
					outputPath: args.outputPngPath,
					explicitScale: true,
				},
			);
		}
		if (args.mode === "nine-slice") {
			if (args.inputPath === undefined || args.inputPath === "") {
				throw new McAssetError(
					"INVALID_ARGUMENT",
					"preview_asset nine-slice mode needs inputPath.",
				);
			}
			const mcmetaPath = args.mcmetaPath;
			if (mcmetaPath === undefined || mcmetaPath === "") {
				throw new McAssetError(
					"INVALID_ARGUMENT",
					"preview_asset nine-slice mode needs mcmetaPath; sibling files are never derived.",
				);
			}
			if (args.outputPngPath !== undefined) {
				assertMinecraftOutputPath(profile, args.outputPngPath);
			}
			const loaded = await loadEditableCanvas(args.inputPath);
			const warnings: WarningNote[] = [...loaded.warnings];
			const canvas = loaded.canvas;
			const pixels = flattenCanvas(canvas);
			const scaling = extractGuiScaling(
				parseMcmetaText(await readInputText(mcmetaPath, "mcmeta"), mcmetaPath),
			);
			const findings: NineSliceFinding[] = [];
			const result: Record<string, unknown> = {
				mode: "nine-slice",
				profile,
				width: canvas.width,
				height: canvas.height,
				mcmeta: basename(mcmetaPath),
				scaling: { type: scaling.kind },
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
			const outPixels = pixels.slice();
			if (guides && scaling.kind === "nine_slice") {
				paintNineSliceGuides(outPixels, canvas.width, canvas.height, {
					...scaling.border,
				});
			}
			const outCanvas = createCanvas(canvas.width, canvas.height);
			const outLayer = addLayer(outCanvas, { id: "base" });
			replaceLayerPixels(outCanvas, outLayer.id, outPixels);
			const pngBytes = encodePng(outCanvas);
			if (args.outputPngPath !== undefined) {
				await writeMcpArtifact(
					args.outputPngPath,
					pngBytes,
					mcpWriteOptions(args),
				);
			}
			return inlinePngResult(
				{
					...result,
					warnings,
					...(args.outputPngPath !== undefined
						? { output: args.outputPngPath }
						: {}),
				},
				pngBytes,
				{ outputPath: args.outputPngPath },
			);
		}
		if (args.mode === "contact-sheet") {
			if (args.inputPath !== undefined && args.inputPath !== "") {
				throw new McAssetError(
					"ARGUMENT_CONFLICT",
					"preview_asset contact-sheet takes inputPaths, not inputPath.",
				);
			}
			const inputPaths = args.inputPaths ?? [];
			if (inputPaths.length === 0) {
				throw new McAssetError(
					"INVALID_ARGUMENT",
					"preview_asset contact-sheet needs inputPaths.",
				);
			}
			const canvases = [];
			for (const p of inputPaths) {
				const loaded = await loadRasterCanvas(p);
				canvases.push(loaded.canvas);
			}
			const report = buildContactSheet({
				inputs: canvases,
				names: inputPaths,
				columns: args.columns,
				scale: args.scale,
				background: args.background,
				pairMode: args.pairMode,
			});
			if (
				report.pageCount > 1 &&
				args.outputPngPath !== undefined &&
				!args.outputPngPath.includes("{page}")
			) {
				throw new McAssetError(
					"INVALID_ARGUMENT",
					"Multi-page contact sheet outputPngPath must contain {page}.",
				);
			}
			const pages: Array<Record<string, unknown>> = [];
			const images: InlinePngArtifact[] = [];
			for (let i = 0; i < report.pages.length; i += 1) {
				const page = report.pages[i];
				if (page === undefined) continue;
				const pngBytes = encodePng(page.canvas);
				if (args.outputPngPath !== undefined) {
					const target = args.outputPngPath.includes("{page}")
						? args.outputPngPath.replace("{page}", String(i + 1))
						: args.outputPngPath;
					await writeMcpArtifact(target, pngBytes, mcpWriteOptions(args));
					pages.push({ path: target, labelFallbacks: page.labelFallbacks });
				} else {
					const metadata: Record<string, unknown> = {
						labelFallbacks: page.labelFallbacks,
					};
					pages.push(metadata);
					images.push({ bytes: pngBytes, metadata });
				}
			}
			return inlinePngArtifacts(
				{
					mode: "contact-sheet",
					pageCount: report.pageCount,
					labelFallbacks: report.labelFallbacks,
					pages,
				},
				images,
				{
					outputPath: args.outputPngPath,
					explicitScale: args.scale !== undefined,
				},
			);
		}
		throw new McAssetError(
			"INVALID_ARGUMENT",
			"preview_asset mode must be ascii, palette-map, scale, nine-slice, or contact-sheet.",
			{ mode: args.mode },
		);
	} catch (error) {
		return errorResult(error);
	}
}

function compareMcpFrameBytes(a: string, b: string): number {
	return Buffer.compare(Buffer.from(a, "utf-8"), Buffer.from(b, "utf-8"));
}

async function loadMcpFramesDir(framesDir: string): Promise<{
	frames: PixelCanvas[];
	texts: string[];
	names: string[];
	warnings: WarningNote[];
}> {
	let entries: Array<{ name: string; isFile: boolean }>;
	try {
		const raw = await readdir(framesDir, { withFileTypes: true });
		entries = raw.map((entry) => ({
			name: entry.name,
			isFile: entry.isFile(),
		}));
	} catch {
		throw new McAssetError(
			"FILESYSTEM_ERROR",
			`Cannot read frames directory: ${framesDir}.`,
			{ path: framesDir },
		);
	}
	const warnings: WarningNote[] = [];
	for (const entry of entries) {
		if (!entry.isFile || !entry.name.toLowerCase().endsWith(".mcpx")) {
			warnings.push({
				code: "NON_MCPX_IGNORED",
				message: `Ignoring non-frame entry: ${entry.name}.`,
			});
		}
	}
	const names = entries
		.filter(
			(entry) => entry.isFile && entry.name.toLowerCase().endsWith(".mcpx"),
		)
		.map((entry) => entry.name)
		.sort(compareMcpFrameBytes);
	if (names.length === 0) {
		throw new McAssetError(
			"INVALID_ANIMATION_FRAME",
			`Frames directory holds no .mcpx frames: ${framesDir}.`,
			{ path: framesDir, count: 0 },
		);
	}
	const frames: PixelCanvas[] = [];
	const texts: string[] = [];
	for (const name of names) {
		const text = await readInputText(joinPath(framesDir, name), "frame input");
		frames.push(parseMcpx(text));
		texts.push(text);
	}
	createFrameSet(frames);
	return { frames, texts, names, warnings };
}

/**
 * Frame-set family over frames directories and sprite sheets, mirroring
 * the cmd-animate.ts middles: pack writes a sheet PNG (write or embed),
 * unpack/reorder/resize write frames under the explicit output
 * directory, validate and preview return read-only reports. The CLI
 * OUTPUT_REQUIRED gates become write-or-embed (pack) or
 * INVALID_ARGUMENT for a missing outputDir (unpack/reorder/resize).
 */

/**
 * Build frame source shared by the MCP build mode: explicit .grid files in
 * order, or a frames directory of .grid/.png/.mcpx files in natural order.
 * Geometry is gated through createFrameSet before any output decision.
 */
async function loadMcpBuildFrames(args: {
	grids?: string[] | undefined;
	framesDir?: string | undefined;
}): Promise<{
	frames: PixelCanvas[];
	texts: string[];
	names: string[];
	warnings: WarningNote[];
}> {
	const hasGrids = args.grids !== undefined && args.grids.length > 0;
	const hasDir = args.framesDir !== undefined && args.framesDir !== "";
	if (hasGrids && hasDir) {
		throw new McAssetError(
			"ARGUMENT_CONFLICT",
			"animate_asset build accepts grids or framesDir, not both.",
		);
	}
	if (hasGrids) {
		const paths = args.grids as string[];
		for (const path of paths) {
			if (path === "" || !path.toLowerCase().endsWith(".grid")) {
				throw new McAssetError(
					"INVALID_ARGUMENT",
					`animate_asset build grids entries must be .grid files, got "${path}".`,
					{ path },
				);
			}
		}
		const frames: PixelCanvas[] = [];
		const texts: string[] = [];
		for (const path of paths) {
			const text = await readInputText(path, "frame input");
			frames.push(parseGridFile(text));
			texts.push(text);
		}
		createFrameSet(frames);
		return { frames, texts, names: [...paths], warnings: [] };
	}
	if (!hasDir) {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			"animate_asset build needs grids or framesDir with an explicit source.",
		);
	}
	const framesDir = args.framesDir as string;
	let entries: Array<{ name: string; isFile: boolean }>;
	try {
		const raw = await readdir(framesDir, { withFileTypes: true });
		entries = raw.map((entry) => ({
			name: entry.name,
			isFile: entry.isFile(),
		}));
	} catch {
		throw new McAssetError(
			"FILESYSTEM_ERROR",
			`Cannot read frames directory: ${framesDir}.`,
			{ path: framesDir },
		);
	}
	const warnings: WarningNote[] = [];
	const isFrame = (name: string): boolean => {
		const lower = name.toLowerCase();
		return (
			lower.endsWith(".grid") ||
			lower.endsWith(".png") ||
			lower.endsWith(".mcpx")
		);
	};
	for (const entry of entries) {
		if (!entry.isFile || !isFrame(entry.name)) {
			warnings.push({
				code: "NON_FRAME_IGNORED",
				message: `Ignoring non-frame entry: ${entry.name}.`,
			});
		}
	}
	const names = entries
		.filter((entry) => entry.isFile && isFrame(entry.name))
		.map((entry) => entry.name)
		.sort(naturalFrameNameCompare);
	if (names.length === 0) {
		throw new McAssetError(
			"INVALID_ANIMATION_FRAME",
			`Frames directory holds no .grid/.png/.mcpx frames: ${framesDir}.`,
			{ path: framesDir, count: 0 },
		);
	}
	const frames: PixelCanvas[] = [];
	const texts: string[] = [];
	for (const name of names) {
		const path = joinPath(framesDir, name);
		const lower = name.toLowerCase();
		if (lower.endsWith(".png")) {
			const decoded = decodePng(await readInputFile(path, "frame input"));
			frames.push(decoded.canvas);
			texts.push("");
		} else if (lower.endsWith(".grid")) {
			const text = await readInputText(path, "frame input");
			frames.push(parseGridFile(text));
			texts.push(text);
		} else {
			const text = await readInputText(path, "frame input");
			frames.push(parseMcpx(text));
			texts.push(text);
		}
	}
	createFrameSet(frames);
	return { frames, texts, names, warnings };
}

export async function handleAnimateAsset(
	args: AnimateAssetInput,
): Promise<McpTextResult> {
	try {
		const profile = parseProfile(args.profile);
		if (args.mode === "pack") {
			const layout = parseAnimationLayout(args.layout);
			const columns = parseGridColumns(
				layout,
				args.columns === undefined ? undefined : String(args.columns),
			);
			if (args.framesDir === undefined || args.framesDir === "") {
				throw new McAssetError(
					"INVALID_ARGUMENT",
					"animate_asset pack needs framesDir with an explicit directory.",
				);
			}
			if (args.outputPngPath !== undefined) {
				assertMinecraftOutputPath(profile, args.outputPngPath);
			}
			const loaded = await loadMcpFramesDir(args.framesDir);
			const frameSet = createFrameSet(loaded.frames);
			const sheet = packFrameSet(frameSet, layout, columns);
			const canvas = createCanvas(sheet.width, sheet.height);
			const layer = addLayer(canvas, { id: "base" });
			replaceLayerPixels(canvas, layer.id, sheet.pixels);
			const pngBytes = encodePng(canvas);
			if (args.outputPngPath !== undefined) {
				await writeMcpArtifact(
					args.outputPngPath,
					pngBytes,
					mcpWriteOptions(args),
				);
			}
			return inlinePngResult(
				{
					mode: "pack",
					profile,
					frameCount: frameSet.frames.length,
					frameWidth: frameSet.frameWidth,
					frameHeight: frameSet.frameHeight,
					layout,
					...(columns !== undefined ? { columns } : {}),
					width: sheet.width,
					height: sheet.height,
					warnings: loaded.warnings,
					...(args.outputPngPath !== undefined
						? { output: args.outputPngPath }
						: {}),
				},
				pngBytes,
				{ outputPath: args.outputPngPath },
			);
		}
		if (args.mode === "sweep") {
			if (args.inputPath === undefined || args.inputPath === "") {
				throw new McAssetError(
					"INVALID_ARGUMENT",
					"animate_asset sweep needs inputPath with a still image.",
				);
			}
			// The tool surface carries no style field: the band takes the
			// builtin default style's animation rules, and every given field
			// overrides exactly one of them.
			const style = await resolveStyle("vanilla");
			const rules = style.animation;
			const angle = args.angle ?? rules.sweepAngleDegrees;
			const width = args.width ?? rules.sweepWidthPixels;
			const frames = args.frames ?? rules.sweepFrames;
			const frametime = args.frametime ?? rules.frametime;
			const holdTicks = args.holdTicks ?? rules.holdTicks;
			const colorSource = args.color ?? rules.sweepColor;
			const sweep = generateSweepFrames({
				canvas: decodePng(await readInputFile(args.inputPath, "sweep input"))
					.canvas,
				angleDegrees: angle,
				widthPixels: width,
				color: parseSweepColor(colorSource),
				frames,
			});
			const sheet = packFrameSet(sweep.frameSet, "vertical");
			const pngBytes = sheetPngBytes(sheet.pixels, sheet.width, sheet.height);
			const document = generateAnimationMcmeta({
				sheetWidth: sheet.width,
				sheetHeight: sheet.height,
				frameSize: `${sweep.frameSet.frameWidth}`,
				frametime,
				preset: rules.timelinePreset,
				holdTicks,
				interpolate: rules.interpolate,
			}).text;
			if (args.outputPngPath !== undefined) {
				assertMinecraftOutputPath(profile, args.outputPngPath);
				await writeMcpArtifact(
					args.outputPngPath,
					pngBytes,
					mcpWriteOptions(args),
				);
			}
			if (args.outputMcmetaPath !== undefined) {
				const policy = mcpWriteOptions(args);
				const plan = await planMcmetaOutput({
					output: args.outputMcmetaPath,
					inputPath: args.inputPath,
					force: policy.force,
					mkdir: policy.mkdir,
				});
				await writeMcmetaOutput(plan, document, policy.mkdir);
			}
			return inlinePngResult(
				{
					mode: "sweep",
					profile,
					frameCount: sweep.frameSet.frames.length,
					frameWidth: sweep.frameSet.frameWidth,
					frameHeight: sweep.frameSet.frameHeight,
					layout: "vertical",
					angle,
					width,
					color: colorSource,
					sheetWidth: sheet.width,
					sheetHeight: sheet.height,
					...(args.outputPngPath !== undefined
						? { output: args.outputPngPath }
						: {}),
					...(args.outputMcmetaPath !== undefined
						? { outputMcmeta: args.outputMcmetaPath, mcmetaText: document }
						: { mcmetaText: document }),
					warnings: [],
				},
				pngBytes,
				{ outputPath: args.outputPngPath },
			);
		}
		if (args.mode === "unpack") {
			const layout = parseAnimationLayout(args.layout);
			const columns = parseGridColumns(
				layout,
				args.columns === undefined ? undefined : String(args.columns),
			);
			const size = parseFrameSize(args.frameSize);
			if (args.sheetPath === undefined || args.sheetPath === "") {
				throw new McAssetError(
					"INVALID_ARGUMENT",
					"animate_asset unpack needs sheetPath with a sprite sheet.",
				);
			}
			if (args.outputDir === undefined || args.outputDir === "") {
				throw new McAssetError(
					"INVALID_ARGUMENT",
					"animate_asset unpack needs outputDir with an explicit directory.",
				);
			}
			await assertOutputDirectory(args.outputDir, args.mkdir === true);
			const bytes = await readInputFile(args.sheetPath, "sheet input");
			const decoded = decodePng(bytes);
			const sheetLayer = decoded.canvas.layers[0];
			if (sheetLayer === undefined) {
				throw new McAssetError("INTERNAL_ERROR", "Decoded sheet has no layer.");
			}
			if (args.mcmetaPath !== undefined && args.mcmetaPath !== "") {
				const animation = extractAnimationSection(
					parseMcmetaText(
						await readInputText(args.mcmetaPath, "mcmeta"),
						args.mcmetaPath,
					),
				);
				if (animation.present) {
					const geometry = deriveAnimationGeometry(
						decoded.canvas.width,
						decoded.canvas.height,
						animation,
					);
					if (
						geometry.frameWidth !== size.width ||
						geometry.frameHeight !== size.height
					) {
						throw new McAssetError(
							"INVALID_ANIMATION_FRAME",
							`mcmeta frame size ${geometry.frameWidth}x${geometry.frameHeight} does not match frameSize ${size.width}x${size.height}.`,
							{
								layout,
								sheetWidth: decoded.canvas.width,
								sheetHeight: decoded.canvas.height,
								frameWidth: size.width,
								frameHeight: size.height,
								expected: {
									width: geometry.frameWidth,
									height: geometry.frameHeight,
								},
								actual: { width: size.width, height: size.height },
							},
						);
					}
					checkAnimationFrameIndices(animation, geometry.frameCount);
					// Playback-sequence length is independent of the physical
					// frame count: unpack keeps the geometry and index-range
					// checks above, but repeated or partial indices are legal.
				}
			}
			const frameSet = unpackSheetToFrameSet(
				sheetLayer.pixels,
				decoded.canvas.width,
				decoded.canvas.height,
				layout,
				size.width,
				size.height,
				columns,
			);
			const format = parseFrameOutputFormat(args.format);
			const files: string[] = [];
			for (let index = 0; index < frameSet.frames.length; index += 1) {
				const frame = frameSet.frames[index] as PixelCanvas;
				const name = frameOutputFileName(index, frameSet.frames.length, format);
				const source = frame.layers[0];
				if (source === undefined) {
					throw new McAssetError(
						"INTERNAL_ERROR",
						"Unpacked frame has no layer to write.",
					);
				}
				const payload =
					format === "png"
						? sheetPngBytes(source.pixels, frame.width, frame.height)
						: ensureMcpxText(frame, () => {});
				await writeMcpArtifact(
					joinPath(args.outputDir, name),
					payload,
					mcpWriteOptions(args),
				);
				files.push(name);
			}
			return textResult({
				mode: "unpack",
				profile,
				frameCount: frameSet.frames.length,
				frameWidth: frameSet.frameWidth,
				frameHeight: frameSet.frameHeight,
				layout,
				...(columns !== undefined ? { columns } : {}),
				format,
				outputDir: args.outputDir,
				files,
				warnings: [],
			});
		}
		if (args.mode === "reorder") {
			if (args.framesDir === undefined || args.framesDir === "") {
				throw new McAssetError(
					"INVALID_ARGUMENT",
					"animate_asset reorder needs framesDir with an explicit directory.",
				);
			}
			if (args.outputDir === undefined || args.outputDir === "") {
				throw new McAssetError(
					"INVALID_ARGUMENT",
					"animate_asset reorder needs outputDir with an explicit directory.",
				);
			}
			await assertOutputDirectory(args.outputDir, args.mkdir === true);
			const loaded = await loadMcpFramesDir(args.framesDir);
			const order = parseFrameOrder(args.order, loaded.frames.length);
			const reordered = reorderFrames(loaded.texts, order);
			const files: string[] = [];
			for (let index = 0; index < reordered.length; index += 1) {
				const name = frameFileName(index, reordered.length);
				await writeMcpArtifact(
					joinPath(args.outputDir, name),
					reordered[index] as string,
					mcpWriteOptions(args),
				);
				files.push(name);
			}
			return textResult({
				mode: "reorder",
				profile,
				frameCount: reordered.length,
				order,
				outputDir: args.outputDir,
				files,
				warnings: loaded.warnings,
			});
		}
		if (args.mode === "resize") {
			const size = parseFrameSize(args.frameSize);
			const resizeMode = args.resizeMode ?? "nearest";
			if (args.framesDir === undefined || args.framesDir === "") {
				throw new McAssetError(
					"INVALID_ARGUMENT",
					"animate_asset resize needs framesDir with an explicit directory.",
				);
			}
			if (args.outputDir === undefined || args.outputDir === "") {
				throw new McAssetError(
					"INVALID_ARGUMENT",
					"animate_asset resize needs outputDir with an explicit directory.",
				);
			}
			await assertOutputDirectory(args.outputDir, args.mkdir === true);
			const loaded = await loadMcpFramesDir(args.framesDir);
			const frameSet = createFrameSet(loaded.frames);
			resizeFrameSet(frameSet, size.width, size.height, resizeMode);
			const files: string[] = [];
			for (let index = 0; index < frameSet.frames.length; index += 1) {
				const frame = frameSet.frames[index] as PixelCanvas;
				const name = frameFileName(index, frameSet.frames.length);
				const text = ensureMcpxText(frame, () => {});
				await writeMcpArtifact(
					joinPath(args.outputDir, name),
					text,
					mcpWriteOptions(args),
				);
				files.push(name);
			}
			return textResult({
				mode: "resize",
				profile,
				frameCount: frameSet.frames.length,
				frameWidth: size.width,
				frameHeight: size.height,
				resizeMode,
				outputDir: args.outputDir,
				files,
				warnings: loaded.warnings,
			});
		}
		if (args.mode === "validate") {
			const hasSheetV = args.sheetPath !== undefined && args.sheetPath !== "";
			const hasDirV = args.framesDir !== undefined && args.framesDir !== "";
			if (hasSheetV && hasDirV)
				throw new McAssetError(
					"ARGUMENT_CONFLICT",
					"animate_asset validate accepts sheetPath or framesDir, not both.",
				);
			let frameSetV: ReturnType<typeof createFrameSet>;
			let loadedWarningsV: WarningNote[] = [];
			if (hasSheetV) {
				if (args.mcmetaPath === undefined || args.mcmetaPath === "")
					throw new McAssetError(
						"INVALID_ARGUMENT",
						"animate_asset validate with sheetPath needs mcmetaPath.",
					);
				const decodedV = decodePng(
					await readInputFile(args.sheetPath as string, "sheet input"),
				);
				const layerV = decodedV.canvas.layers[0];
				if (layerV === undefined)
					throw new McAssetError(
						"INTERNAL_ERROR",
						"Decoded sheet has no layer.",
					);
				const animV = extractAnimationSection(
					parseMcmetaText(
						await readInputText(args.mcmetaPath, "mcmeta"),
						args.mcmetaPath,
					),
				);
				const sizeV = resolveFrameSize({
					raw: args.frameSize,
					sheetWidth: decodedV.canvas.width,
					sheetHeight: decodedV.canvas.height,
					mcmetaWidth: animV.width,
					mcmetaHeight: animV.height,
				});
				frameSetV = unpackSheetToFrameSet(
					layerV.pixels,
					decodedV.canvas.width,
					decodedV.canvas.height,
					"vertical",
					sizeV.width,
					sizeV.height,
				);
				if (animV.present)
					checkAnimationFrameIndices(animV, frameSetV.frames.length);
			} else if (hasDirV) {
				const loaded = await loadMcpFramesDir(args.framesDir as string);
				loadedWarningsV = loaded.warnings;
				frameSetV = createFrameSet(loaded.frames);
			} else {
				throw new McAssetError(
					"INVALID_ARGUMENT",
					"animate_asset validate needs framesDir with an explicit directory.",
				);
			}
			const frameSet = frameSetV;
			const report = describeFrameSet(frameSet);
			if (args.mcmetaPath !== undefined && args.mcmetaPath !== "") {
				const animation = extractAnimationSection(
					parseMcmetaText(
						await readInputText(args.mcmetaPath, "mcmeta"),
						args.mcmetaPath,
					),
				);
				if (animation.present) {
					const expectedWidth = animation.width ?? frameSet.frameWidth;
					const expectedHeight = animation.height ?? frameSet.frameHeight;
					if (
						expectedWidth !== frameSet.frameWidth ||
						expectedHeight !== frameSet.frameHeight
					) {
						throw new McAssetError(
							"INVALID_ANIMATION_FRAME",
							`mcmeta frame size ${expectedWidth}x${expectedHeight} does not match frames ${frameSet.frameWidth}x${frameSet.frameHeight}.`,
							{
								expected: { width: expectedWidth, height: expectedHeight },
								actual: {
									width: frameSet.frameWidth,
									height: frameSet.frameHeight,
								},
							},
						);
					}
					checkAnimationFrameIndices(animation, frameSet.frames.length);
					// Playback-sequence length is independent of the physical
					// frame count: repeated or partial indices are legal; only
					// out-of-range indices fail via the check above.
				}
			}
			if (report.verdict === "fail") {
				throw new McAssetError(
					"VALIDATION_FAILED",
					`animate validate failed: ${report.frameCount} frames.`,
				);
			}
			// Shared LCM cycle across the supplied timelines (validate only).
			const lcmReportV =
				args.mcmetas !== undefined && args.mcmetas.length > 0
					? await computeMcmetasLcmMcp(args.mcmetas)
					: undefined;
			const deltasV =
				args.deltas === true ? computeFrameDeltas(frameSet) : undefined;
			const warningsV: WarningNote[] = [
				...loadedWarningsV,
				...(deltasV
					? deltasV.warnings.map((w) => ({ code: w.code, message: w.message }))
					: []),
			];
			return textResult({
				...report,
				profile,
				warnings: warningsV,
				...(deltasV
					? { frameDeltas: deltasV.frameDeltas, seamDelta: deltasV.seamDelta }
					: {}),
				...(lcmReportV !== undefined
					? {
							lcmTicks: lcmReportV.lcmTicks,
							lcmMs: lcmReportV.lcmMs,
							cycles: lcmReportV.timelines,
						}
					: {}),
			});
		}
		if (args.mode === "preview") {
			const hasSheet = args.sheetPath !== undefined && args.sheetPath !== "";
			const hasDir = args.framesDir !== undefined && args.framesDir !== "";
			if (hasSheet && hasDir) {
				throw new McAssetError(
					"ARGUMENT_CONFLICT",
					"animate_asset preview accepts sheetPath or framesDir, not both.",
				);
			}
			if (hasSheet) {
				if (args.mcmetaPath === undefined || args.mcmetaPath === "") {
					throw new McAssetError(
						"INVALID_ARGUMENT",
						"animate_asset preview with sheetPath needs mcmetaPath.",
					);
				}
				const decoded = decodePng(
					await readInputFile(args.sheetPath as string, "sheet input"),
				);
				const sheetLayer = decoded.canvas.layers[0];
				if (sheetLayer === undefined) {
					throw new McAssetError(
						"INTERNAL_ERROR",
						"Decoded sheet has no layer.",
					);
				}
				const animation = extractAnimationSection(
					parseMcmetaText(
						await readInputText(args.mcmetaPath, "mcmeta"),
						args.mcmetaPath,
					),
				);
				const size = resolveFrameSize({
					raw: args.frameSize,
					sheetWidth: decoded.canvas.width,
					sheetHeight: decoded.canvas.height,
					mcmetaWidth: animation.width,
					mcmetaHeight: animation.height,
				});
				const frameSet = unpackSheetToFrameSet(
					sheetLayer.pixels,
					decoded.canvas.width,
					decoded.canvas.height,
					"vertical",
					size.width,
					size.height,
				);
				if (animation.present) {
					checkAnimationFrameIndices(animation, frameSet.frames.length);
				}
				const scale =
					args.buildScale === undefined
						? 1
						: parsePreviewScale(String(args.buildScale));
				const frames = buildApngPreviewFrames(frameSet, animation, scale);
				const apngBytes = encodeApng({
					width: frameSet.frameWidth * scale,
					height: frameSet.frameHeight * scale,
					frames,
				});
				if (args.outputApngPath !== undefined) {
					assertMinecraftOutputPath(profile, args.outputApngPath);
					await writeMcpArtifact(
						args.outputApngPath,
						apngBytes,
						mcpWriteOptions(args),
					);
				}
				const report = {
					mode: "preview",
					profile,
					layout: "vertical",
					source: "sheet",
					frameCount: frameSet.frames.length,
					frameWidth: frameSet.frameWidth,
					frameHeight: frameSet.frameHeight,
					sheetWidth: decoded.canvas.width,
					sheetHeight: decoded.canvas.height,
					scale,
					apngFrameCount: frames.length,
					frames: frames.map((frame, index) => ({
						index,
						sourceIndex: frame.sourceIndex,
						delayNum: frame.delayNum,
						delayDen: frame.delayDen,
					})),
					...(args.outputApngPath !== undefined
						? { outputApng: args.outputApngPath }
						: {}),
					warnings: [],
				};
				if (args.outputApngPath === undefined) {
					throw new McAssetError(
						"INVALID_ARGUMENT",
						"animate_asset preview with sheetPath needs outputApngPath; APNG bytes are never inlined.",
					);
				}
				return textResult(report);
			}
			const layout = parseAnimationLayout(args.layout);
			const columns = parseGridColumns(
				layout,
				args.columns === undefined ? undefined : String(args.columns),
			);
			if (args.framesDir === undefined || args.framesDir === "") {
				throw new McAssetError(
					"INVALID_ARGUMENT",
					"animate_asset preview needs framesDir with an explicit directory.",
				);
			}
			const loaded = await loadMcpFramesDir(args.framesDir);
			const frameSet = createFrameSet(loaded.frames);
			const sheet = packFrameSet(frameSet, layout, columns);
			let output: string | undefined;
			if (args.outputPngPath !== undefined) {
				assertMinecraftOutputPath(profile, args.outputPngPath);
				await writeMcpArtifact(
					args.outputPngPath,
					sheetPngBytes(sheet.pixels, sheet.width, sheet.height),
					mcpWriteOptions(args),
				);
				output = args.outputPngPath;
			}
			return textResult({
				mode: "preview",
				profile,
				layout,
				...(columns !== undefined ? { columns } : {}),
				frameCount: frameSet.frames.length,
				frameWidth: frameSet.frameWidth,
				frameHeight: frameSet.frameHeight,
				sheetWidth: sheet.width,
				sheetHeight: sheet.height,
				frames: frameSet.frames.map((_, index) => ({ index })),
				...(output !== undefined ? { output } : {}),
				warnings: loaded.warnings,
			});
		}
		if (args.mode === "build") {
			const hasGrids =
				args.grids !== undefined && (args.grids as string[]).length > 0;
			const hasDir = args.framesDir !== undefined && args.framesDir !== "";
			if (hasGrids && hasDir) {
				throw new McAssetError(
					"ARGUMENT_CONFLICT",
					"animate_asset build accepts grids or framesDir, not both.",
				);
			}
			if (!hasGrids && !hasDir) {
				throw new McAssetError(
					"INVALID_ARGUMENT",
					"animate_asset build needs grids or framesDir with an explicit source.",
				);
			}
			const outputPngPath = args.outputPngPath;
			const outputMcmetaPath = args.outputMcmetaPath;
			const outputApngPath = args.outputApngPath;

			if (
				outputPngPath === undefined &&
				outputMcmetaPath === undefined &&
				outputApngPath === undefined
			) {
				throw new McAssetError(
					"INVALID_ARGUMENT",
					"animate_asset build needs outputPngPath, outputMcmetaPath, or outputApngPath.",
				);
			}
			if (args.outputPngPath !== undefined) {
				assertMinecraftOutputPath(profile, args.outputPngPath as string);
			}
			if (args.outputApngPath !== undefined) {
				assertMinecraftOutputPath(profile, args.outputApngPath as string);
			}
			const loaded = await loadMcpBuildFrames(args);
			const frameSet = createFrameSet(loaded.frames);
			const sheet = packFrameSet(frameSet, "vertical");
			const document = generateAnimationMcmeta({
				sheetWidth: sheet.width,
				sheetHeight: sheet.height,
				frameSize: `${frameSet.frameWidth}x${frameSet.frameHeight}`,
				frametime: args.frametime,
				frames: args.buildTimeline,
				interpolate: args.buildInterpolate,
			}).text;
			const scale =
				args.buildScale === undefined
					? 1
					: parsePreviewScale(String(args.buildScale));
			let apngFrames: ReturnType<typeof buildApngPreviewFrames> | undefined;
			let apngBytes: Uint8Array | undefined;
			if (outputApngPath !== undefined) {
				const animation = extractAnimationSection(
					parseMcmetaText(document, outputMcmetaPath ?? "generated"),
				);
				apngFrames = buildApngPreviewFrames(frameSet, animation, scale);
				const builtFrames = apngFrames as NonNullable<
					ReturnType<typeof buildApngPreviewFrames>
				>;
				apngBytes = encodeApng({
					width: frameSet.frameWidth * scale,
					height: frameSet.frameHeight * scale,
					frames: builtFrames,
				});
			}
			const writeOptions = mcpWriteOptions(args);
			const written: string[] = [];
			if (outputPngPath !== undefined) {
				await writeMcpArtifact(
					outputPngPath as string,
					sheetPngBytes(sheet.pixels, sheet.width, sheet.height),
					writeOptions,
				);
				written.push(outputPngPath as string);
			}
			if (outputMcmetaPath !== undefined) {
				await writeMcpArtifact(
					outputMcmetaPath as string,
					document,
					writeOptions,
				);
				written.push(outputMcmetaPath as string);
			}
			if (outputApngPath !== undefined && apngBytes !== undefined) {
				await writeMcpArtifact(
					outputApngPath as string,
					apngBytes as Uint8Array,
					writeOptions,
				);
				written.push(outputApngPath as string);
			}
			const report = {
				mode: "build",
				profile,
				source: hasGrids ? "grids" : "frames-dir",
				frameCount: frameSet.frames.length,
				frameWidth: frameSet.frameWidth,
				frameHeight: frameSet.frameHeight,
				layout: "vertical",
				sheetWidth: sheet.width,
				sheetHeight: sheet.height,
				...(outputPngPath !== undefined ? { output: outputPngPath } : {}),
				...(outputMcmetaPath !== undefined
					? { outputMcmeta: outputMcmetaPath, mcmetaText: document }
					: {}),
				...(outputApngPath !== undefined
					? {
							outputApng: outputApngPath,
							scale,
							apngFrameCount: apngFrames?.length,
						}
					: {}),
				warnings: loaded.warnings,
			};
			return textResult(report);
		}
		throw new McAssetError(
			"INVALID_ARGUMENT",
			"animate_asset mode must be pack, sweep, unpack, reorder, resize, validate, preview, or build.",
			{ mode: args.mode },
		);
	} catch (error) {
		return errorResult(error);
	}
}

/**
 * Read-only pack verdict: scans the pack root with the pure engine and
 * returns the report plus the version echo. A `fail` verdict is a normal
 * result carrying findings (like validate_asset), never an error; the
 * CLI exit-3 mapping stays on the CLI side. Never writes.
 */
async function assertPackLayerRoot(
	layerPath: string | undefined,
	label: string,
): Promise<void> {
	if (layerPath === undefined || layerPath === "") {
		return;
	}
	try {
		const root = await stat(layerPath);
		if (!root.isDirectory()) {
			throw new McAssetError(
				"FILESYSTEM_ERROR",
				`${label} root is not a directory: ${layerPath}.`,
			);
		}
		await readdir(layerPath);
	} catch (error) {
		if (error instanceof McAssetError) {
			throw error;
		}
		throw new McAssetError(
			"FILESYSTEM_ERROR",
			`Cannot read ${label.toLowerCase()} root: ${layerPath}.`,
		);
	}
}
export async function handleValidatePackAsset(
	args: ValidatePackAssetInput,
): Promise<McpTextResult> {
	try {
		const target = resolveVersionTarget({
			...(args.minecraftVersion === undefined
				? {}
				: { minecraftVersion: args.minecraftVersion }),
			...(args.resourcePackVersion === undefined
				? {}
				: { resourcePackVersion: args.resourcePackVersion }),
		});
		try {
			const root = await stat(args.packPath);
			if (!root.isDirectory()) {
				throw new McAssetError(
					"FILESYSTEM_ERROR",
					`Pack root is not a directory: ${args.packPath}.`,
				);
			}
			await readdir(args.packPath);
		} catch (error) {
			if (error instanceof McAssetError) {
				throw error;
			}
			throw new McAssetError(
				"FILESYSTEM_ERROR",
				`Cannot read pack root: ${args.packPath}.`,
			);
		}
		const targetSummary = formatVersionTarget(target);
		await assertPackLayerRoot(args.vanillaPath, "Vanilla");
		const dependencyPaths = args.dependencyPaths ?? [];
		for (const dependency of dependencyPaths) {
			await assertPackLayerRoot(dependency, "Dependency");
		}
		const report = await scanPack(args.packPath, {
			packFormat: target.packFormat,
			target: targetSummary,
			...(args.vanillaPath === undefined
				? {}
				: { vanillaPath: args.vanillaPath }),
			...(dependencyPaths.length === 0 ? {} : { dependencyPaths }),
		});
		return textResult({ ...report, version: versionReportShape(target) });
	} catch (error) {
		return errorResult(error);
	}
}

/**
 * GUI sprite scaling over a raster or `.mcpx` input: the same
 * stretch/tile/nine_slice mapping as the gui-scale command. A missing
 * mcmetaPath means stretch; an illegal nine_slice border is
 * INVALID_MCMETA, and a pre-stretch_inner target tiles the inner bands
 * with a STRETCH_INNER_IGNORED warning. PNG bytes embed unless an
 * explicit output path is given.
 */
export async function handleScaleGuiAsset(
	args: ScaleGuiAssetInput,
): Promise<McpTextResult> {
	try {
		const size = parseGuiSize(args.size);
		const target = resolveVersionTarget({
			...(args.minecraftVersion === undefined
				? {}
				: { minecraftVersion: args.minecraftVersion }),
			...(args.resourcePackVersion === undefined
				? {}
				: { resourcePackVersion: args.resourcePackVersion }),
		});
		const loaded = await loadEditableCanvas(args.inputPath);
		const warnings: WarningNote[] = [...loaded.warnings];
		const canvas = loaded.canvas;
		let scaling: GuiScaling = { kind: "stretch" };
		if (args.mcmetaPath !== undefined && args.mcmetaPath !== "") {
			scaling = extractGuiScaling(
				parseMcmetaText(
					await readInputText(args.mcmetaPath, "mcmeta"),
					args.mcmetaPath,
				),
			);
		}
		if (scaling.kind === "nine_slice") {
			const overflow = nineSliceGeometryError(
				scaling.width,
				scaling.height,
				scaling.border,
			);
			if (overflow !== undefined) {
				throw new McAssetError("INVALID_MCMETA", overflow, {
					mcmeta: args.mcmetaPath,
					width: scaling.width,
					height: scaling.height,
					border: scaling.border,
				});
			}
			if (
				scaling.stretchInner &&
				target.packFormat !== undefined &&
				!isFactActive(GUI_STRETCH_INNER_FACT, target.packFormat)
			) {
				scaling = { ...scaling, stretchInner: false };
				warnings.push({
					code: "STRETCH_INNER_IGNORED",
					message: `stretch_inner needs resource-pack format 42.0 or newer; target ${target.packFormat} predates it, so the inner bands tile.`,
				});
			}
		}
		const out = scaleGuiCanvas(canvas, scaling, size.width, size.height);
		const pngBytes = encodePng(out);
		if (args.outputPngPath !== undefined) {
			await writeMcpArtifact(
				args.outputPngPath,
				pngBytes,
				mcpWriteOptions(args),
			);
		}
		return inlinePngResult(
			{
				size: `${size.width}x${size.height}`,
				width: size.width,
				height: size.height,
				scaling: { type: scaling.kind },
				...(scaling.kind === "nine_slice"
					? { stretchInner: scaling.stretchInner }
					: {}),
				version: versionReportShape(target),
				target: formatVersionTarget(target),
				warnings,
				...(args.mcmetaPath !== undefined && args.mcmetaPath !== ""
					? { mcmeta: basename(args.mcmetaPath) }
					: {}),
				...(args.outputPngPath !== undefined
					? { output: args.outputPngPath }
					: {}),
			},
			pngBytes,
			{ outputPath: args.outputPngPath },
		);
	} catch (error) {
		return errorResult(error);
	}
}

/**
 * mcmeta_asset: generate one animation or gui.scaling document from a PNG.
 * Writes only to the explicit outputPath through the shared write guard
 * (whole-file replace with force, never a merge); without outputPath the
 * text is returned and nothing touches disk.
 */
export async function handleMcmetaAsset(
	args: McmetaAssetInput,
): Promise<McpTextResult> {
	try {
		const prepared = await prepareMcmeta({
			mode: args.mode,
			inputPath: args.inputPath,
			...(args.mode === "animation" && args.frameSize !== undefined
				? { frameSize: args.frameSize }
				: {}),
			frametime: args.frametime,
			frames: args.frames,
			preset: args.preset,
			holdTicks: args.holdTicks,
			interpolate: args.interpolate,
			type: args.type,
			border: args.border,
			stretchInner: args.stretchInner,
			minecraftVersion: args.minecraftVersion,
			resourcePackVersion: args.resourcePackVersion,
		});
		if (args.outputPath === undefined && (args.force || args.mkdir)) {
			throw new McAssetError(
				"INVALID_ARGUMENT",
				"force and mkdir need an outputPath.",
			);
		}
		if (args.outputPath !== undefined) {
			const plan = await planMcmetaOutput({
				output: args.outputPath,
				inputPath: args.inputPath,
				force: args.force === true,
				mkdir: args.mkdir === true,
			});
			await writeMcmetaOutput(plan, prepared.text, args.mkdir === true);
		}
		return textResult({
			mode: args.mode,
			width: prepared.sheetWidth,
			height: prepared.sheetHeight,
			versionChecked: prepared.versionChecked,
			version: prepared.version,
			target: prepared.target,
			warnings: prepared.warnings,
			...(args.outputPath !== undefined
				? { output: args.outputPath }
				: { mcmetaText: prepared.text }),
		});
	} catch (error) {
		return errorResult(error);
	}
}

export { handleEntityAsset } from "./handlers-entity.ts";
export { handleEquipmentAsset } from "./handlers-equipment.ts";
export {
	handleModelAsset,
	handleOptimizeAsset,
} from "./handlers-model-optimize.ts";

export async function handleCompareAssets(args: CompareAssetsInput) {
	try {
		const prepared =
			args.mode === "reference"
				? await prepareReferenceCompare(args)
				: await prepareCompare(args);
		await writeCompare(args, prepared);
		const result = textResult({ ...prepared.report });
		if (prepared.png !== undefined && args.outputPath === undefined) {
			return { content: [...result.content, pngImageBlock(prepared.png)] };
		}
		return result;
	} catch (error) {
		return errorResult(error);
	}
}

/**
 * Style presets, the palette library, and custom style files: `list` names
 * the builtin presets plus the requested `.style.json` sources, `show`
 * resolves one style through its `extends` chain, `export-palette` writes
 * (or returns) the `.mcpx` palette of one family or of all of them, and
 * `create` writes a new `.style.json` document. Only `export-palette` and
 * `create` write, and only to their explicit output path; the style sources
 * they read are never rewritten.
 */
function parseStyleFrameSizeField(raw: string): {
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

async function resolveStyleLintFrameSizeForMcp(
	args: StyleAssetInput,
	canvas: { width: number; height: number },
): Promise<{ width: number; height: number } | undefined> {
	if (args.frameSize !== undefined && args.frameSize !== "") {
		return parseStyleFrameSizeField(args.frameSize);
	}
	if (args.mcmeta !== undefined && args.mcmeta !== "") {
		const text = await readInputText(args.mcmeta, "mcmeta");
		const animation = extractAnimationSection(
			parseMcmetaText(text, args.mcmeta),
		);
		if (!animation.present) {
			throw new McAssetError(
				"INVALID_ARGUMENT",
				"mcmeta has no animation section.",
				{
					path: args.mcmeta,
				},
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

function firstFrameCanvasForMcp(
	canvas: import("../core/types.ts").PixelCanvas,
): import("../core/types.ts").PixelCanvas {
	const side = Math.min(canvas.width, canvas.height);
	if (side === canvas.height) return canvas;
	return {
		...canvas,
		height: side,
		layers: canvas.layers.map((layer) => {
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
		}),
	};
}
export async function handleStyleAsset(
	args: StyleAssetInput,
): Promise<McpTextResult> {
	try {
		if (args.mode === "list") {
			const presets = listStylePresets();
			const custom: StyleSummary[] = [];
			for (const path of args.paths ?? []) {
				const style = await resolveStyle(path);
				custom.push({
					id: style.id,
					name: style.name,
					description: style.description,
					path,
				});
			}
			return textResult({ mode: "list", presets, custom });
		}
		if (args.mode === "show") {
			if (args.style === undefined || args.style === "") {
				throw new McAssetError(
					"INVALID_ARGUMENT",
					"style_asset show needs a style.",
				);
			}
			const style = await resolveStyle(args.style);
			return textResult({ mode: "show", style });
		}
		if (args.mode === "export-palette") {
			const style = args.style ?? "";
			const family = args.family ?? "";
			if (args.outputMcpxPath === undefined || args.outputMcpxPath === "") {
				const resolved = await resolveStyle(style);
				return textResult({
					mode: "export-palette",
					style: resolved.id,
					family,
					mcpxText: buildPaletteMcpx(resolved, family),
				});
			}
			const written = await writeStylePalette({
				style,
				family,
				outputPath: args.outputMcpxPath,
				force: args.force === true,
				mkdir: args.mkdir === true,
			});
			return textResult({ mode: "export-palette", ...written });
		}
		if (args.mode === "create") {
			if (args.outputPath === undefined || args.outputPath === "") {
				throw new McAssetError(
					"INVALID_ARGUMENT",
					"style_asset create needs an outputPath.",
				);
			}
			const written = await writeStyleFile({
				id: args.id ?? "",
				name: args.name,
				extends: args.extends,
				overrides: args.overrides,
				outputPath: args.outputPath,
				force: args.force === true,
				mkdir: args.mkdir === true,
			});
			return textResult({ mode: "create", ...written });
		}
		if (args.mode === "lint") {
			if (args.inputPath === undefined || args.inputPath === "") {
				throw new McAssetError(
					"INVALID_ARGUMENT",
					"style_asset lint needs an inputPath.",
				);
			}
			const loaded = await loadRasterCanvas(args.inputPath);
			const style = await resolveStyle(args.style ?? "vanilla");
			const frameSize = await resolveStyleLintFrameSizeForMcp(
				args,
				loaded.canvas,
			);
			const report = lintStyle({
				canvas: loaded.canvas,
				path: args.inputPath,
				style,
				category: args.category ?? null,
				frameSize,
				firstFrame: args.firstFrame === true,
			});
			return textResult({ ...report });
		}
		if (args.mode === "audit") {
			const auditMode = args.auditMode ?? "family";
			const inputPaths = args.inputPaths ?? [];
			if (inputPaths.length < 2)
				throw new McAssetError(
					"INVALID_ARGUMENT",
					"style_asset audit requires at least two inputPaths.",
				);
			const firstFrameA = args.firstFrame === true;
			const canvases = [];
			for (const p of inputPaths) {
				const loaded = await loadRasterCanvas(p);
				canvases.push(
					firstFrameA ? firstFrameCanvasForMcp(loaded.canvas) : loaded.canvas,
				);
			}
			if (auditMode === "distinct") {
				const dReport = auditDistinctSilhouettes({
					inputs: canvases,
					names: inputPaths,
					maxOverlapPermille: args.maxOverlap,
				});
				const { mode: _dm2, ...dRest2 } = dReport;
				return textResult({ mode: "audit", auditMode: "distinct", ...dRest2 });
			}
			if (args.maxOverlap !== undefined)
				throw new McAssetError(
					"INVALID_ARGUMENT",
					"style_asset maxOverlap applies only to auditMode distinct.",
				);
			const report = auditTextureFamily({
				inputs: canvases,
				names: inputPaths,
				baselinePath: args.baselinePath,
			});
			return textResult({ mode: "audit", ...report });
		}
		throw new McAssetError(
			"INVALID_ARGUMENT",
			"style_asset mode must be list, show, export-palette, create, lint, or audit.",
			{ mode: args.mode },
		);
	} catch (error) {
		return errorResult(error);
	}
}

/**
 * Resource pack projects. `init` creates one project skeleton: the project
 * document, the pack root metadata for the pinned release version, the
 * 64x64 placeholder icon, and the resource pack directory chain. The whole
 * batch is planned and preflighted before the first byte, and an occupied
 * target refuses the batch with every conflicting path instead of writing
 * through an existing file or a symbolic link.
 */
export async function handlePackAsset(
	args: PackAssetInput,
): Promise<McpTextResult> {
	try {
		if (args.mode === "build") {
			if (args.projectPath === undefined || args.projectPath === "") {
				throw new McAssetError(
					"INVALID_ARGUMENT",
					"pack_asset build needs a projectPath.",
				);
			}
			const plan = await planPackBuild(args.projectPath, {
				recipe: args.recipe,
				dryRun: args.dryRun,
			});
			const executed = await executePackBuild(plan);
			return textResult({
				mode: "build",
				recipeId: plan.recipeId,
				outputs: plan.outputs,
				completed: executed.completed,
				dryRun: plan.dryRun,
			});
		}
		if (args.mode === "init") {
			if (args.projectDir === undefined || args.projectDir === "") {
				throw new McAssetError(
					"INVALID_ARGUMENT",
					"pack_asset init needs a projectDir.",
				);
			}
			if (args.namespace === undefined || args.namespace === "") {
				throw new McAssetError(
					"INVALID_ARGUMENT",
					"pack_asset init needs a namespace.",
				);
			}
			if (args.minecraftVersion === undefined || args.minecraftVersion === "") {
				throw new McAssetError(
					"INVALID_ARGUMENT",
					"pack_asset init needs a minecraftVersion.",
				);
			}
			const written = await initializePackProject({
				projectDir: args.projectDir,
				namespace: args.namespace,
				minecraftVersion: args.minecraftVersion,
				name: args.name,
				description: args.description,
				style: args.style,
				resourcePackVersion: args.resourcePackVersion,
				allowMinecraftNamespace: args.allowMinecraftNamespace,
			});
			return textResult({ mode: "init", ...written });
		}
		if (args.mode === "catalog") {
			if (args.vanillaPath === undefined || args.vanillaPath === "") {
				throw new McAssetError(
					"INVALID_ARGUMENT",
					"pack_asset catalog needs a vanillaPath.",
				);
			}
			const report = await catalogVanillaTextures({
				vanillaPath: args.vanillaPath,
				category: args.category,
				page: args.page,
				pageSize: args.pageSize,
				includeFamilies: args.includeFamilies,
			});
			return textResult({ mode: "catalog", ...report });
		}
		if (args.mode === "extract") {
			if (args.jarPath === undefined || args.jarPath === "") {
				throw new McAssetError(
					"INVALID_ARGUMENT",
					"pack_asset extract needs a jarPath.",
				);
			}
			if (args.outputDir === undefined || args.outputDir === "") {
				throw new McAssetError(
					"INVALID_ARGUMENT",
					"pack_asset extract needs an outputDir.",
				);
			}
			const extracted = await extractVanillaJar({
				jarPath: args.jarPath,
				outputDir: args.outputDir,
				force: args.force,
				mkdir: args.mkdir,
			});
			return textResult({ mode: "extract", ...extracted });
		}
		if (args.mode === "check") {
			if (args.projectPath === undefined || args.projectPath === "") {
				throw new McAssetError(
					"INVALID_ARGUMENT",
					"pack_asset check needs a projectPath.",
				);
			}
			const summary = await checkResourcePack({
				projectPath: args.projectPath,
				vanillaPath: args.vanillaPath,
			});
			return textResult({ mode: "check", ...summary });
		}
		if (args.mode === "package") {
			if (args.projectPath === undefined || args.projectPath === "") {
				throw new McAssetError(
					"INVALID_ARGUMENT",
					"pack_asset package needs a projectPath.",
				);
			}
			if (args.outputPath === undefined || args.outputPath === "") {
				throw new McAssetError(
					"INVALID_ARGUMENT",
					"pack_asset package needs an outputPath.",
				);
			}
			const report = await packageResourcePack({
				projectPath: args.projectPath,
				outputPath: args.outputPath,
				force: args.force,
				mkdir: args.mkdir,
			});
			return textResult({ mode: "package", ...report });
		}
		throw new McAssetError(
			"INVALID_ARGUMENT",
			"pack_asset mode must be init, build, catalog, extract, check, or package.",
			{ mode: args.mode },
		);
	} catch (error) {
		return errorResult(error);
	}
}

/**
 * Compile-time constants for a resource pack: read the pack's asset
 * definitions and write one java, kotlin, or rust source file. The CLI and
 * the tool share one request core, so both runtimes write identical bytes;
 * the pack is only read, and the generated source file is the only write.
 */
export async function handleCodegenAsset(
	args: CodegenAssetInput,
): Promise<McpTextResult> {
	try {
		const report = await generateCodegenOutput({
			packDir: args.packDir,
			outDir: args.outputDir,
			target: args.target,
			packageName: args.packageName,
			moduleName: args.moduleName,
			className: args.className,
			force: args.force === true,
			mkdir: args.mkdir === true,
		});
		return textResult({ ...report });
	} catch (error) {
		return errorResult(error);
	}
}

/**
 * Particle definitions. One frames directory (or one frame file) in, one
 * definition plus one sprite per frame out. The shared command path owns the
 * frame intake, the deterministic byte order, the whole-batch preflight, and
 * the report shape, so the tool and the CLI write identical files.
 */
export async function handleParticleAsset(
	args: ParticleAssetInput,
): Promise<McpTextResult> {
	try {
		const report = await generateParticleAsset({
			inputPath: args.inputPath,
			outputDir: args.outputDir,
			namespace: args.namespace,
			id: args.id,
			texturePrefix: args.texturePrefix,
			force: args.force === true,
			mkdir: args.mkdir === true,
		});
		return textResult({ ...report });
	} catch (error) {
		return errorResult(error);
	}
}

/**
 * font_asset: build one icon font from a spec document. The atlases, the
 * font definition, and the icon table come from the same `runFontRequest`
 * pipeline the CLI uses, so the embedded bytes and the written files are
 * identical. Without an explicit path an artifact is embedded instead of
 * written; a directory sink covers a spec with several height/ascent
 * groups. A rejected spec, a code-point collision, or an over-tall icon
 * refuses before any output is planned.
 */
export async function handleFontAsset(
	args: FontAssetInput,
): Promise<McpTextResult> {
	try {
		const outcome = await runFontRequest({
			...(args.specPath === undefined ? {} : { specPath: args.specPath }),
			...(args.spec === undefined ? {} : { spec: args.spec }),
			...(args.outputPath === undefined ? {} : { outputPath: args.outputPath }),
			...(args.atlasPath === undefined ? {} : { atlasPath: args.atlasPath }),
			...(args.atlasDirPath === undefined
				? {}
				: { atlasDirPath: args.atlasDirPath }),
			...(args.tablePath === undefined ? {} : { tablePath: args.tablePath }),
			...(args.force === undefined ? {} : { force: args.force }),
			...(args.mkdir === undefined ? {} : { mkdir: args.mkdir }),
			requireArtifactPaths: false,
		});
		const images: InlinePngArtifact[] = [];
		const atlases = outcome.result.atlases.map((atlas) => {
			const { pngBase64, ...metadata } = atlas;
			if (pngBase64 !== undefined) {
				images.push({
					bytes: Buffer.from(pngBase64, "base64"),
					metadata,
				});
			}
			return metadata;
		});
		return inlinePngArtifacts({ ...outcome.result, atlases }, images, {
			outputPath: args.atlasPath ?? args.atlasDirPath,
		});
	} catch (error) {
		return errorResult(error);
	}
}
