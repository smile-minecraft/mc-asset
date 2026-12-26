/**
 * The language-neutral constant model every emitter renders.
 *
 * One pass over the symbol index turns the four asset clauses into four
 * ordered blocks of constants: CustomModelData values and case labels, item
 * model resource locations, bitmap font ids with their glyph code points, and
 * sound event keys. Nothing here spells a type or a literal in a target
 * language; the only target-specific step is the identifier escaping, because
 * a reserved word is a property of the language and not of the pack.
 */

import { createIdentifierAllocator } from "./emit-identifier.ts";
import {
	codePointLabel,
	commentText,
	decimalText,
	fitsInt32,
} from "./emit-text.ts";
import type { CodegenTarget } from "./emit-types.ts";
import { compareCodeUnits } from "./order.ts";
import type {
	BitmapFontCodePoint,
	BitmapFontSymbol,
	CustomModelDataSymbol,
	ItemModelSymbol,
	PackAssetSymbolIndex,
	SoundEventSymbol,
} from "./types.ts";

/** The value one constant holds. */
export type EmitValue =
	/** A whole number that fits a signed 32-bit integer. */
	| { readonly kind: "int"; readonly value: number }
	/** A glyph code point, rendered as a hex number. */
	| { readonly kind: "codePoint"; readonly codePoint: number }
	/** A fractional number, rendered as a float. */
	| { readonly kind: "float"; readonly value: number }
	/** A text value. */
	| { readonly kind: "string"; readonly value: string };

/** One constant of one block. */
export interface EmitConstant {
	/** The identifier the target accepts, unique inside its block. */
	readonly identifier: string;
	readonly value: EmitValue;
	/** One-line note written above the constant, or null for none. */
	readonly comment: string | null;
}

/** Which of the four blocks a constant belongs to. */
export type EmitSectionId =
	| "customModelData"
	| "itemModels"
	| "bitmapFonts"
	| "soundEvents";

/**
 * Nested type name each block renders as in Java and in Kotlin. Both targets
 * declare these inside the outer type, so the outer name shares their scope
 * and a caller that names one of them reads this map to disambiguate.
 */
export const SECTION_TYPE_NAMES: Readonly<Record<EmitSectionId, string>> = {
	customModelData: "CustomModelData",
	itemModels: "ItemModels",
	bitmapFonts: "BitmapFonts",
	soundEvents: "SoundEvents",
};

/** One block of constants, in emission order. */
export interface EmitSection {
	readonly id: EmitSectionId;
	readonly constants: readonly EmitConstant[];
}

/** How many constants of each kind a build declared. */
export interface EmitCounts {
	readonly constants: number;
	readonly customModelData: number;
	readonly customModelDataLabels: number;
	readonly itemModels: number;
	readonly bitmapFonts: number;
	readonly fontCodePoints: number;
	readonly fontCodePointTexts: number;
	readonly soundEvents: number;
}

/** The four blocks and their counts. */
export interface EmitBuild {
	readonly sections: readonly EmitSection[];
	readonly counts: EmitCounts;
}

/** The four blocks, always in this order, even when one of them is empty. */
const SECTION_ORDER: ReadonlyArray<EmitSectionId> = [
	"customModelData",
	"itemModels",
	"bitmapFonts",
	"soundEvents",
];

interface SortableSymbol {
	readonly identifier: string;
	readonly namespace: string;
	readonly resourceId: string;
	readonly sourcePath: string;
}

/**
 * Order symbols by identifier, then by the fields that identify the symbol, so
 * that a hand-built index with duplicate identifiers still emits the same
 * bytes as an index the extractor produced.
 */
function sortSymbols<T extends SortableSymbol>(
	symbols: readonly T[],
): ReadonlyArray<T> {
	return [...symbols].sort(
		(left, right) =>
			compareCodeUnits(left.identifier, right.identifier) ||
			compareCodeUnits(left.namespace, right.namespace) ||
			compareCodeUnits(left.resourceId, right.resourceId) ||
			compareCodeUnits(left.sourcePath, right.sourcePath),
	);
}

/** The one character a glyph cell stands for. */
function glyphCharacter(cell: BitmapFontCodePoint): string {
	const codePoint = cell.codePoint;
	const isScalar =
		codePoint >= 0 &&
		codePoint <= 0x10ffff &&
		!(codePoint >= 0xd800 && codePoint <= 0xdfff);
	return isScalar ? String.fromCodePoint(codePoint) : cell.character;
}

/** The note a CustomModelData constant carries: the value and its model. */
function branchComment(label: string, targetModel: string | null): string {
	const model = targetModel === null ? "" : ` -> ${commentText(targetModel)}`;
	return `${label}${model}`;
}

