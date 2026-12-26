/**
 * Vocabulary of the resource-pack asset symbol extraction layer.
 *
 * The layer reads a built or on-disk resource pack (`assets/<namespace>/...`)
 * and turns CustomModelData branches, modern item model definitions, bitmap
 * font glyphs, and sound events into one list of normalized symbols that a
 * later code generation target can consume. Nothing here is language
 * specific: no Java, Kotlin, or Rust template output lives in this module.
 *
 * Every field is readonly, every listing is sorted by UTF-16 code units, and
 * nothing depends on the clock, the locale, or `readdir` order.
 */

/** Kinds of asset symbol the extractor understands. */
export type PackSymbolKind =
	| "custom-model-data"
	| "item-model"
	| "bitmap-font"
	| "sound-event";

/**
 * Order the kinds are listed in. Symbol listings group by kind in this
 * order; `item-model` sits right after `custom-model-data` because the
 * modern `items/*.json` files carry both.
 */
export const PACK_SYMBOL_KIND_ORDER: ReadonlyArray<PackSymbolKind> = [
	"custom-model-data",
	"item-model",
	"bitmap-font",
	"sound-event",
];

/** Severity of a structured diagnostic. */
export type SymbolDiagnosticSeverity = "error" | "warning";

/** Every diagnostic code the extraction layer can emit. */
export type SymbolDiagnosticCode =
	| "CODEGEN_FONT_DUPLICATE_CODE_POINT"
	| "CODEGEN_FONT_RAGGED_ROWS"
	| "CODEGEN_IDENTIFIER_COLLISION"
	| "CODEGEN_INVALID_CODE_POINT"
	| "CODEGEN_INVALID_JSON"
	| "CODEGEN_INVALID_NAMESPACE"
	| "CODEGEN_INVALID_RESOURCE_LOCATION"
	| "CODEGEN_INVALID_VALUE"
	| "CODEGEN_MISSING_FIELD"
	| "CODEGEN_READ_FAILED"
	| "CODEGEN_SYMLINK_SKIPPED"
	| "CODEGEN_UNEXPECTED_TYPE";

/**
 * One finding about one asset file. A malformed definition is never dropped
 * silently: the file still contributes whatever could be read, and the
 * finding says what went wrong and where.
 */
export interface SymbolDiagnostic {
	readonly code: SymbolDiagnosticCode;
	readonly severity: SymbolDiagnosticSeverity;
	/** POSIX path relative to the pack root; empty for a pack-wide finding. */
	readonly filePath: string;
	/** JSON pointer of the offending value; `$` is the document root. */
	readonly pointer?: string | undefined;
	/** Kind the file is scanned as, when the finding belongs to one. */
	readonly symbolKind?: PackSymbolKind | undefined;
	readonly message: string;
}

/** One asset file handed to the pure extractor. */
export interface PackAssetFile {
	/** POSIX path relative to the pack root, e.g. `assets/ns/items/foo.json`. */
	readonly path: string;
	readonly text: string;
}

/**
 * Fields every symbol carries. `baseIdentifier` is the normalized candidate
 * (SCREAMING_SNAKE_CASE) and `identifier` is the unique name after collision
 * resolution; they only differ when another symbol normalized to the same
 * candidate.
 */
export interface BaseSymbol {
	readonly kind: PackSymbolKind;
	readonly namespace: string;
	/** POSIX path relative to the pack root that declared the symbol. */
	readonly sourcePath: string;
	/** Resource location of the asset that declared the symbol. */
	readonly resourceId: string;
	readonly baseIdentifier: string;
	readonly identifier: string;
}

/** Which pack format the CustomModelData branch was read from. */
export type CustomModelDataSourceFormat =
	| "model-overrides"
	| "item-range-dispatch"
	| "item-select";

/**
 * A CustomModelData branch: one `overrides[]` entry of a pre-1.21.4 client
 * model, or one `entries[]`/`cases[]` branch of a 1.21.4+ item definition
 * whose dispatch property is `custom_model_data`.
 */
export interface CustomModelDataSymbol extends BaseSymbol {
	readonly kind: "custom-model-data";
	readonly sourceFormat: CustomModelDataSourceFormat;
	/** Numeric `custom_model_data` value; `null` for a named select case. */
	readonly value: number | null;
	/** Case label of a `select` branch; `null` for a numeric branch. */
	readonly label: string | null;
	/** Model the branch resolves to, `null` when the branch names none. */
	readonly targetModel: string | null;
}

