import { parseGridFile } from "../cli/grid.ts";
import { parseOperationsJson } from "../cli/operations-json.ts";
import { applyOperations, type BatchReport } from "../core/batch.ts";
import {
	addLayer,
	createAuthoringPalette,
	createCanvas,
	replaceLayerPixels,
} from "../core/canvas.ts";
import { McAssetError } from "../core/errors.ts";
import { parseGuiSize, scaleGuiCanvas } from "../core/gui-scaling.ts";
import {
	extractGuiScaling,
	type GuiScaling,
	nineSliceGeometryError,
	parseMcmetaText,
} from "../core/mcmeta.ts";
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
import type { PixelCanvas } from "../core/types.ts";
import { decodePng, encodePng, flattenCanvas } from "../io/png.ts";
import {
	assignSymbols,
	collectCanvasColors,
	serializeMcpx,
} from "../mcpx/index.ts";
import { GUI_STRETCH_INNER_FACT, isFactActive } from "../profiles/versions.ts";

/**
 * String-in / bytes-out entry points for the deterministic pipelines already
 * behind the CLI. Every function here is a pure composition of the same core
 * modules the CLI calls; it reads no files, resolves no paths, and never
 * changes CLI or MCP bytes. Callers that need files pass the bytes they read
 * (or the `loadEditableCanvas` helper from the Node entry) explicitly.
 */

export interface RenderGridResult {
	readonly canvas: PixelCanvas;
	readonly png: Uint8Array;
	readonly batch?: BatchReport | undefined;
}

/** Parse a `.grid` document, optionally apply batch operations, and encode PNG. */
export function renderGrid(
	gridText: string,
	operationsText?: string | undefined,
): RenderGridResult {
	const canvas = parseGridFile(gridText);
	let batch: BatchReport | undefined;
	if (operationsText !== undefined && operationsText !== "") {
		const defaultLayerId =
			canvas.layers.length === 1
				? (canvas.layers[0] as { id: string }).id
				: undefined;
		batch = applyOperations(
			canvas,
			parseOperationsJson(operationsText, defaultLayerId),
		);
	}
	return {
		canvas,
		png: encodePng(canvas),
		...(batch === undefined ? {} : { batch }),
	};
}

/** Decode PNG bytes into a canvas: the byte-level counterpart of `encodePng`. */
export function decodePngCanvas(input: Uint8Array): PixelCanvas {
	return decodePng(input).canvas;
}

/** Canonical `.mcpx` text for a canvas, assigning any missing symbols. */
export function serializeCanvasMcpx(canvas: PixelCanvas): string {
	const existing = (canvas.palette?.entries ?? []).map((entry) => ({
		...entry,
	}));
	const assigned = assignSymbols(existing, collectCanvasColors(canvas));
	const prepared: PixelCanvas = {
		...canvas,
		palette: createAuthoringPalette(assigned),
	};
	return serializeMcpx(prepared, { onWarning: () => undefined });
}

export interface TileReportJson {
	readonly raw: number;
	readonly pairs: number;
	readonly score: string;
}

export interface TileReportShape {
	readonly horizontal: TileReportJson;
	readonly vertical: TileReportJson;
	readonly corner: TileReportJson;
}

export interface TileRepeatJson {
	readonly score: string;
	readonly periodX: number | null;
	readonly periodY: number | null;
}