function buildCustomModelData(
	symbols: readonly CustomModelDataSymbol[],
	target: CodegenTarget,
): { constants: EmitConstant[]; values: number; labels: number } {
	const allocator = createIdentifierAllocator(target);
	const constants: EmitConstant[] = [];
	let values = 0;
	let labels = 0;
	for (const symbol of sortSymbols(symbols)) {
		let emittedValue = false;
		const value = symbol.value;
		if (value !== null && Number.isFinite(value)) {
			constants.push({
				identifier: allocator.allocate(symbol.identifier),
				value: fitsInt32(value)
					? { kind: "int", value }
					: { kind: "float", value },
				comment: branchComment(
					`custom_model_data ${decimalText(value)}`,
					symbol.targetModel,
				),
			});
			values += 1;
			emittedValue = true;
		}
		if (symbol.label !== null) {
			// A branch carries a value or a label, never both; a hand-built
			// index that sets both still gets two distinct constants.
			constants.push({
				identifier: allocator.allocate(
					emittedValue ? `${symbol.identifier}_LABEL` : symbol.identifier,
				),
				value: { kind: "string", value: symbol.label },
				comment: branchComment(
					`custom_model_data label "${commentText(symbol.label)}"`,
					symbol.targetModel,
				),
			});
			labels += 1;
		}
	}
	return { constants, values, labels };
}

function buildItemModels(
	symbols: readonly ItemModelSymbol[],
	target: CodegenTarget,
): EmitConstant[] {
	const allocator = createIdentifierAllocator(target);
	return sortSymbols(symbols).map((symbol) => ({
		identifier: allocator.allocate(symbol.identifier),
		value: { kind: "string", value: symbol.resourceId },
		comment: null,
	}));
}

function buildBitmapFonts(
	symbols: readonly BitmapFontSymbol[],
	target: CodegenTarget,
): {
	constants: EmitConstant[];
	fonts: number;
	codePoints: number;
	texts: number;
} {
	const allocator = createIdentifierAllocator(target);
	const constants: EmitConstant[] = [];
	let fonts = 0;
	let codePoints = 0;
	let texts = 0;
	for (const font of sortSymbols(symbols)) {
		constants.push({
			identifier: allocator.allocate(font.identifier),
			value: { kind: "string", value: font.resourceId },
			comment: null,
		});
		fonts += 1;
		for (const provider of font.providers) {
			for (const cell of provider.codePoints) {
				// A glyph is emitted twice on purpose: the number a component
				// compares against, and the one-character text it renders.
				constants.push({
					identifier: allocator.allocate(cell.identifier),
					value: { kind: "codePoint", codePoint: cell.codePoint },
					comment: codePointLabel(cell.codePoint),
				});
				codePoints += 1;
				constants.push({
					identifier: allocator.allocate(`${cell.identifier}_TEXT`),
					value: { kind: "string", value: glyphCharacter(cell) },
					comment: null,
				});
				texts += 1;
			}
		}
	}
	return { constants, fonts, codePoints, texts };
}

function buildSoundEvents(
	symbols: readonly SoundEventSymbol[],
	target: CodegenTarget,
): EmitConstant[] {
	const allocator = createIdentifierAllocator(target);
	return sortSymbols(symbols).map((symbol) => ({
		identifier: allocator.allocate(symbol.identifier),
		value: { kind: "string", value: symbol.resourceId },
		comment: null,
	}));
}

/** Build the four blocks of constants one target will render. */
export function buildEmitSections(
	index: PackAssetSymbolIndex,
	target: CodegenTarget,
): EmitBuild {
	const customModelData = buildCustomModelData(index.customModelData, target);
	const itemModels = buildItemModels(index.itemModels, target);
	const bitmapFonts = buildBitmapFonts(index.bitmapFonts, target);
	const soundEvents = buildSoundEvents(index.soundEvents, target);
	const blocks: Record<EmitSectionId, readonly EmitConstant[]> = {
		customModelData: customModelData.constants,
		itemModels,
		bitmapFonts: bitmapFonts.constants,
		soundEvents,
	};
	const sections = SECTION_ORDER.map((id) => ({
		id,
		constants: blocks[id],
	}));
	const total = SECTION_ORDER.reduce((sum, id) => sum + blocks[id].length, 0);
	return {
		sections,
		counts: {
			constants: total,
			customModelData: customModelData.values,
			customModelDataLabels: customModelData.labels,
			itemModels: itemModels.length,
			bitmapFonts: bitmapFonts.fonts,
			fontCodePoints: bitmapFonts.codePoints,
			fontCodePointTexts: bitmapFonts.texts,
			soundEvents: soundEvents.length,
		},
	};
}