/**
 * One modern item model definition, `assets/<namespace>/items/<path>.json`.
 * The resource id (`<namespace>:<path>`) is the item model id the game
 * resolves.
 */
export interface ItemModelSymbol extends BaseSymbol {
	readonly kind: "item-model";
	/** Root dispatch type, e.g. `minecraft:model`; `null` when absent. */
	readonly modelType: string | null;
	/** Model resource locations referenced anywhere in the file, in byte order. */
	readonly modelReferences: readonly string[];
	/** CustomModelData branches found in this file. */
	readonly customModelDataCount: number;
}

/** One glyph cell of a bitmap font provider. */
export interface BitmapFontCodePoint {
	readonly codePoint: number;
	/** Code point in upper hex, at least four digits, e.g. `E000`. */
	readonly hex: string;
	readonly character: string;
	/** Flattened cell index in the sheet: `row * columns + column`. */
	readonly index: number;
	readonly row: number;
	readonly column: number;
	readonly baseIdentifier: string;
	readonly identifier: string;
}

/** One `providers[]` entry of type `bitmap`. */
export interface BitmapFontProvider {
	/** Texture the glyph sheet comes from, as a resource location. */
	readonly file: string;
	readonly ascent: number | null;
	readonly height: number | null;
	readonly rows: number;
	/** Widest `chars` row, in code points. */
	readonly columns: number;
	/** Glyph cells in declaration order; `\u0000` cells are skipped. */
	readonly codePoints: readonly BitmapFontCodePoint[];
}

/** One bitmap font definition, `assets/<namespace>/font/<path>.json`. */
export interface BitmapFontSymbol extends BaseSymbol {
	readonly kind: "bitmap-font";
	/** Bitmap providers in file order; other provider types are skipped. */
	readonly providers: readonly BitmapFontProvider[];
	/** Total glyph cells across every bitmap provider. */
	readonly codePointCount: number;
}

/** One `sounds[]` entry of a sound event. */
export interface SoundEventSoundEntry {
	readonly name: string;
	readonly type: string | null;
	readonly volume: number | null;
	readonly pitch: number | null;
	readonly weight: number | null;
	readonly stream: boolean | null;
}

/** One sound event key of `assets/<namespace>/sounds.json`. */
export interface SoundEventSymbol extends BaseSymbol {
	readonly kind: "sound-event";
	readonly subtitle: string | null;
	/** Sound variants in declaration order. */
	readonly sounds: readonly SoundEventSoundEntry[];
	readonly soundCount: number;
}

/** Any extracted symbol. */
export type PackSymbol =
	| CustomModelDataSymbol
	| ItemModelSymbol
	| BitmapFontSymbol
	| SoundEventSymbol;

/** One symbol that normalized to a shared identifier candidate. */
export interface SymbolCollisionCandidate {
	readonly symbolKind: PackSymbolKind;
	readonly namespace: string;
	readonly sourcePath: string;
	readonly resourceId: string;
	readonly baseIdentifier: string;
	/** Disambiguated identifier the candidate received. */
	readonly identifier: string;
}

/** Identifiers that collided, with the disambiguated name of every claimant. */
export interface SymbolCollision {
	/** The shared candidate identifier. */
	readonly identifier: string;
	/** File of the candidate that kept the candidate name. */
	readonly filePath: string;
	readonly candidates: readonly SymbolCollisionCandidate[];
}

/** Head-line counts, all derived from the listings beside them. */
export interface PackSymbolCounts {
	/** Asset files the extractor read. */
	readonly files: number;
	readonly symbols: number;
	readonly customModelData: number;
	readonly itemModels: number;
	readonly bitmapFonts: number;
	readonly fontCodePoints: number;
	readonly soundEvents: number;
	readonly collisions: number;
	readonly errors: number;
	readonly warnings: number;
}

/** Everything the extractor produced for one pack. */
export interface PackAssetSymbolIndex {
	/** Namespaces seen under `assets/`, in byte order. */
	readonly namespaces: readonly string[];
	/** Every symbol, grouped by kind then ordered by identifier. */
	readonly symbols: readonly PackSymbol[];
	readonly customModelData: readonly CustomModelDataSymbol[];
	readonly itemModels: readonly ItemModelSymbol[];
	readonly bitmapFonts: readonly BitmapFontSymbol[];
	readonly soundEvents: readonly SoundEventSymbol[];
	readonly collisions: readonly SymbolCollision[];
	readonly diagnostics: readonly SymbolDiagnostic[];
	readonly counts: PackSymbolCounts;
}
