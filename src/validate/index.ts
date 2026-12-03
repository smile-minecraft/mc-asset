export type {
	AtlasCoverage,
	AtlasCoverageDiagnosis,
	AtlasLayerInput,
	AtlasLayersParseResult,
	AtlasParseOptions,
	AtlasPolicy,
	AtlasSkip,
	AtlasSkipKind,
	AtlasSpriteEntry,
	AtlasSpriteRules,
	PalettedSpriteAnswer,
	PalettedSpriteQuery,
} from "./atlas.ts";
export {
	atlasCandidatesForUsage,
	atlasCoverageDetail,
	atlasNameOf,
	atlasSpriteCoverageFor,
	palettedSpriteStatusFor,
	parseAtlasLayers,
	requiredAtlasForModel,
	spriteIdForTextureValue,
} from "./atlas.ts";
export type {
	ValidateFinding,
	ValidateFindingLevel,
	ValidateOptions,
	ValidateReport,
	ValidateReportOptions,
	ValidateVerdict,
} from "./checks.ts";
export {
	PALETTE_SIZE_WARN_THRESHOLD,
	validateCanvas,
	validateReport,
} from "./checks.ts";
export type {
	PackCoverage,
	PackCoverageSkip,
	PackFinding,
	PackReport,
	PackScanOptions,
} from "./pack.ts";
export { scanPack } from "./pack.ts";
export type {
	BlockstateBroken,
	BlockstateRef,
	ItemNodeBroken,
	ItemRef,
	ItemSkip,
	ModelDocView,
	ModelUsage,
	ReferenceEdge,
	ReferenceKind,
	ReferenceStatus,
	TextureVariableExternalDiagnosis,
	UnresolvedVariableContext,
	UnresolvedVariableVerdict,
	VariableResolution,
} from "./reference-graph.ts";
export {
	collectBlockstateModelRefs,
	collectItemModelRefs,
	computeModelReachability,
	decideUnresolvedVariable,
	diagnoseTextureVariableExternal,
	findParentCycles,
	modelRelForValue,
	parentRelForValue,
	resolveTextureVariable,
} from "./reference-graph.ts";
export type {
	ResolutionKind,
	ResolutionResult,
	ResolutionSource,
	ResolutionStatus,
	ResourceContext,
} from "./resource-context.ts";
export {
	createResourceContext,
	findCaseVariant,
	resolveModelReference,
	resolveTextureReference,
} from "./resource-context.ts";
