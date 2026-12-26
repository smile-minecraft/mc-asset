/**
 * The resource-pack asset symbol extraction and code generation layer.
 *
 * The extraction half is a deterministic reading of a built or on-disk pack
 * into one normalized symbol list: `extractAssetSymbols` is the pure pass
 * over already-read files, `readPackAssetFiles` walks a pack root, and
 * `extractPackAssetSymbols` runs both.
 *
 * The generation half turns that list into compile-time constants for Java,
 * Kotlin, or Rust: `generateCodegenFiles` renders the files without touching
 * a disk, and `writeCodegenOutput` writes them under one output directory.
 */

export { generateCodegenFiles, writeCodegenOutput } from "./emit.ts";
export {
	createIdentifierAllocator,
	escapeIdentifier,
	type IdentifierAllocator,
	identifierBody,
	scrubIdentifier,
} from "./emit-identifier.ts";
export {
	type JavaSourceOptions,
	renderJavaSource,
} from "./emit-java.ts";
export {
	type KotlinSourceOptions,
	renderKotlinSource,
} from "./emit-kotlin.ts";
export {
	buildEmitSections,
	type EmitBuild,
	type EmitConstant,
	type EmitCounts,
	type EmitSection,
	type EmitSectionId,
	type EmitValue,
} from "./emit-model.ts";
export {
	type RustSourceOptions,
	renderRustSource,
} from "./emit-rust.ts";
export {
	codePointHexLiteral,
	codePointLabel,
	commentText,
	decimalText,
	fitsInt32,
	floatLiteral,
	intLiteral,
	javaStringLiteral,
	kotlinStringLiteral,
	lineCount,
	rustStringLiteral,
	SourceBuilder,
	utf8ByteLength,
} from "./emit-text.ts";
export {
	CODEGEN_TARGETS,
	type CodegenCounts,
	type CodegenFile,
	type CodegenOptions,
	type CodegenPlan,
	type CodegenSummary,
	type CodegenTarget,
	type CodegenWriteEntry,
	type CodegenWriteOptions,
	type CodegenWriteReport,
} from "./emit-types.ts";
export {
	type AssetDirectory,
	type AssetPathClassification,
	classifyAssetPath,
	compareSymbols,
	extractAssetSymbols,
	sortDiagnostics,
} from "./extract.ts";
export {
	assembleIdentifier,
	type IdentifierClaim,
	identifierSegment,
	numberToken,
	resolveIdentifiers,
} from "./identifier.ts";
export { compareCodeUnits, compareFields } from "./order.ts";
export {
	extractPackAssetSymbols,
	type PackDirectoryRead,
	readPackAssetFiles,
} from "./read.ts";
export {
	JAVA_KEYWORDS,
	KOTLIN_KEYWORDS,
	RUST_KEYWORDS,
	targetKeywords,
} from "./target-keywords.ts";
export {
	type BaseSymbol,
	type BitmapFontCodePoint,
	type BitmapFontProvider,
	type BitmapFontSymbol,
	type CustomModelDataSourceFormat,
	type CustomModelDataSymbol,
	PACK_SYMBOL_KIND_ORDER,
	type PackAssetFile,
	type PackAssetSymbolIndex,
	type PackSymbol,
	type PackSymbolCounts,
	type PackSymbolKind,
	type SoundEventSoundEntry,
	type SoundEventSymbol,
	type SymbolCollision,
	type SymbolCollisionCandidate,
	type SymbolDiagnostic,
	type SymbolDiagnosticCode,
	type SymbolDiagnosticSeverity,
} from "./types.ts";
