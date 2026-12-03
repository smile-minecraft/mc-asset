/**
 * Browser-safe programmatic surface for mc-asset.
 *
 * Everything re-exported here is either a pure computation or a string/byte
 * seam: no filesystem or path imports, no Bun-only globals, and no
 * file-derived resource scanning. The same modules back the CLI and MCP, so a
 * browser caller gets byte-identical PNG, `.mcpx`, and report output from
 * the same inputs. Filesystem helpers live only in the Node entry
 * (`src/sdk/index.ts`).
 */

export { parseGridFile } from "../cli/grid.ts";
export { parseOperationsJson } from "../cli/operations-json.ts";
export type { SupportedProfile } from "../cli/profiles.ts";
export {
	parseProfile,
	SUPPORTED_PROFILES,
} from "../cli/profiles.ts";
export type { LayerQuantizeScope } from "../cli/quantize-canvas.ts";
export {
	quantizeCanvasScope,
	resolveLayerQuantizeScope,
} from "../cli/quantize-canvas.ts";
export * from "../core/batch.ts";
export * from "../core/contact-sheet.ts";
export * from "../core/gui-scaling.ts";
export * from "../core/index.ts";
export * from "../core/mcmeta-generate.ts";
export * from "../core/outline.ts";
export * from "../core/pixel-font.ts";
export * from "../core/quantize-palette.ts";
export * from "../core/sweep.ts";
export type {
	DecodePngResult,
	PngWarning,
	PngWarningCode,
} from "../io/png.ts";
export {
	decodePng,
	encodePng,
	flattenCanvas,
} from "../io/png.ts";
export type {
	AssignMode,
	AssignOptions,
	McpxDocument,
	McpxErrorCode,
	McpxErrorDetails,
	McpxWarning,
	SerializeOptions,
	SymbolMapping,
	ValidDocument,
	ValidLayer,
	ValidPaletteEntry,
	ValidRegion,
} from "../mcpx/index.ts";
export {
	assignSymbols,
	buildSymbolMap,
	COMPACT_LIMIT,
	COMPACT_SYMBOLS,
	collectCanvasColors,
	colorKey32,
	colorKeyOf,
	isLargeCanvasForMcpx,
	MCPX_WARN_EDGE,
	mcpxError,
	parseMcpx,
	serializeMcpx,
	TOKENIZED_LIMIT,
} from "../mcpx/index.ts";
export * from "../model/geometry/index.ts";
export type {
	DisplayTransform,
	DisplayTransformSource,
	LightingMode,
	PreviewDisplaySlot,
	RgbTint,
} from "../model/preview/display.ts";
export {
	applyDisplayTransform,
	builtinDisplaySource,
	builtinGuiLight,
	DISPLAY_CAMERA,
	DISPLAY_PIVOT,
	displayMirrorsFaces,
	displayTransformFor,
	dominantDirection,
	FACE_SHADE,
	formatTintColor,
	PREVIEW_DISPLAY_SLOTS,
	parseTintColor,
	projectDisplay,
	SHADE_SCALE,
	shadeAndTintTexture,
	shadeForDirection,
	shadeForNormal,
} from "../model/preview/display.ts";
export type { ItemLayerTexture } from "../model/preview/item-layers.ts";
export {
	GENERATED_ITEM_TEMPLATES,
	ITEM_LAYER_NAMES,
	ITEM_LAYER_PLANE,
	ITEM_LAYER_Z_STEP,
	isGeneratedItemTemplate,
	isItemLayerName,
	itemLayerElements,
} from "../model/preview/item-layers.ts";
export type {
	DecodedTexture,
	FaceRectangle,
} from "../model/preview/pixels.ts";
export {
	autoUv,
	checkerColor,
	checkerTexture,
	faceRectangle,
	hasTranslucentAlpha,
	rotateFaceCoords,
	sampleFacePixel,
} from "../model/preview/pixels.ts";
export type {
	ModelPreviewOptions,
	ModelPreviewPanel,
	ModelPreviewPanelName,
	ModelPreviewRange,
	ModelPreviewReport,
	ModelPreviewResult,
	ModelPreviewSize,
	ModelPreviewView,
	ModelPreviewWarning,
	ModelPreviewWarningCode,
} from "../model/preview/render.ts";
export { renderModelPreview } from "../model/preview/render.ts";
export { VERSION } from "../version.ts";
export type {
	MemoryModelContextOptions,
	MemoryModelResources,
} from "./model-context.ts";
export {
	createEmptyModelContext,
	createMemoryModelContext,
} from "./model-context.ts";
export * from "./pipeline.ts";
