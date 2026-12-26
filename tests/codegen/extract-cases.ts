/**
 * Shared cases for the resource-pack asset symbol extraction layer. They run
 * under Bun and Node through the two entry files, so every assertion uses the
 * small check adapter below and never a runner-specific API.
 */

import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	assembleIdentifier,
	classifyAssetPath,
	compareCodeUnits,
	compareFields,
	extractAssetSymbols,
	extractPackAssetSymbols,
	identifierSegment,
	numberToken,
	PACK_SYMBOL_KIND_ORDER,
	type PackAssetFile,
	type PackAssetSymbolIndex,
	type PackSymbolKind,
	readPackAssetFiles,
} from "../../src/codegen/index.ts";

export interface ExtractCaseCheck {
	equal(actual: unknown, expected: unknown, message?: string): void;
	deepEqual(actual: unknown, expected: unknown, message?: string): void;
	ok(value: unknown, message?: string): void;
	fail(message: string): never;
}

export interface ExtractCase {
	readonly name: string;
	run(check: ExtractCaseCheck): Promise<void> | void;
}

/** A lone surrogate is not a code point; JSON transport keeps it intact. */
const LONE_SURROGATE = "\ud800";

/** A glyph outside the basic plane, written as one code point. */
const GRINNING_FACE = "\u{1f600}";

const LEGACY_MODEL = JSON.stringify({
	parent: "minecraft:item/handheld",
	overrides: [
		{ predicate: { custom_model_data: 1 }, model: "demo:item/ruby_sword_1" },
		{ predicate: { damaged: 0 }, model: "demo:item/ruby_sword_broken" },
		{ predicate: { custom_model_data: 2 } },
	],
});

