/**
 * The resource-pack asset symbol extraction layer: a deterministic reading of
 * a built or on-disk pack into one normalized symbol list, ready for a later
 * code generation target to consume.
 *
 * Nothing here writes a Java, Kotlin, or Rust template: this module only
 * names what the pack declares. `extractAssetSymbols` is the pure pass over
 * already-read files, `readPackAssetFiles` walks a pack root, and
 * `extractPackAssetSymbols` runs both.
 */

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
