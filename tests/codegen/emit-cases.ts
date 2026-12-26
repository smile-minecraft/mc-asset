/**
 * Shared cases for the code generation targets. They run under Bun and Node
 * through the two entry files, so every assertion uses the small check adapter
 * below and never a runner-specific API.
 */

import { mkdir, mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	CODEGEN_TARGETS,
	type CodegenTarget,
	type CustomModelDataSymbol,
	createIdentifierAllocator,
	escapeIdentifier,
	extractAssetSymbols,
	generateCodegenFiles,
	javaStringLiteral,
	kotlinStringLiteral,
	type PackAssetSymbolIndex,
	type PackSymbolCounts,
	rustStringLiteral,
	scrubIdentifier,
	writeCodegenOutput,
} from "../../src/codegen/index.ts";

export interface EmitCaseCheck {
	equal(actual: unknown, expected: unknown, message?: string): void;
	deepEqual(actual: unknown, expected: unknown, message?: string): void;
	ok(value: unknown, message?: string): void;
	fail(message: string): never;
}

export interface EmitCase {
	readonly name: string;
	run(check: EmitCaseCheck): Promise<void> | void;
}

/** U+E001, the private-use glyph a bitmap font sheet usually maps. */
const PUA_GLYPH = String.fromCharCode(0xe001);

/** U+1F525 FIRE, a glyph outside the basic multilingual plane. */
const FIRE_GLYPH = String.fromCodePoint(0x1f525);

const QUOTE = String.fromCharCode(0x22);
const BACKSLASH = String.fromCharCode(0x5c);
const NEWLINE = String.fromCharCode(0x0a);
const TAB = String.fromCharCode(0x09);
const FORM_FEED = String.fromCharCode(0x0c);
const DOLLAR = String.fromCharCode(0x24);

const LEGACY_MODEL = JSON.stringify({
	parent: "minecraft:item/handheld",
	overrides: [
		{ predicate: { custom_model_data: 1 }, model: "demo:item/ruby_sword_1" },
		{ predicate: { custom_model_data: 2.5 }, model: "demo:item/ruby_sword_2" },
	],
});

const PLAIN_ITEM = JSON.stringify({
	model: { type: "minecraft:model", model: "demo:item/ruby" },
});

const SELECT_ITEM = JSON.stringify({
	model: {
		type: "minecraft:select",
		property: "custom_model_data",
		cases: [
			{ when: "charged", model: "demo:item/ruby_wand_charged" },
			{ when: 7, model: "demo:item/ruby_wand_7" },
		],
		fallback: "demo:item/ruby_wand",
	},
});

const FONT_SHEET = JSON.stringify({
	providers: [
		{
			type: "bitmap",
			file: "demo:font/ruby_sheet",
			ascent: 8,
			height: 9,
			chars: [`A${PUA_GLYPH}`],
		},
		{ type: "bitmap", file: "demo:font/emoji", chars: [FIRE_GLYPH] },
	],
});

const SOUNDS = JSON.stringify({
	"block.ruby.break": {
		subtitle: "subtitles.block.ruby.break",
		sounds: ["demo:block/ruby/break"],
	},
});

/** The pack every snapshot case reads: all four clauses, no findings. */
function snapshotIndex(): PackAssetSymbolIndex {
	return extractAssetSymbols([
		{ path: "assets/demo/models/item/ruby.json", text: LEGACY_MODEL },
		{ path: "assets/demo/items/ruby.json", text: PLAIN_ITEM },
		{ path: "assets/demo/items/wand.json", text: SELECT_ITEM },
		{ path: "assets/demo/font/icons.json", text: FONT_SHEET },
		{ path: "assets/demo/sounds.json", text: SOUNDS },
	]);
}

function customModelDataSymbol(
	identifier: string,
	value: number,
): CustomModelDataSymbol {
	return {
		kind: "custom-model-data",
		namespace: "demo",
		sourcePath: "assets/demo/models/item/synthetic.json",
		resourceId: "demo:item/synthetic",
		baseIdentifier: identifier,
		identifier,
		sourceFormat: "model-overrides",
		value,
		label: null,
		targetModel: null,
	};
}

