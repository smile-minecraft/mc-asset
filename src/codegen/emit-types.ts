/**
 * Vocabulary of the code generation targets.
 *
 * The extraction layer names what a pack declares; a target turns those names
 * into one source file of compile-time constants. Nothing here spells a
 * constant: this module only names the options a caller passes and the shape
 * of the result, so the three emitters can share one contract.
 */

/** The languages a pack's symbols can be generated for. */
export type CodegenTarget = "java" | "kotlin" | "rust";

/** Every target, in the order the CLI lists them. */
export const CODEGEN_TARGETS: ReadonlyArray<CodegenTarget> = [
	"java",
	"kotlin",
	"rust",
];

/** What a caller asks for: one target and the names it declares. */
export interface CodegenOptions {
	readonly target: CodegenTarget;
	/**
	 * Java and Kotlin package name. Defaults to `mcasset.generated`; ignored
	 * for Rust.
	 */
	readonly packageName?: string | undefined;
	/**
	 * Rust module name, which is also the file stem. Defaults to
	 * `mc_assets`; ignored for Java and Kotlin.
	 */
	readonly moduleName?: string | undefined;
	/**
	 * Java and Kotlin top-level type name. Defaults to `PackAssets`; ignored
	 * for Rust.
	 */
	readonly className?: string | undefined;
}

/** One generated source file, fully rendered. */
export interface CodegenFile {
	/** POSIX path relative to the output directory. */
	readonly relativePath: string;
	/** Exact file text; line endings are always `\n`. */
	readonly content: string;
	/** UTF-8 byte length of `content`. */
	readonly bytes: number;
	/** Line count of `content`; a trailing newline opens no extra line. */
	readonly lines: number;
}

/** How many constants of each kind the generated files declare. */
export interface CodegenCounts {
	/** Every constant of every block. */
	readonly constants: number;
	/** Numeric CustomModelData values, both int and fractional. */
	readonly customModelData: number;
	/** Named item-select case labels. */
	readonly customModelDataLabels: number;
	readonly itemModels: number;
	/** Bitmap font ids. */
	readonly bitmapFonts: number;
	/** Glyph code points, as numbers. */
	readonly fontCodePoints: number;
	/** Glyph characters, as one-character strings. */
	readonly fontCodePointTexts: number;
	readonly soundEvents: number;
}

/** Head-line summary of one generation run. */
export interface CodegenSummary {
	readonly target: CodegenTarget;
	readonly files: number;
	readonly bytes: number;
	readonly constants: CodegenCounts;
}

/** Everything one generation run produced, before anything touches a disk. */
export interface CodegenPlan {
	readonly target: CodegenTarget;
	/** Resolved package name, or null for a target that has none. */
	readonly packageName: string | null;
	/** Resolved module name, or null for a target that has none. */
	readonly moduleName: string | null;
	/** Resolved top-level type name, or null for a target that has none. */
	readonly className: string | null;
	/** Generated files, sorted by relative path. */
	readonly files: readonly CodegenFile[];
	readonly summary: CodegenSummary;
}

/** How a generated file set is written to the output directory. */
export interface CodegenWriteOptions {
	/** Overwrite an existing file. Without it an existing file is refused. */
	readonly force?: boolean | undefined;
	/** Create missing parent directories under the output directory. */
	readonly mkdir?: boolean | undefined;
}

/** One file a write run put on disk. */
export interface CodegenWriteEntry {
	readonly relativePath: string;
	readonly bytes: number;
}

/** What a write run wrote, in the order it wrote it. */
export interface CodegenWriteReport {
	readonly outDir: string;
	readonly files: readonly CodegenWriteEntry[];
	readonly fileCount: number;
	readonly totalBytes: number;
}