function seamJson(report: TileSeamReport): TileReportShape {
	const shape = (entry: {
		raw: number;
		pairs: number;
		score: number;
	}): TileReportJson => ({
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

function repeatJson(report: TileRepetitionReport): TileRepeatJson {
	return {
		score: formatTileScore(report.score),
		periodX: report.periodX,
		periodY: report.periodY,
	};
}

export interface TileRenderOptions {
	readonly preview?: string | undefined;
	readonly edgeMatch?: string | undefined;
	readonly brightnessMatch?: string | undefined;
}

export interface TileRenderResult {
	readonly png: Uint8Array;
	readonly width: number;
	readonly height: number;
	readonly seam: TileReportShape;
	readonly repeat: TileRepeatJson;
	readonly corrections: readonly string[];
	readonly corrected?:
		| { readonly seam: TileReportShape; readonly repeat: TileRepeatJson }
		| undefined;
}

function tileAxis(raw: string | undefined, flag: string): TileAxis | undefined {
	return raw === undefined || raw === "" ? undefined : parseTileAxis(raw, flag);
}

/** Tile report plus the exact PNG the `tile` command writes. */
export function renderTile(
	canvas: PixelCanvas,
	options: TileRenderOptions = {},
): TileRenderResult {
	const { width, height } = canvas;
	const input = flattenCanvas(canvas);
	const seam = seamMetrics(input, width, height);
	const repeat = repetitionScore(input, width, height);
	const edge = tileAxis(options.edgeMatch, "--edge-match");
	const brightness = tileAxis(options.brightnessMatch, "--brightness-match");
	const { pixels, corrections } = applyTileCorrections(
		input,
		width,
		height,
		edge,
		brightness,
	);
	let artifactPixels = pixels;
	let artifactWidth = width;
	let artifactHeight = height;
	if (options.preview !== undefined && options.preview !== "") {
		const preview = buildTilePreview(
			pixels,
			width,
			height,
			parsePreviewSize(options.preview),
		);
		artifactPixels = preview.pixels;
		artifactWidth = preview.width;
		artifactHeight = preview.height;
	}
	const out = createCanvas(artifactWidth, artifactHeight);
	const layer = addLayer(out, { id: "base" });
	replaceLayerPixels(out, layer.id, artifactPixels);
	return {
		png: encodePng(out),
		width,
		height,
		seam: seamJson(seam),
		repeat: repeatJson(repeat),
		corrections,
		...(corrections.length > 0
			? {
					corrected: {
						seam: seamJson(seamMetrics(pixels, width, height)),
						repeat: repeatJson(repetitionScore(pixels, width, height)),
					},
				}
			: {}),
	};
}

export interface GuiScaleResult {
	readonly png: Uint8Array;
	readonly width: number;
	readonly height: number;
	readonly scaling: GuiScaling;
	readonly warnings: readonly {
		readonly code: string;
		readonly message: string;
	}[];
}

export interface GuiScaleOptions {
	readonly packFormat?: string | undefined;
}

/** Scale a GUI sprite exactly as `gui-scale` does, from explicit bytes. */
export function scaleGuiSprite(
	canvas: PixelCanvas,
	mcmetaText: string | undefined,
	sizeText: string,
	options: GuiScaleOptions = {},
): GuiScaleResult {
	const size = parseGuiSize(sizeText);
	let scaling: GuiScaling = { kind: "stretch" };
	const warnings: Array<{ code: string; message: string }> = [];
	if (mcmetaText !== undefined && mcmetaText !== "") {
		scaling = extractGuiScaling(parseMcmetaText(mcmetaText, "mcmeta"));
	}
	if (scaling.kind === "nine_slice") {
		const overflow = nineSliceGeometryError(
			scaling.width,
			scaling.height,
			scaling.border,
		);
		if (overflow !== undefined) {
			throw new McAssetError("INVALID_MCMETA", overflow, {
				mcmeta: "mcmeta",
				width: scaling.width,
				height: scaling.height,
				border: scaling.border,
			});
		}
		if (
			scaling.stretchInner &&
			options.packFormat !== undefined &&
			!isFactActive(GUI_STRETCH_INNER_FACT, options.packFormat)
		) {
			scaling = { ...scaling, stretchInner: false };
			warnings.push({
				code: "STRETCH_INNER_IGNORED",
				message: `stretch_inner needs resource-pack format 42.0 or newer; target ${options.packFormat} predates it, so the inner bands tile.`,
			});
		}
	}
	const out = scaleGuiCanvas(canvas, scaling, size.width, size.height);
	return {
		png: encodePng(out),
		width: size.width,
		height: size.height,
		scaling,
		warnings,
	};
}