/** One CustomModelData branch that carries a case label, not a number. */
function labelledSymbol(
	identifier: string,
	label: string,
): CustomModelDataSymbol {
	return {
		kind: "custom-model-data",
		namespace: "demo",
		sourcePath: "assets/demo/items/synthetic.json",
		resourceId: "demo:item/synthetic",
		baseIdentifier: identifier,
		identifier,
		sourceFormat: "item-select",
		value: null,
		label,
		targetModel: null,
	};
}

/** An index that holds nothing but the CustomModelData symbols it is given. */
function indexOf(
	symbols: readonly CustomModelDataSymbol[],
): PackAssetSymbolIndex {
	const counts: PackSymbolCounts = {
		files: symbols.length,
		symbols: symbols.length,
		customModelData: symbols.length,
		itemModels: 0,
		bitmapFonts: 0,
		fontCodePoints: 0,
		soundEvents: 0,
		collisions: 0,
		errors: 0,
		warnings: 0,
	};
	return {
		namespaces: ["demo"],
		symbols,
		customModelData: symbols,
		itemModels: [],
		bitmapFonts: [],
		soundEvents: [],
		collisions: [],
		diagnostics: [],
		counts,
	};
}

function contentOf(index: PackAssetSymbolIndex, target: CodegenTarget): string {
	return generateCodegenFiles(index, { target }).files[0].content;
}

async function rejection(body: () => Promise<unknown>): Promise<unknown> {
	try {
		await body();
	} catch (error) {
		return error;
	}
	return null;
}

function errorCode(error: unknown): string {
	return typeof error === "object" && error !== null
		? String((error as { code?: unknown }).code)
		: "none";
}