const RANGE_ITEM = JSON.stringify({
	model: {
		type: "minecraft:range_dispatch",
		property: "minecraft:custom_model_data",
		entries: [
			{ threshold: 1, model: "demo:item/ruby_sword_1" },
			{
				threshold: 2.5,
				model: { type: "minecraft:model", model: "demo:item/ruby_sword_2" },
			},
		],
		fallback: { type: "minecraft:model", model: "demo:item/ruby_sword" },
	},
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

const PLAIN_ITEM = JSON.stringify({
	model: { type: "minecraft:model", model: "demo:item/plain" },
});

const FONT_SHEET = JSON.stringify({
	providers: [
		{
			type: "bitmap",
			file: "demo:font/ruby_sheet",
			ascent: 8,
			height: 9,
			chars: ["A\u0000", "CD"],
		},
		{ type: "space", advances: { " ": 4 } },
		{ type: "bitmap", file: "demo:font/grin", chars: [GRINNING_FACE] },
	],
});

const SOUNDS = JSON.stringify({
	"block.ruby.break": {
		subtitle: "subtitles.block.ruby.break",
		sounds: [
			"demo:block/ruby/break",
			{
				name: "demo:block/ruby/break_loud",
				type: "event",
				volume: 0.8,
				pitch: 1.25,
				weight: 3,
				stream: false,
			},
		],
	},
});

function modelWithValue(value: number, model: string): string {
	return JSON.stringify({
		overrides: [{ predicate: { custom_model_data: value }, model }],
	});
}

function kindRank(kind: PackSymbolKind): number {
	return PACK_SYMBOL_KIND_ORDER.indexOf(kind);
}

function diagnosticCodes(index: PackAssetSymbolIndex): string[] {
	return index.diagnostics.map((diagnostic) => diagnostic.code);
}

async function writeAsset(
	root: string,
	relativePath: string,
	text: string,
): Promise<string> {
	const absolute = join(root, ...relativePath.split("/"));
	await mkdir(dirname(absolute), { recursive: true });
	await writeFile(absolute, text, "utf-8");
	return absolute;
}

async function withTempPack(
	body: (root: string) => Promise<void>,
): Promise<void> {
	const root = await mkdtemp(join(tmpdir(), "mc-asset-codegen-"));
	try {
		await body(root);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}

export const EXTRACT_CASES: readonly ExtractCase[] = [
	{
		name: "classifies the four asset clauses and ignores the rest",
		run(check) {
			check.deepEqual(
				classifyAssetPath("assets/demo/models/item/ruby.json"),
				{
					directory: "models",
					namespace: "demo",
					relativePath: "models/item/ruby.json",
					resourcePath: "item/ruby",
				},
				"a legacy client model is classified",
			);
			check.deepEqual(classifyAssetPath("assets/demo/sounds.json"), {
				directory: "sounds",
				namespace: "demo",
				relativePath: "sounds.json",
				resourcePath: "sounds",
			});
			check.deepEqual(classifyAssetPath("assets\\demo\\items\\ruby.json"), {
				directory: "items",
				namespace: "demo",
				relativePath: "items/ruby.json",
				resourcePath: "ruby",
			});
			check.equal(classifyAssetPath("demo/models/item/ruby.json"), null);
			check.equal(
				classifyAssetPath("assets/demo/textures/item/ruby.png"),
				null,
			);
			check.equal(classifyAssetPath("assets/demo/lang/en_us.json"), null);
			check.equal(classifyAssetPath("assets/demo/models/item/ruby.png"), null);
			check.equal(classifyAssetPath("assets/demo/models"), null);
		},
	},
	{
		name: "extracts legacy CustomModelData overrides and their target models",
		run(check) {
			const index = extractAssetSymbols([
				{ path: "assets/demo/models/item/ruby.json", text: LEGACY_MODEL },
			]);
			check.equal(index.customModelData.length, 1);
			const symbol = index.customModelData[0];
			check.equal(symbol.kind, "custom-model-data");
			check.equal(symbol.namespace, "demo");
			check.equal(symbol.resourceId, "demo:item/ruby");
			check.equal(symbol.sourcePath, "assets/demo/models/item/ruby.json");
			check.equal(symbol.sourceFormat, "model-overrides");
			check.equal(symbol.value, 1);
			check.equal(symbol.label, null);
			check.equal(symbol.targetModel, "demo:item/ruby_sword_1");
			check.equal(symbol.baseIdentifier, "DEMO_CMD_ITEM_RUBY_1");
			check.equal(symbol.identifier, "DEMO_CMD_ITEM_RUBY_1");
			// The damaged override is another property, so it is out of scope
			// without a finding; the override without a model is reported.
			check.deepEqual(diagnosticCodes(index), ["CODEGEN_MISSING_FIELD"]);
			check.equal(index.diagnostics[0].pointer, "$.overrides[2].model");
			check.equal(index.diagnostics[0].severity, "error");
			check.deepEqual(index.namespaces, ["demo"]);
			check.equal(index.counts.files, 1);
			check.equal(index.counts.errors, 1);
			check.equal(index.counts.warnings, 0);
		},
	},
	{
		name: "extracts modern item models with range_dispatch CustomModelData",
		run(check) {
			const index = extractAssetSymbols([
				{ path: "assets/demo/items/ruby.json", text: RANGE_ITEM },
			]);
			check.equal(index.itemModels.length, 1);
			const itemModel = index.itemModels[0];
			check.equal(itemModel.resourceId, "demo:ruby");
			check.equal(itemModel.baseIdentifier, "DEMO_ITEM_MODEL_RUBY");
			check.equal(itemModel.modelType, "minecraft:range_dispatch");
			check.equal(itemModel.customModelDataCount, 2);
			check.deepEqual(itemModel.modelReferences, [
				"demo:item/ruby_sword",
				"demo:item/ruby_sword_1",
				"demo:item/ruby_sword_2",
			]);
			check.deepEqual(
				index.customModelData.map((symbol) => symbol.identifier),
				["DEMO_CMD_RUBY_1", "DEMO_CMD_RUBY_2_5"],
			);
			const branch = index.customModelData[1];
			check.equal(branch.sourceFormat, "item-range-dispatch");
			check.equal(branch.value, 2.5);
			check.equal(branch.resourceId, "demo:ruby");
			check.equal(branch.targetModel, "demo:item/ruby_sword_2");
			check.deepEqual(diagnosticCodes(index), []);
			check.equal(index.counts.customModelData, 2);
			check.equal(index.counts.itemModels, 1);
		},
	},
	{
		name: "extracts select dispatch branches keyed on custom_model_data",
		run(check) {
			const index = extractAssetSymbols([
				{ path: "assets/demo/items/wand.json", text: SELECT_ITEM },
				{ path: "assets/demo/items/plain.json", text: PLAIN_ITEM },
			]);
			check.deepEqual(
				index.customModelData.map((symbol) => symbol.identifier),
				["DEMO_CMD_WAND_7", "DEMO_CMD_WAND_LABEL_CHARGED"],
			);
			const numeric = index.customModelData[0];
			check.equal(numeric.sourceFormat, "item-select");
			check.equal(numeric.value, 7);
			check.equal(numeric.label, null);
			check.equal(numeric.targetModel, "demo:item/ruby_wand_7");
			const labelled = index.customModelData[1];
			check.equal(labelled.sourceFormat, "item-select");
			check.equal(labelled.value, null);
			check.equal(labelled.label, "charged");
			check.equal(labelled.targetModel, "demo:item/ruby_wand_charged");
			check.equal(numeric.value, 7);
			check.equal(numeric.label, null);
			check.equal(numeric.targetModel, "demo:item/ruby_wand_7");
			const plain = index.itemModels.find(
				(model) => model.resourceId === "demo:plain",
			);
			if (!plain) {
				throw new Error("the plain item model is extracted too");
			}
			check.deepEqual(plain.modelReferences, ["demo:item/plain"]);
			check.equal(plain.customModelDataCount, 0);
			check.equal(plain.modelType, "minecraft:model");
		},
	},
	{
		name: "extracts bitmap font glyph cells with sheet indices",
		run(check) {
			const index = extractAssetSymbols([
				{ path: "assets/demo/font/icons.json", text: FONT_SHEET },
			]);
			check.equal(index.bitmapFonts.length, 1);
			const font = index.bitmapFonts[0];
			check.equal(font.resourceId, "demo:icons");
			check.equal(font.baseIdentifier, "DEMO_FONT_ICONS");
			check.equal(font.providers.length, 2);
			check.equal(font.codePointCount, 4);
			const sheet = font.providers[0];
			check.equal(sheet.file, "demo:font/ruby_sheet");
			check.equal(sheet.ascent, 8);
			check.equal(sheet.height, 9);
			check.equal(sheet.rows, 2);
			check.equal(sheet.columns, 2);
			check.deepEqual(
				sheet.codePoints.map((cell) => [
					cell.hex,
					cell.row,
					cell.column,
					cell.index,
				]),
				[
					["0041", 0, 0, 0],
					["0043", 1, 0, 2],
					["0044", 1, 1, 3],
				],
			);
			check.equal(sheet.codePoints[0].character, "A");
			check.equal(sheet.codePoints[0].identifier, "DEMO_FONT_ICONS_CP_0041");
			const grin = font.providers[1];
			check.equal(grin.ascent, null);
			check.equal(grin.height, null);
			check.equal(grin.codePoints.length, 1);
			check.equal(grin.codePoints[0].codePoint, 128_512);
			check.equal(grin.codePoints[0].hex, "1F600");
			check.equal(grin.codePoints[0].identifier, "DEMO_FONT_ICONS_CP_1F600");
			check.deepEqual(diagnosticCodes(index), []);
			check.equal(index.counts.fontCodePoints, 4);
		},
	},
	{
		name: "reports ragged rows, duplicate code points, and lone surrogates",
		run(check) {
			const text = JSON.stringify({
				providers: [
					{ type: "bitmap", file: "demo:font/a", chars: ["AB", "CDE"] },
					{ type: "bitmap", file: "demo:font/b", chars: ["XX"] },
					{ type: "bitmap", file: "demo:font/c", chars: [LONE_SURROGATE] },
					{ type: "bitmap", file: "demo:font/d", chars: "not-a-row-array" },
					{ type: "ttf", file: "demo:font/e" },
					{ file: "demo:font/f", chars: ["Z"] },
				],
			});
			const index = extractAssetSymbols([
				{ path: "assets/demo/font/broken.json", text },
			]);
			check.deepEqual(diagnosticCodes(index), [
				"CODEGEN_FONT_DUPLICATE_CODE_POINT",
				"CODEGEN_FONT_RAGGED_ROWS",
				"CODEGEN_INVALID_CODE_POINT",
				"CODEGEN_MISSING_FIELD",
				"CODEGEN_UNEXPECTED_TYPE",
			]);
			check.equal(index.diagnostics[0].severity, "warning");
			check.equal(index.diagnostics[2].severity, "error");
			check.equal(
				index.diagnostics[2].message.includes("U+D800"),
				true,
				"the surrogate is quoted by code point",
			);
			const font = index.bitmapFonts[0];
			check.equal(font.providers.length, 3);
			check.equal(font.codePointCount, 6);
			check.equal(font.providers[0].columns, 3);
			check.deepEqual(
				font.providers[0].codePoints.map((cell) => cell.index),
				[0, 1, 3, 4, 5],
			);
			check.deepEqual(
				font.providers[1].codePoints.map((cell) => cell.character),
				["X"],
				"the first cell of a repeated code point wins",
			);
			check.equal(font.providers[2].codePoints.length, 0);
		},
	},
	{
		name: "extracts sound events with subtitles and sound variants",
		run(check) {
			const index = extractAssetSymbols([
				{ path: "assets/demo/sounds.json", text: SOUNDS },
				{
					path: "assets/demo/extra.json",
					text: JSON.stringify({ orphan: { subtitle: "nope" } }),
				},
			]);
			check.equal(index.soundEvents.length, 1);
			const event = index.soundEvents[0];
			check.equal(event.resourceId, "demo:block.ruby.break");
			check.equal(event.baseIdentifier, "DEMO_SOUND_BLOCK_RUBY_BREAK");
			check.equal(event.subtitle, "subtitles.block.ruby.break");
			check.equal(event.soundCount, 2);
			check.deepEqual(event.sounds, [
				{
					name: "demo:block/ruby/break",
					type: null,
					volume: null,
					pitch: null,
					weight: null,
					stream: null,
				},
				{
					name: "demo:block/ruby/break_loud",
					type: "event",
					volume: 0.8,
					pitch: 1.25,
					weight: 3,
					stream: false,
				},
			]);
			check.equal(index.counts.soundEvents, 1);
		},
	},
	{
		name: "orders symbols, namespaces, and diagnostics deterministically",
		run(check) {
			const files: PackAssetFile[] = [
				{ path: "assets/demo/models/item/ruby.json", text: LEGACY_MODEL },
				{ path: "assets/demo/items/wand.json", text: SELECT_ITEM },
				{ path: "assets/demo/font/icons.json", text: FONT_SHEET },
				{ path: "assets/demo/sounds.json", text: SOUNDS },
				{ path: "assets/aether/items/pearl.json", text: RANGE_ITEM },
			];
			const forward = extractAssetSymbols(files);
			const reversed = extractAssetSymbols([...files].reverse());
			check.equal(
				JSON.stringify(reversed),
				JSON.stringify(forward),
				"the input order must not change the index",
			);
			check.deepEqual(forward.namespaces, ["aether", "demo"]);
			let previousRank = 0;
			for (const symbol of forward.symbols) {
				const rank = kindRank(symbol.kind);
				check.ok(
					rank >= previousRank,
					"symbols are grouped by kind in the documented order",
				);
				previousRank = rank;
			}
			let previousIdentifier = "";
			let previousKind: PackSymbolKind | null = null;
			for (const symbol of forward.symbols) {
				if (symbol.kind !== previousKind) {
					previousKind = symbol.kind;
					previousIdentifier = "";
				}
				check.ok(
					compareCodeUnits(previousIdentifier, symbol.identifier) < 0,
					"identifiers climb inside a kind",
				);
				previousIdentifier = symbol.identifier;
			}
			const diagnosticPaths = forward.diagnostics.map(
				(diagnostic) => diagnostic.filePath,
			);
			check.deepEqual(
				diagnosticPaths,
				[...diagnosticPaths].sort(compareCodeUnits),
				"diagnostics are ordered by file",
			);
			check.equal(forward.counts.files, 5);
			check.equal(forward.counts.symbols, forward.symbols.length);
		},
	},
	{
		name: "resolves identifier collisions inside one namespace",
		run(check) {
			const index = extractAssetSymbols([
				{
					path: "assets/demo/models/item/foo_bar.json",
					text: modelWithValue(1, "demo:item/foo_bar"),
				},
				{
					path: "assets/demo/models/item/foo/bar.json",
					text: modelWithValue(1, "demo:item/foo_bar"),
				},
			]);
			check.equal(index.counts.collisions, 1);
			const collision = index.collisions[0];
			check.equal(collision.identifier, "DEMO_CMD_ITEM_FOO_BAR_1");
			check.equal(collision.filePath, "assets/demo/models/item/foo/bar.json");
			check.equal(collision.candidates.length, 2);
			check.deepEqual(
				collision.candidates.map((candidate) => [
					candidate.sourcePath,
					candidate.identifier,
				]),
				[
					["assets/demo/models/item/foo/bar.json", "DEMO_CMD_ITEM_FOO_BAR_1"],
					["assets/demo/models/item/foo_bar.json", "DEMO_CMD_ITEM_FOO_BAR_1_2"],
				],
			);
			check.deepEqual(
				index.customModelData.map((symbol) => symbol.identifier),
				["DEMO_CMD_ITEM_FOO_BAR_1", "DEMO_CMD_ITEM_FOO_BAR_1_2"],
			);
			check.deepEqual(diagnosticCodes(index), ["CODEGEN_IDENTIFIER_COLLISION"]);
			check.equal(index.diagnostics[0].severity, "warning");
			check.equal(
				index.diagnostics[0].filePath,
				"assets/demo/models/item/foo/bar.json",
			);
			check.equal(index.counts.warnings, 1);
		},
	},
	{
		name: "resolves identifier collisions across namespaces",
		run(check) {
			const text = JSON.stringify({ bell: { sounds: ["demo:bell"] } });
			const index = extractAssetSymbols([
				{ path: "assets/my_pack/sounds.json", text },
				{ path: "assets/my-pack/sounds.json", text },
			]);
			check.deepEqual(index.namespaces, ["my-pack", "my_pack"]);
			check.equal(index.counts.collisions, 1);
			check.equal(index.collisions[0].identifier, "MY_PACK_SOUND_BELL");
			check.deepEqual(
				index.soundEvents.map((symbol) => [
					symbol.namespace,
					symbol.baseIdentifier,
					symbol.identifier,
				]),
				[
					["my-pack", "MY_PACK_SOUND_BELL", "MY_PACK_SOUND_BELL"],
					["my_pack", "MY_PACK_SOUND_BELL", "MY_PACK_SOUND_BELL_2"],
				],
			);
			check.deepEqual(diagnosticCodes(index), ["CODEGEN_IDENTIFIER_COLLISION"]);
		},
	},
	{
		name: "reports invalid JSON and non-object roots instead of dropping the file",
		run(check) {
			const index = extractAssetSymbols([
				{
					path: "assets/demo/models/item/broken.json",
					text: '{ "overrides": [ }',
				},
				{ path: "assets/demo/sounds.json", text: "[]" },
			]);
			check.deepEqual(diagnosticCodes(index), [
				"CODEGEN_INVALID_JSON",
				"CODEGEN_UNEXPECTED_TYPE",
			]);
			check.equal(
				index.diagnostics[0].filePath,
				"assets/demo/models/item/broken.json",
			);
			check.equal(index.diagnostics[0].pointer, "$");
			check.equal(index.diagnostics[0].symbolKind, "custom-model-data");
			check.equal(index.diagnostics[1].filePath, "assets/demo/sounds.json");
			check.equal(index.diagnostics[1].symbolKind, "sound-event");
			check.equal(index.counts.files, 2);
			check.equal(index.counts.symbols, 0);
			check.equal(index.counts.errors, 2);
		},
	},
	{
		name: "reports unexpected field types with a JSON pointer",
		run(check) {
			const index = extractAssetSymbols([
				{
					path: "assets/demo/models/item/bad.json",
					text: JSON.stringify({ overrides: { custom_model_data: 1 } }),
				},
				{
					path: "assets/demo/items/bad.json",
					text: JSON.stringify({
						model: {
							type: "minecraft:range_dispatch",
							property: "minecraft:custom_model_data",
							entries: [{ threshold: "high", model: "demo:item/x" }, 5],
						},
					}),
				},
				{
					path: "assets/demo/font/bad.json",
					text: JSON.stringify({ providers: {} }),
				},
			]);
			check.deepEqual(diagnosticCodes(index), [
				"CODEGEN_UNEXPECTED_TYPE",
				"CODEGEN_INVALID_VALUE",
				"CODEGEN_UNEXPECTED_TYPE",
				"CODEGEN_UNEXPECTED_TYPE",
			]);
			check.equal(index.diagnostics[0].pointer, "$.providers");
			check.equal(index.diagnostics[1].pointer, "$.model.entries[0].threshold");
			check.equal(index.diagnostics[2].pointer, "$.model.entries[1]");
			check.equal(index.diagnostics[3].pointer, "$.overrides");
			check.equal(index.counts.customModelData, 0);
			// The item model still names the model its entry pointed at.
			check.deepEqual(index.itemModels[0].modelReferences, ["demo:item/x"]);
			check.equal(index.bitmapFonts.length, 1);
			check.equal(index.bitmapFonts[0].providers.length, 0);
		},
	},
	{
		name: "reports an invalid namespace once per pack",
		run(check) {
			const index = extractAssetSymbols([
				{
					path: "assets/Demo_Pack/sounds.json",
					text: JSON.stringify({ bell: { sounds: ["demo:bell"] } }),
				},
				{ path: "assets/Demo_Pack/models/item/x.json", text: "{}" },
			]);
			check.deepEqual(diagnosticCodes(index), ["CODEGEN_INVALID_NAMESPACE"]);
			check.equal(index.diagnostics[0].severity, "warning");
			check.equal(
				index.diagnostics[0].filePath,
				"assets/Demo_Pack/models/item/x.json",
				"the finding sits on the first file of the namespace",
			);
			check.equal(index.diagnostics[0].symbolKind, "custom-model-data");
			check.deepEqual(index.namespaces, ["Demo_Pack"]);
			check.equal(index.counts.files, 2);
		},
	},
	{
		name: "normalizes identifier segments and orders strings by code unit",
		run(check) {
			check.equal(identifierSegment("item/foo-bar"), "ITEM_FOO_BAR");
			check.equal(identifierSegment("my-pack"), "MY_PACK");
			check.equal(identifierSegment("camelCase"), "CAMEL_CASE");
			check.equal(assembleIdentifier([]), "X");
			check.equal(assembleIdentifier(["1st", "place"]), "_1ST_PLACE");
			check.equal(
				assembleIdentifier(["demo", "CMD", "item", "foo", "1"]),
				"DEMO_CMD_ITEM_FOO_1",
			);
			check.equal(numberToken(-2), "M2");
			check.equal(numberToken(2.5), "2_5");
			check.equal(compareCodeUnits("a", "B"), 1);
			check.equal(compareCodeUnits("a", "a"), 0);
			check.equal(compareFields(["a"], ["a", "b"]), -1);
			check.equal(compareFields(["b"], ["a", "z"]), 1);
		},
	},
	{
		name: "reads a pack directory and extracts its symbols",
		async run(check) {
			await withTempPack(async (root) => {
				await writeAsset(
					root,
					"assets/demo/models/item/ruby.json",
					LEGACY_MODEL,
				);
				await writeAsset(root, "assets/demo/items/ruby.json", RANGE_ITEM);
				await writeAsset(root, "assets/demo/font/icons.json", FONT_SHEET);
				await writeAsset(root, "assets/demo/sounds.json", SOUNDS);
				await writeAsset(
					root,
					"assets/demo/textures/item/ruby.png",
					"not-json",
				);
				await writeAsset(root, "README.md", "not an asset");
				const read = await readPackAssetFiles(root);
				check.deepEqual(
					read.files.map((file) => file.path),
					[
						"assets/demo/font/icons.json",
						"assets/demo/items/ruby.json",
						"assets/demo/models/item/ruby.json",
						"assets/demo/sounds.json",
					],
					"only the four asset clauses are read, in byte order",
				);
				check.deepEqual(read.diagnostics, []);
				const index = await extractPackAssetSymbols(root);
				check.deepEqual(index.namespaces, ["demo"]);
				check.equal(index.counts.files, 4);
				check.equal(index.counts.customModelData, 3);
				check.equal(index.counts.itemModels, 1);
				check.equal(index.counts.bitmapFonts, 1);
				check.equal(index.counts.soundEvents, 1);
				check.equal(index.counts.errors, 1);
				check.equal(index.counts.warnings, 0);
			});
		},
	},
	{
		name: "skips symlinks with a diagnostic",
		async run(check) {
			await withTempPack(async (root) => {
				const target = await writeAsset(
					root,
					"assets/demo/models/item/ruby.json",
					LEGACY_MODEL,
				);
				await symlink(
					target,
					join(root, "assets", "demo", "models", "item", "link.json"),
				);
				const read = await readPackAssetFiles(root);
				check.deepEqual(
					read.files.map((file) => file.path),
					["assets/demo/models/item/ruby.json"],
				);
				check.deepEqual(
					read.diagnostics.map((diagnostic) => [
						diagnostic.code,
						diagnostic.severity,
						diagnostic.filePath,
					]),
					[
						[
							"CODEGEN_SYMLINK_SKIPPED",
							"warning",
							"assets/demo/models/item/link.json",
						],
					],
				);
				const index = await extractPackAssetSymbols(root);
				check.equal(index.counts.customModelData, 1);
				check.equal(index.counts.errors, 1);
				check.equal(index.counts.warnings, 1);
				check.deepEqual(diagnosticCodes(index), [
					"CODEGEN_SYMLINK_SKIPPED",
					"CODEGEN_MISSING_FIELD",
				]);
			});
		},
	},
	{
		name: "reports a pack root without an assets directory",
		async run(check) {
			await withTempPack(async (root) => {
				await writeAsset(root, "pack.mcmeta", "{}");
				const read = await readPackAssetFiles(root);
				check.deepEqual(read.files, []);
				check.deepEqual(
					read.diagnostics.map((diagnostic) => [
						diagnostic.code,
						diagnostic.severity,
						diagnostic.filePath,
					]),
					[["CODEGEN_READ_FAILED", "error", "assets"]],
				);
				const index = await extractPackAssetSymbols(root);
				check.equal(index.counts.files, 0);
				check.equal(index.counts.errors, 1);
				check.deepEqual(index.symbols, []);
			});
		},
	},
];