async function withTempDir(
	body: (root: string) => Promise<void>,
): Promise<void> {
	const root = await mkdtemp(join(tmpdir(), "mc-asset-emit-"));
	try {
		await body(root);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}

const JAVA_SNAPSHOT = String.raw`// Generated by mc-asset. Do not edit by hand.
package mcasset.generated;

/** Strongly typed constants derived from a resource pack's assets. */
public final class PackAssets {
    private PackAssets() {
    }

    /** CustomModelData values and case labels. */
    public static final class CustomModelData {
        private CustomModelData() {
        }

        // custom_model_data 1 -> demo:item/ruby_sword_1
        public static final int DEMO_CMD_ITEM_RUBY_1 = 1;

        // custom_model_data 2.5 -> demo:item/ruby_sword_2
        public static final double DEMO_CMD_ITEM_RUBY_2_5 = 2.5;

        // custom_model_data 7 -> demo:item/ruby_wand_7
        public static final int DEMO_CMD_WAND_7 = 7;

        // custom_model_data label "charged" -> demo:item/ruby_wand_charged
        public static final java.lang.String DEMO_CMD_WAND_LABEL_CHARGED = "charged";
    }

    /** Modern item model resource locations. */
    public static final class ItemModels {
        private ItemModels() {
        }

        public static final java.lang.String DEMO_ITEM_MODEL_RUBY = "demo:ruby";

        public static final java.lang.String DEMO_ITEM_MODEL_WAND = "demo:wand";
    }

    /** Bitmap font ids and glyph code points. */
    public static final class BitmapFonts {
        private BitmapFonts() {
        }

        public static final java.lang.String DEMO_FONT_ICONS = "demo:icons";

        // U+0041
        public static final int DEMO_FONT_ICONS_CP_0041 = 0x0041;

        public static final java.lang.String DEMO_FONT_ICONS_CP_0041_TEXT = "A";

        // U+E001
        public static final int DEMO_FONT_ICONS_CP_E001 = 0xE001;

        public static final java.lang.String DEMO_FONT_ICONS_CP_E001_TEXT = "\uE001";

        // U+1F525
        public static final int DEMO_FONT_ICONS_CP_1F525 = 0x1F525;

        public static final java.lang.String DEMO_FONT_ICONS_CP_1F525_TEXT = "\uD83D\uDD25";
    }

    /** Sound event keys. */
    public static final class SoundEvents {
        private SoundEvents() {
        }

        public static final java.lang.String DEMO_SOUND_BLOCK_RUBY_BREAK = "demo:block.ruby.break";
    }
}
`;

const KOTLIN_SNAPSHOT = String.raw`// Generated by mc-asset. Do not edit by hand.
package mcasset.generated

/** Strongly typed constants derived from a resource pack's assets. */
object PackAssets {

    /** CustomModelData values and case labels. */
    object CustomModelData {

        // custom_model_data 1 -> demo:item/ruby_sword_1
        const val DEMO_CMD_ITEM_RUBY_1: Int = 1

        // custom_model_data 2.5 -> demo:item/ruby_sword_2
        const val DEMO_CMD_ITEM_RUBY_2_5: Double = 2.5

        // custom_model_data 7 -> demo:item/ruby_wand_7
        const val DEMO_CMD_WAND_7: Int = 7

        // custom_model_data label "charged" -> demo:item/ruby_wand_charged
        const val DEMO_CMD_WAND_LABEL_CHARGED: kotlin.String = "charged"
    }

    /** Modern item model resource locations. */
    object ItemModels {

        const val DEMO_ITEM_MODEL_RUBY: kotlin.String = "demo:ruby"

        const val DEMO_ITEM_MODEL_WAND: kotlin.String = "demo:wand"
    }

    /** Bitmap font ids and glyph code points. */
    object BitmapFonts {

        const val DEMO_FONT_ICONS: kotlin.String = "demo:icons"

        // U+0041
        const val DEMO_FONT_ICONS_CP_0041: Int = 0x0041

        const val DEMO_FONT_ICONS_CP_0041_TEXT: kotlin.String = "A"

        // U+E001
        const val DEMO_FONT_ICONS_CP_E001: Int = 0xE001

        const val DEMO_FONT_ICONS_CP_E001_TEXT: kotlin.String = "\uE001"

        // U+1F525
        const val DEMO_FONT_ICONS_CP_1F525: Int = 0x1F525

        const val DEMO_FONT_ICONS_CP_1F525_TEXT: kotlin.String = "\uD83D\uDD25"
    }

    /** Sound event keys. */
    object SoundEvents {

        const val DEMO_SOUND_BLOCK_RUBY_BREAK: kotlin.String = "demo:block.ruby.break"
    }
}
`;

const RUST_SNAPSHOT = String.raw`// Generated by mc-asset. Do not edit by hand.

//! Strongly typed constants derived from a resource pack's assets.

#![allow(dead_code)]

/// CustomModelData values and case labels.
pub mod custom_model_data {

    // custom_model_data 1 -> demo:item/ruby_sword_1
    pub const DEMO_CMD_ITEM_RUBY_1: i32 = 1;

    // custom_model_data 2.5 -> demo:item/ruby_sword_2
    pub const DEMO_CMD_ITEM_RUBY_2_5: f64 = 2.5;

    // custom_model_data 7 -> demo:item/ruby_wand_7
    pub const DEMO_CMD_WAND_7: i32 = 7;

    // custom_model_data label "charged" -> demo:item/ruby_wand_charged
    pub const DEMO_CMD_WAND_LABEL_CHARGED: &str = "charged";
}

/// Modern item model resource locations.
pub mod item_models {

    pub const DEMO_ITEM_MODEL_RUBY: &str = "demo:ruby";

    pub const DEMO_ITEM_MODEL_WAND: &str = "demo:wand";
}

/// Bitmap font ids and glyph code points.
pub mod bitmap_fonts {

    pub const DEMO_FONT_ICONS: &str = "demo:icons";

    // U+0041
    pub const DEMO_FONT_ICONS_CP_0041: i32 = 0x0041;

    pub const DEMO_FONT_ICONS_CP_0041_TEXT: &str = "A";

    // U+E001
    pub const DEMO_FONT_ICONS_CP_E001: i32 = 0xE001;

    pub const DEMO_FONT_ICONS_CP_E001_TEXT: &str = "\u{E001}";

    // U+1F525
    pub const DEMO_FONT_ICONS_CP_1F525: i32 = 0x1F525;

    pub const DEMO_FONT_ICONS_CP_1F525_TEXT: &str = "\u{1F525}";
}

/// Sound event keys.
pub mod sound_events {

    pub const DEMO_SOUND_BLOCK_RUBY_BREAK: &str = "demo:block.ruby.break";
}
`;

const SNAPSHOT_COUNTS = {
	constants: 14,
	customModelData: 3,
	customModelDataLabels: 1,
	itemModels: 2,
	bitmapFonts: 1,
	fontCodePoints: 3,
	fontCodePointTexts: 3,
	soundEvents: 1,
};

export const EMIT_CASES: readonly EmitCase[] = [
	{
		name: "emits a Java constant file for a pack",
		run(check) {
			const plan = generateCodegenFiles(snapshotIndex(), { target: "java" });
			check.equal(plan.files.length, 1);
			const file = plan.files[0];
			check.equal(file.relativePath, "mcasset/generated/PackAssets.java");
			check.equal(
				file.content,
				JAVA_SNAPSHOT,
				"the Java file matches the snapshot",
			);
			check.equal(file.lines, 67);
			check.equal(file.bytes, 2148);
			check.equal(plan.packageName, "mcasset.generated");
			check.equal(plan.className, "PackAssets");
			check.equal(plan.moduleName, null);
			check.deepEqual(plan.summary.constants, SNAPSHOT_COUNTS);
			check.equal(plan.summary.files, 1);
			check.equal(plan.summary.bytes, file.bytes);
			check.equal(plan.summary.target, "java");
		},
	},
	{
		name: "emits a Kotlin constant file for a pack",
		run(check) {
			const plan = generateCodegenFiles(snapshotIndex(), {
				target: "kotlin",
			});
			const file = plan.files[0];
			check.equal(file.relativePath, "mcasset/generated/PackAssets.kt");
			check.equal(
				file.content,
				KOTLIN_SNAPSHOT,
				"the Kotlin file matches the snapshot",
			);
			check.equal(file.lines, 57);
			check.equal(file.bytes, 1691);
			check.equal(plan.packageName, "mcasset.generated");
			check.equal(plan.className, "PackAssets");
			check.equal(plan.moduleName, null);
			check.deepEqual(plan.summary.constants, SNAPSHOT_COUNTS);
		},
	},
	{
		name: "emits a Rust module file for a pack",
		run(check) {
			const plan = generateCodegenFiles(snapshotIndex(), { target: "rust" });
			const file = plan.files[0];
			check.equal(file.relativePath, "mc_assets.rs");
			check.equal(
				file.content,
				RUST_SNAPSHOT,
				"the Rust file matches the snapshot",
			);
			check.equal(file.lines, 56);
			check.equal(file.bytes, 1465);
			check.equal(plan.moduleName, "mc_assets");
			check.equal(plan.packageName, null);
			check.equal(plan.className, null);
			check.deepEqual(plan.summary.constants, SNAPSHOT_COUNTS);
		},
	},
	{
		name: "escapes reserved words in the declared names",
		run(check) {
			const index = snapshotIndex();
			const java = generateCodegenFiles(index, {
				target: "java",
				packageName: "package.type",
				className: "class",
			});
			check.equal(java.packageName, "package_.type");
			check.equal(java.className, "class_");
			check.equal(java.files[0].relativePath, "package_/type/class_.java");
			check.ok(java.files[0].content.includes("package package_.type;"));
			check.ok(java.files[0].content.includes("public final class class_ {"));

			const kotlin = generateCodegenFiles(index, {
				target: "kotlin",
				packageName: "object.when",
				className: "object",
			});
			check.equal(kotlin.packageName, "object_.when_");
			check.equal(kotlin.className, "object_");
			check.ok(kotlin.files[0].content.includes("package object_.when_"));
			check.ok(kotlin.files[0].content.includes("object object_ {"));

			check.equal(
				generateCodegenFiles(index, { target: "rust", moduleName: "match" })
					.moduleName,
				"match_",
			);
			check.equal(
				generateCodegenFiles(index, { target: "rust", moduleName: "fn" })
					.files[0].relativePath,
				"fn_.rs",
			);
			check.equal(
				generateCodegenFiles(index, { target: "rust", moduleName: "const" })
					.moduleName,
				"const_",
			);
			// A digit cannot start an identifier, and camel humps split.
			check.equal(
				generateCodegenFiles(index, { target: "java", className: "2Fast" })
					.className,
				"_2Fast",
			);
			check.equal(
				generateCodegenFiles(index, { target: "rust", moduleName: "MyPack" })
					.moduleName,
				"my_pack",
			);
		},
	},
	{
		name: "escapes reserved words in the constant names",
		run(check) {
			const java = contentOf(
				indexOf([
					customModelDataSymbol("class", 1),
					customModelDataSymbol("package", 2),
				]),
				"java",
			);
			check.ok(java.includes("public static final int class_ = 1;"));
			check.ok(java.includes("public static final int package_ = 2;"));

			const kotlin = contentOf(
				indexOf([
					customModelDataSymbol("object", 1),
					customModelDataSymbol("when", 2),
				]),
				"kotlin",
			);
			check.ok(kotlin.includes("const val object_: Int = 1"));
			check.ok(kotlin.includes("const val when_: Int = 2"));

			const rust = contentOf(
				indexOf([
					customModelDataSymbol("type", 1),
					customModelDataSymbol("match", 2),
					customModelDataSymbol("fn", 3),
					customModelDataSymbol("const", 4),
				]),
				"rust",
			);
			check.ok(rust.includes("pub const type_: i32 = 1;"));
			check.ok(rust.includes("pub const match_: i32 = 2;"));
			check.ok(rust.includes("pub const fn_: i32 = 3;"));
			check.ok(rust.includes("pub const const_: i32 = 4;"));
		},
	},
	{
		name: "disambiguates a colliding constant name inside one block",
		run(check) {
			const index = indexOf([
				customModelDataSymbol("DEMO_CMD_X", 1),
				customModelDataSymbol("DEMO_CMD_X", 2),
			]);
			const java = contentOf(index, "java");
			check.ok(java.includes("public static final int DEMO_CMD_X = 1;"));
			check.ok(java.includes("public static final int DEMO_CMD_X_2 = 2;"));
			const kotlin = contentOf(index, "kotlin");
			check.ok(kotlin.includes("const val DEMO_CMD_X: Int = 1"));
			check.ok(kotlin.includes("const val DEMO_CMD_X_2: Int = 2"));
			const rust = contentOf(index, "rust");
			check.ok(rust.includes("pub const DEMO_CMD_X: i32 = 1;"));
			check.ok(rust.includes("pub const DEMO_CMD_X_2: i32 = 2;"));
		},
	},
	{
		name: "escapes bitmap font glyphs for each target",
		run(check) {
			const index = snapshotIndex();
			const java = contentOf(index, "java");
			check.ok(
				java.includes(
					"public static final int DEMO_FONT_ICONS_CP_E001 = 0xE001;",
				),
			);
			check.ok(
				java.includes(
					String.raw`public static final java.lang.String DEMO_FONT_ICONS_CP_E001_TEXT = "\uE001";`,
				),
				"a BMP code point is written as one Java unicode escape",
			);
			check.ok(
				java.includes(
					String.raw`public static final java.lang.String DEMO_FONT_ICONS_CP_1F525_TEXT = "\uD83D\uDD25";`,
				),
				"a supplementary code point is written as a surrogate pair",
			);

			const kotlin = contentOf(index, "kotlin");
			check.ok(
				kotlin.includes(
					String.raw`const val DEMO_FONT_ICONS_CP_1F525_TEXT: kotlin.String = "\uD83D\uDD25"`,
				),
			);

			const rust = contentOf(index, "rust");
			check.ok(
				rust.includes("pub const DEMO_FONT_ICONS_CP_1F525: i32 = 0x1F525;"),
			);
			check.ok(
				rust.includes(
					String.raw`pub const DEMO_FONT_ICONS_CP_E001_TEXT: &str = "\u{E001}";`,
				),
			);
			check.ok(
				rust.includes(
					String.raw`pub const DEMO_FONT_ICONS_CP_1F525_TEXT: &str = "\u{1F525}";`,
				),
			);
		},
	},
	{
		name: "generates a valid file for a pack with no symbols",
		run(check) {
			const empty = extractAssetSymbols([]);
			for (const target of CODEGEN_TARGETS) {
				const plan = generateCodegenFiles(empty, { target });
				check.equal(plan.files.length, 1);
				check.equal(plan.summary.constants.constants, 0);
				check.equal(plan.summary.constants.customModelData, 0);
				const content = plan.files[0].content;
				check.ok(content.endsWith("}\n"), "the file closes with a newline");
				check.ok(!content.includes("\r"), "no carriage return is written");
			}
			const java = contentOf(empty, "java");
			check.equal(java.split("public static final class ").length - 1, 4);
			check.ok(!java.includes("public static final int"));
			const kotlin = contentOf(empty, "kotlin");
			check.equal(kotlin.split("object ").length - 1, 5);
			const rust = contentOf(empty, "rust");
			check.equal(rust.split("pub mod ").length - 1, 4);
			check.ok(rust.includes("#![allow(dead_code)]"));
		},
	},
	{
		name: "generates the same bytes on every run",
		run(check) {
			const index = snapshotIndex();
			for (const target of CODEGEN_TARGETS) {
				const first = generateCodegenFiles(index, { target });
				const second = generateCodegenFiles(index, { target });
				check.equal(
					JSON.stringify(first),
					JSON.stringify(second),
					"two runs of one target are byte identical",
				);
				const content = first.files[0].content;
				check.ok(!content.includes("\r"));
				check.ok(!content.includes(String.fromCharCode(9)));
			}
		},
	},
	{
		name: "writes generated files under the output directory",
		run(check) {
			return withTempDir(async (root) => {
				const outDir = join(root, "generated");
				const plan = generateCodegenFiles(snapshotIndex(), {
					target: "kotlin",
				});
				const report = await writeCodegenOutput(outDir, plan.files, {
					mkdir: true,
				});
				check.equal(report.fileCount, 1);
				check.equal(report.totalBytes, plan.files[0].bytes);
				check.deepEqual(report.files, [
					{
						relativePath: "mcasset/generated/PackAssets.kt",
						bytes: plan.files[0].bytes,
					},
				]);
				const written = await readFile(
					join(outDir, "mcasset", "generated", "PackAssets.kt"),
					"utf-8",
				);
				check.equal(written, plan.files[0].content);
			});
		},
	},
	{
		name: "refuses an existing file until force is set",
		run(check) {
			return withTempDir(async (root) => {
				const outDir = join(root, "generated");
				const plan = generateCodegenFiles(snapshotIndex(), { target: "rust" });
				await writeCodegenOutput(outDir, plan.files, { mkdir: true });
				const refused = await rejection(() =>
					writeCodegenOutput(outDir, plan.files, { mkdir: true }),
				);
				check.equal(errorCode(refused), "OUTPUT_EXISTS");
				const report = await writeCodegenOutput(outDir, plan.files, {
					mkdir: true,
					force: true,
				});
				check.equal(report.fileCount, 1);
			});
		},
	},
	{
		name: "refuses to write outside the output directory",
		run(check) {
			return withTempDir(async (root) => {
				const outDir = join(root, "generated");
				const escaped = await rejection(() =>
					writeCodegenOutput(
						outDir,
						[
							{
								relativePath: "../escape.rs",
								content: "pub const X: i32 = 1;\n",
								bytes: 22,
								lines: 1,
							},
						],
						{ mkdir: true },
					),
				);
				check.equal(errorCode(escaped), "INVALID_ARGUMENT");
				const absolute = await rejection(() =>
					writeCodegenOutput(
						outDir,
						[
							{
								relativePath: "/tmp/escape.rs",
								content: "pub const X: i32 = 1;\n",
								bytes: 22,
								lines: 1,
							},
						],
						{ mkdir: true },
					),
				);
				check.equal(errorCode(absolute), "INVALID_ARGUMENT");
			});
		},
	},
	{
		name: "escapes string literals per target",
		run(check) {
			check.equal(javaStringLiteral(`a${QUOTE}b`), String.raw`"a\"b"`);
			check.equal(javaStringLiteral(`a${BACKSLASH}b`), String.raw`"a\\b"`);
			check.equal(javaStringLiteral(`a${NEWLINE}b`), String.raw`"a\nb"`);
			check.equal(javaStringLiteral(`a${TAB}b`), String.raw`"a\tb"`);
			check.equal(javaStringLiteral(`a${FORM_FEED}b`), String.raw`"a\fb"`);
			check.equal(
				kotlinStringLiteral(`a${FORM_FEED}b`),
				String.raw`"a\u000Cb"`,
				"Kotlin has no form feed escape",
			);
			check.equal(javaStringLiteral(`a${DOLLAR}b`), `"a$b"`);
			check.equal(
				kotlinStringLiteral(`a${DOLLAR}b`),
				String.raw`"a\$b"`,
				"a dollar sign starts a Kotlin template",
			);
			check.equal(javaStringLiteral(PUA_GLYPH), String.raw`"\uE001"`);
			check.equal(javaStringLiteral(FIRE_GLYPH), String.raw`"\uD83D\uDD25"`);
			check.equal(rustStringLiteral(FIRE_GLYPH), String.raw`"\u{1F525}"`);
			check.equal(rustStringLiteral(PUA_GLYPH), String.raw`"\u{E001}"`);
			check.equal(rustStringLiteral(`a${QUOTE}b`), String.raw`"a\"b"`);
		},
	},
	{
		name: "scrubs identifiers and allocates unique names",
		run(check) {
			check.equal(scrubIdentifier("demo:item/ruby"), "demo_item_ruby");
			check.equal(scrubIdentifier("2fast"), "_2fast");
			check.equal(scrubIdentifier("***"), "");
			check.equal(escapeIdentifier("java", "class"), "class_");
			check.equal(escapeIdentifier("java", "class_"), "class_");
			check.equal(
				escapeIdentifier("java", "DEMO_CMD_RUBY_1"),
				"DEMO_CMD_RUBY_1",
			);
			check.equal(escapeIdentifier("kotlin", "object"), "object_");
			check.equal(escapeIdentifier("rust", "type"), "type_");
			check.equal(escapeIdentifier("rust", "match"), "match_");
			check.equal(escapeIdentifier("rust", "fn"), "fn_");
			check.equal(escapeIdentifier("rust", "const"), "const_");
			check.equal(escapeIdentifier("rust", "class"), "class");
			const allocator = createIdentifierAllocator("java");
			check.equal(allocator.allocate("DEMO_CMD_X"), "DEMO_CMD_X");
			check.equal(allocator.allocate("DEMO_CMD_X"), "DEMO_CMD_X_2");
			check.equal(allocator.allocate("DEMO_CMD_X"), "DEMO_CMD_X_3");
			check.equal(allocator.allocate("class"), "class_");
			check.equal(allocator.allocate("class"), "class__2");
		},
	},
	{
		name: "doubles a backslash in a Java comment",
		run(check) {
			// A label that spells a unicode escape must not reach javac as one:
			// the compiler translates \\uXXXX before it lexes, comments included.
			const index = indexOf([
				labelledSymbol("DEMO_CMD_WAND_LABEL", String.raw`ok\uZZZZ`),
			]);
			const java = contentOf(index, "java");
			check.ok(
				java.includes(String.raw`// custom_model_data label "ok\\uZZZZ"`),
				"the backslash of a label is doubled in the Java comment",
			);
			check.ok(
				!/(?:^|[^\\])\\u/.test(java),
				"no unpaired unicode escape survives in the Java source",
			);
			// The constant keeps the label bytes, and Kotlin leaves its own
			// comment alone: only Java pre-processes escapes in comments.
			check.ok(
				java.includes(
					String.raw`java.lang.String DEMO_CMD_WAND_LABEL = "ok\\uZZZZ";`,
				),
			);
			const kotlin = contentOf(index, "kotlin");
			check.ok(
				kotlin.includes(String.raw`// custom_model_data label "ok\uZZZZ"`),
				"Kotlin keeps the label as written",
			);
		},
	},
	{
		name: "moves a class name that collides with a nested type",
		run(check) {
			const index = snapshotIndex();
			const java = generateCodegenFiles(index, {
				target: "java",
				className: "CustomModelData",
			});
			check.equal(java.className, "CustomModelData_");
			check.equal(
				java.files[0].relativePath,
				"mcasset/generated/CustomModelData_.java",
			);
			check.ok(
				java.files[0].content.includes("public final class CustomModelData_ {"),
			);
			check.ok(
				java.files[0].content.includes(
					"public static final class CustomModelData {",
				),
			);
			for (const nested of ["ItemModels", "BitmapFonts", "SoundEvents"]) {
				const plan = generateCodegenFiles(index, {
					target: "kotlin",
					className: nested,
				});
				check.equal(plan.className, `${nested}_`);
				check.ok(plan.files[0].content.includes(`object ${nested}_ {`));
				check.ok(plan.files[0].content.includes(`    object ${nested} {`));
			}
			// Only the exact nested name collides; case decides.
			check.equal(
				generateCodegenFiles(index, {
					target: "java",
					className: "custommodeldata",
				}).className,
				"custommodeldata",
			);
		},
	},
	{
		name: "names the string type fully so a class named String compiles",
		run(check) {
			const index = indexOf([labelledSymbol("DEMO_CMD_WAND_LABEL", "charged")]);
			const java = generateCodegenFiles(index, {
				target: "java",
				className: "String",
			});
			check.equal(java.className, "String");
			check.ok(java.files[0].content.includes("public final class String {"));
			check.ok(
				java.files[0].content.includes(
					'public static final java.lang.String DEMO_CMD_WAND_LABEL = "charged";',
				),
			);
			const kotlin = generateCodegenFiles(index, {
				target: "kotlin",
				className: "String",
			});
			check.ok(kotlin.files[0].content.includes("object String {"));
			check.ok(
				kotlin.files[0].content.includes(
					'const val DEMO_CMD_WAND_LABEL: kotlin.String = "charged"',
				),
			);
		},
	},
	{
		name: "moves a class name that would shadow a named type",
		run(check) {
			const index = indexOf([labelledSymbol("DEMO_CMD_WAND_LABEL", "charged")]);
			const java = generateCodegenFiles(index, {
				target: "java",
				className: "java",
			});
			check.equal(java.className, "java_");
			check.equal(java.files[0].relativePath, "mcasset/generated/java_.java");
			check.ok(java.files[0].content.includes("public final class java_ {"));
			for (const name of ["kotlin", "Int", "Double"]) {
				const plan = generateCodegenFiles(index, {
					target: "kotlin",
					className: name,
				});
				check.equal(plan.className, `${name}_`);
				check.equal(
					plan.files[0].relativePath,
					`mcasset/generated/${name}_.kt`,
				);
				check.ok(plan.files[0].content.includes(`object ${name}_ {`));
			}
			// The Kotlin names are only shadowed in Kotlin; Java keeps them.
			check.equal(
				generateCodegenFiles(index, {
					target: "java",
					className: "Int",
				}).className,
				"Int",
			);
		},
	},
	{
		name: "refuses to write through a symbolic link",
		run(check) {
			return withTempDir(async (root) => {
				const plan = generateCodegenFiles(snapshotIndex(), {
					target: "kotlin",
				});
				const outDir = join(root, "generated");
				const elsewhere = join(root, "elsewhere");
				await mkdir(outDir, { recursive: true });
				await mkdir(elsewhere, { recursive: true });

				// A link where the generated file's directory belongs.
				await symlink(elsewhere, join(outDir, "mcasset"));
				const throughDirectory = await rejection(() =>
					writeCodegenOutput(outDir, plan.files, { mkdir: true }),
				);
				check.equal(errorCode(throughDirectory), "FILESYSTEM_ERROR");
				await rm(join(outDir, "mcasset"), { force: true });

				// A dangling link in place of the output directory itself.
				const dangling = join(root, "dangling");
				await symlink(join(root, "missing"), dangling);
				const throughOutDir = await rejection(() =>
					writeCodegenOutput(dangling, plan.files, { mkdir: true }),
				);
				check.equal(errorCode(throughOutDir), "FILESYSTEM_ERROR");

				// A dangling link in place of the target file, even with force.
				const targetDir = join(outDir, "mcasset", "generated");
				await mkdir(targetDir, { recursive: true });
				await symlink(
					join(root, "absent.kt"),
					join(targetDir, "PackAssets.kt"),
				);
				const throughFile = await rejection(() =>
					writeCodegenOutput(outDir, plan.files, {
						mkdir: true,
						force: true,
					}),
				);
				check.equal(errorCode(throughFile), "FILESYSTEM_ERROR");

				// No file exists anywhere the links pointed.
				const leaked = await rejection(() =>
					readFile(join(elsewhere, "generated", "PackAssets.kt"), "utf-8"),
				);
				check.ok(leaked !== null, "the write never followed a link");
				check.ok(
					(await rejection(() =>
						readFile(join(root, "absent.kt"), "utf-8"),
					)) !== null,
					"the dangling target is still dangling",
				);
			});
		},
	},
];
