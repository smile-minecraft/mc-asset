import {
	PACK_MINECRAFT_NAMESPACE,
	PACK_NAMESPACE_PATTERN,
} from "../pack/types.ts";
import {
	assembleIdentifier,
	type IdentifierClaim,
	identifierSegment,
	numberToken,
	resolveIdentifiers,
} from "./identifier.ts";
import { compareCodeUnits, compareFields } from "./order.ts";
import {
	type BitmapFontCodePoint,
	type BitmapFontProvider,
	type BitmapFontSymbol,
	type CustomModelDataSourceFormat,
	type CustomModelDataSymbol,
	type ItemModelSymbol,
	PACK_SYMBOL_KIND_ORDER,
	type PackAssetFile,
	type PackAssetSymbolIndex,
	type PackSymbol,
	type PackSymbolCounts,
	type PackSymbolKind,
	type SoundEventSoundEntry,
	type SoundEventSymbol,
	type SymbolDiagnostic,
	type SymbolDiagnosticCode,
	type SymbolDiagnosticSeverity,
} from "./types.ts";

/**
 * Deterministic extraction of resource-pack asset symbols.
 *
 * The pure half takes a list of asset files; the async half `readPackAssetFiles`
 * walks a pack root and feeds it. Four kinds of asset are read:
 *
 * - CustomModelData: `overrides[].predicate.custom_model_data` on the legacy
 *   `models/<path>.json` shape, and `custom_model_data` dispatch branches on
 *   the 1.21.4+ `items/<path>.json` shape.
 * - Item models: the item definition id `<namespace>:<path>` of every
 *   `items/<path>.json`, with the models it references.
 * - Bitmap fonts: `font/<path>.json` providers of type `bitmap`, with every
 *   non `\u0000` glyph cell and its sheet index.
 * - Sound events: every key of `sounds.json`.
 *
 * Nothing is silently dropped: malformed JSON, a field of the wrong type, a
 * broken code point, or two assets that normalize to one identifier each
 * come back as a structured diagnostic.
 */

/** Directory clauses below `assets/<namespace>/` the extractor reads. */
const MODELS_DIRECTORY = "models";
const ITEMS_DIRECTORY = "items";
const FONT_DIRECTORY = "font";
const SOUNDS_FILE_NAME = "sounds.json";

/** The dispatch property both CustomModelData shapes are keyed on. */
const CUSTOM_MODEL_DATA_PROPERTY = "custom_model_data";

/** `\u0000` is an empty glyph cell, not a symbol. */
const EMPTY_GLYPH_CODE_POINT = 0;

/** A lone surrogate is not a code point. */
const SURROGATE_FIRST = 0xd800;
const SURROGATE_LAST = 0xdfff;

/** Code points are written with at least four hex digits in identifiers. */
const MIN_HEX_DIGITS = 4;

/** `namespace:path`, the shape of every resource location in a pack. */
const RESOURCE_LOCATION_PATTERN = /^[a-z0-9_.-]+:[a-z0-9_./-]+$/;

/** Shortest string a diagnostic quotes back before it only counts length. */
const QUOTED_VALUE_LIMIT = 40;

type JsonRecord = Record<string, unknown>;

/** Drafts are mutable so collision resolution can fill in the identifier. */
type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/** Which clause of `assets/<namespace>/` a file came from. */
export type AssetDirectory = "models" | "items" | "font" | "sounds";

/** What a pack asset path maps to, or why it is not an asset of ours. */
export interface AssetPathClassification {
	readonly directory: AssetDirectory;
	readonly namespace: string;
	/** Path below `assets/<namespace>/`, POSIX separated. */
	readonly relativePath: string;
	/** Path below the directory clause, without the `.json` suffix. */
	readonly resourcePath: string;
}

/**
 * Classify one pack-relative path. Anything that is not one of the four asset
 * clauses returns `null` and is ignored by the extractor.
 */
export function classifyAssetPath(
	path: string,
): AssetPathClassification | null {
	const normalized = path.replace(/\\/g, "/").replace(/^\.\//, "");
	const segments = normalized
		.split("/")
		.filter((segment) => segment.length > 0);
	if (segments.length < 3 || segments[0] !== "assets") {
		return null;
	}
	const namespace = segments[1];
	const rest = segments.slice(2);
	const relativePath = rest.join("/");
	if (rest.length === 1 && relativePath === SOUNDS_FILE_NAME) {
		return {
			directory: "sounds",
			namespace,
			relativePath,
			resourcePath: "sounds",
		};
	}
	if (!normalized.endsWith(".json") || rest.length < 2) {
		return null;
	}
	const directory = rest[0];
	if (
		directory !== MODELS_DIRECTORY &&
		directory !== ITEMS_DIRECTORY &&
		directory !== FONT_DIRECTORY
	) {
		return null;
	}
	const resourcePath = rest
		.slice(1)
		.join("/")
		.replace(/\.json$/, "");
	return { directory, namespace, relativePath, resourcePath };
}

/** The symbol kind a directory clause is scanned for. */
function kindOfDirectory(directory: AssetDirectory): PackSymbolKind {
	switch (directory) {
		case "models":
			return "custom-model-data";
		case "items":
			return "item-model";
		case "font":
			return "bitmap-font";
		case "sounds":
			return "sound-event";
	}
}

/** A resource location without a namespace means the vanilla namespace. */
function qualifyResourceLocation(value: string): string {
	return value.includes(":") ? value : `${PACK_MINECRAFT_NAMESPACE}:${value}`;
}

/** Drop the leading `namespace:` of a resource location, when there is one. */
function stripNamespace(value: string): string {
	const colon = value.indexOf(":");
	return colon < 0 ? value : value.slice(colon + 1);
}

/** Identifier parts of a resource path: `item/foo` -> `["item", "foo"]`. */
function identifierParts(path: string): string[] {
	return path.split("/").filter((segment) => segment.length > 0);
}

/** Upper case hex of a code point, padded to at least four digits. */
function codePointHex(codePoint: number): string {
	return codePoint.toString(16).toUpperCase().padStart(MIN_HEX_DIGITS, "0");
}

/** Code unit a UTF-8 byte order mark leaves at the head of a decoded file. */
const BYTE_ORDER_MARK = 0xfeff;

/** Drop a leading byte order mark; some editors write one into pack JSON. */
function stripByteOrderMark(text: string): string {
	return text.charCodeAt(0) === BYTE_ORDER_MARK ? text.slice(1) : text;
}

function isRecord(value: unknown): value is JsonRecord {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value);
}

/** Type of a rejected value, quoting short strings so a message reads well. */
function describeValue(value: unknown): string {
	if (value === null) {
		return "null";
	}
	if (Array.isArray(value)) {
		return "array";
	}
	if (typeof value === "string") {
		return value.length <= QUOTED_VALUE_LIMIT
			? `string "${value}"`
			: `string of ${value.length} characters`;
	}
	return typeof value;
}

function describeError(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

interface DiagnosticSite {
	readonly filePath: string;
	readonly pointer?: string | undefined;
	readonly symbolKind?: PackSymbolKind | undefined;
}

interface ExtractionContext {
	readonly diagnostics: SymbolDiagnostic[];
	readonly claims: IdentifierClaim[];
}

function report(
	context: ExtractionContext,
	severity: SymbolDiagnosticSeverity,
	code: SymbolDiagnosticCode,
	site: DiagnosticSite,
	message: string,
): void {
	context.diagnostics.push({
		code,
		severity,
		filePath: site.filePath,
		pointer: site.pointer,
		symbolKind: site.symbolKind,
		message,
	});
}

/** Read an optional finite number field, reporting a wrong type. */
function optionalNumber(
	value: unknown,
	pointer: string,
	site: DiagnosticSite,
	context: ExtractionContext,
): number | null {
	if (value === undefined) {
		return null;
	}
	if (isFiniteNumber(value)) {
		return value;
	}
	report(
		context,
		"error",
		"CODEGEN_UNEXPECTED_TYPE",
		{ ...site, pointer },
		`expected a finite number; got ${describeValue(value)}.`,
	);
	return null;
}

/** Qualify a model reference and flag one that is not a resource location. */
function readModelReference(
	value: string,
	pointer: string,
	site: DiagnosticSite,
	context: ExtractionContext,
): string {
	const qualified = qualifyResourceLocation(value);
	if (!RESOURCE_LOCATION_PATTERN.test(qualified)) {
		report(
			context,
			"warning",
			"CODEGEN_INVALID_RESOURCE_LOCATION",
			{ ...site, pointer },
			`"${value}" is not a valid resource location; kept as written.`,
		);
	}
	return qualified;
}

/** Parse one asset file, reporting invalid JSON and non-object roots. */
function readDocument(
	file: PackAssetFile,
	directory: AssetDirectory,
	context: ExtractionContext,
): JsonRecord | undefined {
	const site: DiagnosticSite = {
		filePath: file.path,
		symbolKind: kindOfDirectory(directory),
	};
	let parsed: unknown;
	try {
		parsed = JSON.parse(stripByteOrderMark(file.text));
	} catch (error) {
		report(
			context,
			"error",
			"CODEGEN_INVALID_JSON",
			{ ...site, pointer: "$" },
			`not valid JSON (${describeError(error)}).`,
		);
		return undefined;
	}
	if (!isRecord(parsed)) {
		report(
			context,
			"error",
			"CODEGEN_UNEXPECTED_TYPE",
			{ ...site, pointer: "$" },
			`document root must be a JSON object; got ${describeValue(parsed)}.`,
		);
		return undefined;
	}
	return parsed;
}

/**
 * Legacy CustomModelData: `overrides[].predicate.custom_model_data` of a
 * client model. An override whose predicate is another property is valid but
 * out of scope, so it is passed over without a finding.
 */
function extractLegacyModel(
	filePath: string,
	classification: AssetPathClassification,
	document: JsonRecord,
	context: ExtractionContext,
	out: Mutable<CustomModelDataSymbol>[],
): void {
	const namespace = classification.namespace;
	const resourceId = `${namespace}:${classification.resourcePath}`;
	const site: DiagnosticSite = { filePath, symbolKind: "custom-model-data" };
	const overrides = document.overrides;
	if (overrides === undefined) {
		return;
	}
	if (!Array.isArray(overrides)) {
		report(
			context,
			"error",
			"CODEGEN_UNEXPECTED_TYPE",
			{ ...site, pointer: "$.overrides" },
			`"overrides" must be an array; got ${describeValue(overrides)}.`,
		);
		return;
	}
	const hostParts = identifierParts(classification.resourcePath);
	for (let index = 0; index < overrides.length; index += 1) {
		const pointer = `$.overrides[${index}]`;
		const override = overrides[index];
		if (!isRecord(override)) {
			report(
				context,
				"error",
				"CODEGEN_UNEXPECTED_TYPE",
				{ ...site, pointer },
				`override entry must be a JSON object; got ${describeValue(override)}.`,
			);
			continue;
		}
		const predicate = override.predicate;
		if (predicate === undefined) {
			continue;
		}
		if (!isRecord(predicate)) {
			report(
				context,
				"error",
				"CODEGEN_UNEXPECTED_TYPE",
				{ ...site, pointer: `${pointer}.predicate` },
				`"predicate" must be a JSON object; got ${describeValue(predicate)}.`,
			);
			continue;
		}
		const value = predicate[CUSTOM_MODEL_DATA_PROPERTY];
		if (value === undefined) {
			continue;
		}
		if (!isFiniteNumber(value)) {
			report(
				context,
				"error",
				"CODEGEN_INVALID_VALUE",
				{
					...site,
					pointer: `${pointer}.predicate.${CUSTOM_MODEL_DATA_PROPERTY}`,
				},
				`"custom_model_data" predicate must be a finite number; got ${describeValue(value)}.`,
			);
			continue;
		}
		const modelValue = override.model;
		if (typeof modelValue !== "string" || modelValue.length === 0) {
			report(
				context,
				"error",
				modelValue === undefined
					? "CODEGEN_MISSING_FIELD"
					: "CODEGEN_UNEXPECTED_TYPE",
				{ ...site, pointer: `${pointer}.model` },
				`custom_model_data override must name a "model"; got ${describeValue(modelValue)}.`,
			);
			continue;
		}
		const targetModel = readModelReference(
			modelValue,
			`${pointer}.model`,
			site,
			context,
		);
		const baseIdentifier = assembleIdentifier([
			namespace,
			"CMD",
			...hostParts,
			numberToken(value),
		]);
		const draft: Mutable<CustomModelDataSymbol> = {
			kind: "custom-model-data",
			namespace,
			sourcePath: filePath,
			resourceId,
			baseIdentifier,
			identifier: "",
			sourceFormat: "model-overrides",
			value,
			label: null,
			targetModel,
		};
		out.push(draft);
		context.claims.push({
			target: draft,
			baseIdentifier,
			symbolKind: "custom-model-data",
			namespace,
			sourcePath: filePath,
			resourceId,
		});
	}
}

/**
 * Modern item model definitions: `items/<path>.json` files. The item model id
 * resource id of the file itself; every dispatch branch keyed on
 * `custom_model_data` becomes a CustomModelData symbol, and every model
 * resource location the tree names is collected as a reference.
 */
function extractItemModel(
	filePath: string,
	classification: AssetPathClassification,
	document: JsonRecord,
	context: ExtractionContext,
	itemModels: Mutable<ItemModelSymbol>[],
	customModelData: Mutable<CustomModelDataSymbol>[],
): void {
	const namespace = classification.namespace;
	const resourceId = `${namespace}:${classification.resourcePath}`;
	const itemSite: DiagnosticSite = { filePath, symbolKind: "item-model" };
	const branchSite: DiagnosticSite = {
		filePath,
		symbolKind: "custom-model-data",
	};
	const itemParts = identifierParts(classification.resourcePath);
	const references = new Set<string>();
	let branchCount = 0;

	const readNodeModel = (value: string, pointer: string): string =>
		readModelReference(value, pointer, itemSite, context);

	const branchTarget = (value: unknown, pointer: string): string | null => {
		if (value === undefined) {
			return null;
		}
		if (typeof value === "string" && value.length > 0) {
			return readNodeModel(value, pointer);
		}
		if (isRecord(value)) {
			const nested = value.model;
			return typeof nested === "string" && nested.length > 0
				? readNodeModel(nested, `${pointer}.model`)
				: null;
		}
		report(
			context,
			"error",
			"CODEGEN_UNEXPECTED_TYPE",
			{ ...branchSite, pointer },
			`branch model must be a resource location, a nested node, or absent; got ${describeValue(value)}.`,
		);
		return null;
	};

	const recordBranch = (
		sourceFormat: CustomModelDataSourceFormat,
		value: number | null,
		label: string | null,
		targetModel: string | null,
	): void => {
		const qualifier =
			value !== null
				? [numberToken(value)]
				: ["LABEL", identifierSegment(label ?? "")];
		const baseIdentifier = assembleIdentifier([
			namespace,
			"CMD",
			...itemParts,
			...qualifier,
		]);
		const draft: Mutable<CustomModelDataSymbol> = {
			kind: "custom-model-data",
			namespace,
			sourcePath: filePath,
			resourceId,
			baseIdentifier,
			identifier: "",
			sourceFormat,
			value,
			label,
			targetModel,
		};
		customModelData.push(draft);
		branchCount += 1;
		context.claims.push({
			target: draft,
			baseIdentifier,
			symbolKind: "custom-model-data",
			namespace,
			sourcePath: filePath,
			resourceId,
		});
	};

	const extractEntries = (value: unknown, pointer: string): void => {
		if (!Array.isArray(value)) {
			report(
				context,
				"error",
				"CODEGEN_UNEXPECTED_TYPE",
				{ ...branchSite, pointer },
				`"entries" must be an array; got ${describeValue(value)}.`,
			);
			return;
		}
		for (let index = 0; index < value.length; index += 1) {
			const entryPointer = `${pointer}[${index}]`;
			const entry = value[index];
			if (!isRecord(entry)) {
				report(
					context,
					"error",
					"CODEGEN_UNEXPECTED_TYPE",
					{ ...branchSite, pointer: entryPointer },
					`"range_dispatch" entry must be a JSON object; got ${describeValue(entry)}.`,
				);
				continue;
			}
			const threshold = entry.threshold;
			if (!isFiniteNumber(threshold)) {
				report(
					context,
					"error",
					"CODEGEN_INVALID_VALUE",
					{ ...branchSite, pointer: `${entryPointer}.threshold` },
					`"threshold" must be a finite number; got ${describeValue(threshold)}.`,
				);
				continue;
			}
			recordBranch(
				"item-range-dispatch",
				threshold,
				null,
				branchTarget(entry.model, `${entryPointer}.model`),
			);
		}
	};

	const extractCases = (value: unknown, pointer: string): void => {
		if (!Array.isArray(value)) {
			report(
				context,
				"error",
				"CODEGEN_UNEXPECTED_TYPE",
				{ ...branchSite, pointer },
				`"cases" must be an array; got ${describeValue(value)}.`,
			);
			return;
		}
		for (let index = 0; index < value.length; index += 1) {
			const casePointer = `${pointer}[${index}]`;
			const caseEntry = value[index];
			if (!isRecord(caseEntry)) {
				report(
					context,
					"error",
					"CODEGEN_UNEXPECTED_TYPE",
					{ ...branchSite, pointer: casePointer },
					`"select" case must be a JSON object; got ${describeValue(caseEntry)}.`,
				);
				continue;
			}
			const when = caseEntry.when;
			const targetModel = branchTarget(caseEntry.model, `${casePointer}.model`);
			if (typeof when === "string" && when.length > 0) {
				recordBranch("item-select", null, when, targetModel);
				continue;
			}
			if (isFiniteNumber(when)) {
				recordBranch("item-select", when, null, targetModel);
				continue;
			}
			report(
				context,
				"error",
				"CODEGEN_INVALID_VALUE",
				{ ...branchSite, pointer: `${casePointer}.when` },
				`"when" must be a string or a finite number; got ${describeValue(when)}.`,
			);
		}
	};

	const recordNode = (node: JsonRecord, pointer: string): void => {
		if (node.type !== undefined && typeof node.type !== "string") {
			report(
				context,
				"error",
				"CODEGEN_UNEXPECTED_TYPE",
				{ ...itemSite, pointer: `${pointer}.type` },
				`node type must be a string; got ${describeValue(node.type)}.`,
			);
		}
		if (typeof node.model === "string" && node.model.length > 0) {
			references.add(readNodeModel(node.model, `${pointer}.model`));
		} else if (node.model !== undefined && !isRecord(node.model)) {
			report(
				context,
				"error",
				"CODEGEN_UNEXPECTED_TYPE",
				{ ...itemSite, pointer: `${pointer}.model` },
				`model must be a resource location string or a nested node; got ${describeValue(node.model)}.`,
			);
		}
		if (node.property === undefined) {
			return;
		}
		if (typeof node.property !== "string") {
			report(
				context,
				"error",
				"CODEGEN_UNEXPECTED_TYPE",
				{ ...itemSite, pointer: `${pointer}.property` },
				`property must be a string; got ${describeValue(node.property)}.`,
			);
			return;
		}
		if (stripNamespace(node.property) !== CUSTOM_MODEL_DATA_PROPERTY) {
			return;
		}
		if (node.entries !== undefined) {
			extractEntries(node.entries, `${pointer}.entries`);
		}
		if (node.cases !== undefined) {
			extractCases(node.cases, `${pointer}.cases`);
		}
	};

	const walk = (value: unknown, pointer: string): void => {
		if (Array.isArray(value)) {
			for (let index = 0; index < value.length; index += 1) {
				walk(value[index], `${pointer}[${index}]`);
			}
			return;
		}
		if (!isRecord(value)) {
			return;
		}
		recordNode(value, pointer);
		const keys = Object.keys(value).sort(compareCodeUnits);
		for (const key of keys) {
			const child = value[key];
			if (isRecord(child) || Array.isArray(child)) {
				walk(child, `${pointer}.${key}`);
			}
		}
	};

	let modelType: string | null = null;
	const rootNode = document.model;
	if (rootNode === undefined) {
		report(
			context,
			"error",
			"CODEGEN_MISSING_FIELD",
			{ ...itemSite, pointer: "$.model" },
			"item model definition must carry a `model` node.",
		);
	} else if (!isRecord(rootNode)) {
		report(
			context,
			"error",
			"CODEGEN_UNEXPECTED_TYPE",
			{ ...itemSite, pointer: "$.model" },
			`"model" must be a JSON object; got ${describeValue(rootNode)}.`,
		);
	} else {
		modelType = typeof rootNode.type === "string" ? rootNode.type : null;
		walk(rootNode, "$.model");
	}

	const baseIdentifier = assembleIdentifier([
		namespace,
		"ITEM_MODEL",
		...itemParts,
	]);
	const draft: Mutable<ItemModelSymbol> = {
		kind: "item-model",
		namespace,
		sourcePath: filePath,
		resourceId,
		baseIdentifier,
		identifier: "",
		modelType,
		modelReferences: [...references].sort(compareCodeUnits),
		customModelDataCount: branchCount,
	};
	itemModels.push(draft);
	context.claims.push({
		target: draft,
		baseIdentifier,
		symbolKind: "item-model",
		namespace,
		sourcePath: filePath,
		resourceId,
	});
}

/**
 * Bitmap fonts: `providers[]` of type `bitmap`. Every non `\u0000` glyph cell
 * of every row becomes a code point symbol with its sheet index; the first
 * cell of a repeated code point wins, because that is the cell the game
 * draws.
 */
function extractBitmapFont(
	filePath: string,
	classification: AssetPathClassification,
	document: JsonRecord,
	context: ExtractionContext,
	out: Mutable<BitmapFontSymbol>[],
): void {
	const namespace = classification.namespace;
	const resourceId = `${namespace}:${classification.resourcePath}`;
	const site: DiagnosticSite = { filePath, symbolKind: "bitmap-font" };
	const fontParts = identifierParts(classification.resourcePath);
	const providers: BitmapFontProvider[] = [];
	const seenCodePoints = new Map<number, string>();
	let codePointCount = 0;

	const providersInput = document.providers;
	if (providersInput === undefined) {
		report(
			context,
			"error",
			"CODEGEN_MISSING_FIELD",
			{ ...site, pointer: "$.providers" },
			"font definition must carry a `providers` array.",
		);
	} else if (!Array.isArray(providersInput)) {
		report(
			context,
			"error",
			"CODEGEN_UNEXPECTED_TYPE",
			{ ...site, pointer: "$.providers" },
			`"providers" must be an array; got ${describeValue(providersInput)}.`,
		);
	} else {
		for (let index = 0; index < providersInput.length; index += 1) {
			const pointer = `$.providers[${index}]`;
			const provider = providersInput[index];
			if (!isRecord(provider)) {
				report(
					context,
					"error",
					"CODEGEN_UNEXPECTED_TYPE",
					{ ...site, pointer },
					`font provider must be a JSON object; got ${describeValue(provider)}.`,
				);
				continue;
			}
			const type = provider.type;
			if (typeof type !== "string") {
				report(
					context,
					"error",
					"CODEGEN_MISSING_FIELD",
					{ ...site, pointer: `${pointer}.type` },
					`font provider must carry a string "type"; got ${describeValue(type)}.`,
				);
				continue;
			}
			if (type !== "bitmap") {
				continue;
			}
			const textureValue = provider.file;
			if (typeof textureValue !== "string" || textureValue.length === 0) {
				report(
					context,
					"error",
					textureValue === undefined
						? "CODEGEN_MISSING_FIELD"
						: "CODEGEN_UNEXPECTED_TYPE",
					{ ...site, pointer: `${pointer}.file` },
					`bitmap provider must carry a texture "file"; got ${describeValue(textureValue)}.`,
				);
				continue;
			}
			const textureFile = readModelReference(
				textureValue,
				`${pointer}.file`,
				site,
				context,
			);
			const ascent = optionalNumber(
				provider.ascent,
				`${pointer}.ascent`,
				site,
				context,
			);
			const height = optionalNumber(
				provider.height,
				`${pointer}.height`,
				site,
				context,
			);
			const chars = provider.chars;
			if (!Array.isArray(chars)) {
				report(
					context,
					"error",
					chars === undefined
						? "CODEGEN_MISSING_FIELD"
						: "CODEGEN_UNEXPECTED_TYPE",
					{ ...site, pointer: `${pointer}.chars` },
					`bitmap provider must carry a "chars" array of rows; got ${describeValue(chars)}.`,
				);
				continue;
			}
			const rows: string[][] = [];
			for (let rowIndex = 0; rowIndex < chars.length; rowIndex += 1) {
				const row = chars[rowIndex];
				if (typeof row !== "string") {
					report(
						context,
						"error",
						"CODEGEN_UNEXPECTED_TYPE",
						{ ...site, pointer: `${pointer}.chars[${rowIndex}]` },
						`"chars" rows must be strings; got ${describeValue(row)}.`,
					);
					rows.push([]);
					continue;
				}
				rows.push(Array.from(row));
			}
			const widths = rows.map((row) => row.length);
			let columns = 0;
			for (const width of widths) {
				if (width > columns) {
					columns = width;
				}
			}
			if (widths.some((width) => width !== columns)) {
				report(
					context,
					"warning",
					"CODEGEN_FONT_RAGGED_ROWS",
					{ ...site, pointer: `${pointer}.chars` },
					`"chars" rows differ in length (${rows.length} rows, widest ${columns} cells); every cell keeps its row and column either way.`,
				);
			}
			const codePoints: BitmapFontCodePoint[] = [];
			for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
				const row = rows[rowIndex];
				for (let columnIndex = 0; columnIndex < row.length; columnIndex += 1) {
					const character = row[columnIndex];
					const codePoint = character.codePointAt(0);
					if (codePoint === undefined || codePoint === EMPTY_GLYPH_CODE_POINT) {
						continue;
					}
					const cellPointer = `${pointer}.chars[${rowIndex}]`;
					const hex = codePointHex(codePoint);
					if (codePoint >= SURROGATE_FIRST && codePoint <= SURROGATE_LAST) {
						report(
							context,
							"error",
							"CODEGEN_INVALID_CODE_POINT",
							{ ...site, pointer: cellPointer },
							`row ${rowIndex} column ${columnIndex} holds a lone surrogate (U+${hex}); bitmap fonts need whole code points.`,
						);
						continue;
					}
					const previous = seenCodePoints.get(codePoint);
					if (previous !== undefined) {
						report(
							context,
							"warning",
							"CODEGEN_FONT_DUPLICATE_CODE_POINT",
							{ ...site, pointer: cellPointer },
							`U+${hex} is declared again at row ${rowIndex} column ${columnIndex} and ignored; the first cell (${previous}) wins, as the game reads it.`,
						);
						continue;
					}
					seenCodePoints.set(
						codePoint,
						`row ${rowIndex} column ${columnIndex}`,
					);
					const baseIdentifier = assembleIdentifier([
						namespace,
						"FONT",
						...fontParts,
						"CP",
						hex,
					]);
					const cell: Mutable<BitmapFontCodePoint> = {
						codePoint,
						hex,
						character,
						index: rowIndex * columns + columnIndex,
						row: rowIndex,
						column: columnIndex,
						baseIdentifier,
						identifier: "",
					};
					context.claims.push({
						target: cell,
						baseIdentifier,
						symbolKind: "bitmap-font",
						namespace,
						sourcePath: filePath,
						resourceId,
					});
					codePoints.push(cell);
					codePointCount += 1;
				}
			}
			providers.push({
				file: textureFile,
				ascent,
				height,
				rows: rows.length,
				columns,
				codePoints,
			});
		}
	}

	const baseIdentifier = assembleIdentifier([namespace, "FONT", ...fontParts]);
	const draft: Mutable<BitmapFontSymbol> = {
		kind: "bitmap-font",
		namespace,
		sourcePath: filePath,
		resourceId,
		baseIdentifier,
		identifier: "",
		providers,
		codePointCount,
	};
	out.push(draft);
	context.claims.push({
		target: draft,
		baseIdentifier,
		symbolKind: "bitmap-font",
		namespace,
		sourcePath: filePath,
		resourceId,
	});
}

/** Sound events: every key of `sounds.json`, in byte order. */
function extractSoundEvents(
	filePath: string,
	classification: AssetPathClassification,
	document: JsonRecord,
	context: ExtractionContext,
	out: Mutable<SoundEventSymbol>[],
): void {
	const namespace = classification.namespace;
	const site: DiagnosticSite = { filePath, symbolKind: "sound-event" };
	const keys = Object.keys(document).sort(compareCodeUnits);
	for (const key of keys) {
		const pointer = `$.${key}`;
		const event = document[key];
		if (!isRecord(event)) {
			report(
				context,
				"error",
				"CODEGEN_UNEXPECTED_TYPE",
				{ ...site, pointer },
				`sound event must be a JSON object; got ${describeValue(event)}.`,
			);
			continue;
		}
		const resourceId = `${namespace}:${key}`;
		const subtitle = event.subtitle;
		if (subtitle !== undefined && typeof subtitle !== "string") {
			report(
				context,
				"error",
				"CODEGEN_UNEXPECTED_TYPE",
				{ ...site, pointer: `${pointer}.subtitle` },
				`"subtitle" must be a string; got ${describeValue(subtitle)}.`,
			);
		}
		const sounds: SoundEventSoundEntry[] = [];
		const soundsInput = event.sounds;
		if (soundsInput === undefined) {
			report(
				context,
				"error",
				"CODEGEN_MISSING_FIELD",
				{ ...site, pointer: `${pointer}.sounds` },
				"sound event must carry a `sounds` array.",
			);
		} else if (!Array.isArray(soundsInput)) {
			report(
				context,
				"error",
				"CODEGEN_UNEXPECTED_TYPE",
				{ ...site, pointer: `${pointer}.sounds` },
				`"sounds" must be an array; got ${describeValue(soundsInput)}.`,
			);
		} else {
			for (let index = 0; index < soundsInput.length; index += 1) {
				const entryPointer = `${pointer}.sounds[${index}]`;
				const entry = soundsInput[index];
				if (typeof entry === "string") {
					sounds.push({
						name: readModelReference(entry, entryPointer, site, context),
						type: null,
						volume: null,
						pitch: null,
						weight: null,
						stream: null,
					});
					continue;
				}
				if (!isRecord(entry)) {
					report(
						context,
						"error",
						"CODEGEN_UNEXPECTED_TYPE",
						{ ...site, pointer: entryPointer },
						`sound entry must be a name or a JSON object; got ${describeValue(entry)}.`,
					);
					continue;
				}
				const nameValue = entry.name;
				if (typeof nameValue !== "string" || nameValue.length === 0) {
					report(
						context,
						"error",
						nameValue === undefined
							? "CODEGEN_MISSING_FIELD"
							: "CODEGEN_UNEXPECTED_TYPE",
						{ ...site, pointer: `${entryPointer}.name` },
						`sound entry must carry a "name"; got ${describeValue(nameValue)}.`,
					);
					continue;
				}
				const type = entry.type;
				if (type !== undefined && typeof type !== "string") {
					report(
						context,
						"error",
						"CODEGEN_UNEXPECTED_TYPE",
						{ ...site, pointer: `${entryPointer}.type` },
						`"type" must be a string; got ${describeValue(type)}.`,
					);
				}
				const stream = entry.stream;
				if (stream !== undefined && typeof stream !== "boolean") {
					report(
						context,
						"error",
						"CODEGEN_UNEXPECTED_TYPE",
						{ ...site, pointer: `${entryPointer}.stream` },
						`"stream" must be a boolean; got ${describeValue(stream)}.`,
					);
				}
				sounds.push({
					name: readModelReference(
						nameValue,
						`${entryPointer}.name`,
						site,
						context,
					),
					type: typeof type === "string" ? type : null,
					volume: optionalNumber(
						entry.volume,
						`${entryPointer}.volume`,
						site,
						context,
					),
					pitch: optionalNumber(
						entry.pitch,
						`${entryPointer}.pitch`,
						site,
						context,
					),
					weight: optionalNumber(
						entry.weight,
						`${entryPointer}.weight`,
						site,
						context,
					),
					stream: typeof stream === "boolean" ? stream : null,
				});
			}
		}
		const baseIdentifier = assembleIdentifier([
			namespace,
			"SOUND",
			...key.split("."),
		]);
		const draft: Mutable<SoundEventSymbol> = {
			kind: "sound-event",
			namespace,
			sourcePath: filePath,
			resourceId,
			baseIdentifier,
			identifier: "",
			subtitle: typeof subtitle === "string" ? subtitle : null,
			sounds,
			soundCount: sounds.length,
		};
		out.push(draft);
		context.claims.push({
			target: draft,
			baseIdentifier,
			symbolKind: "sound-event",
			namespace,
			sourcePath: filePath,
			resourceId,
		});
	}
}

function kindRank(kind: PackSymbolKind): number {
	const index = PACK_SYMBOL_KIND_ORDER.indexOf(kind);
	return index < 0 ? PACK_SYMBOL_KIND_ORDER.length : index;
}

/**
 * Total order over symbols: kind first, identifier second. Identifiers are
 * unique after collision resolution, so no two symbols compare equal.
 */
export function compareSymbols(left: PackSymbol, right: PackSymbol): number {
	const byKind = kindRank(left.kind) - kindRank(right.kind);
	if (byKind !== 0) {
		return byKind;
	}
	return compareCodeUnits(left.identifier, right.identifier);
}

/**
 * Total order over diagnostics: file, code, pointer, message. Sorting is on
 * the content only, so a reordered walk never reorders the report.
 */
export function sortDiagnostics(
	diagnostics: ReadonlyArray<SymbolDiagnostic>,
): SymbolDiagnostic[] {
	return [...diagnostics].sort((left, right) =>
		compareFields(
			[
				left.filePath,
				left.code,
				left.pointer ?? "",
				left.message,
				left.severity,
				left.symbolKind ?? "",
			],
			[
				right.filePath,
				right.code,
				right.pointer ?? "",
				right.message,
				right.severity,
				right.symbolKind ?? "",
			],
		),
	);
}

/**
 * Extract every asset symbol of a pack from its files. Pure: the same files
 * always produce the same index, whatever order they arrive in.
 */
export function extractAssetSymbols(
	files: ReadonlyArray<PackAssetFile>,
): PackAssetSymbolIndex {
	const context: ExtractionContext = { diagnostics: [], claims: [] };
	const namespaces = new Set<string>();
	const reportedNamespaces = new Set<string>();
	const customModelData: Mutable<CustomModelDataSymbol>[] = [];
	const itemModels: Mutable<ItemModelSymbol>[] = [];
	const bitmapFonts: Mutable<BitmapFontSymbol>[] = [];
	const soundEvents: Mutable<SoundEventSymbol>[] = [];
	const ordered = [...files].sort((left, right) =>
		compareCodeUnits(left.path, right.path),
	);
	let filesRead = 0;

	for (const file of ordered) {
		const classification = classifyAssetPath(file.path);
		if (classification === null) {
			continue;
		}
		filesRead += 1;
		namespaces.add(classification.namespace);
		if (
			!PACK_NAMESPACE_PATTERN.test(classification.namespace) &&
			!reportedNamespaces.has(classification.namespace)
		) {
			reportedNamespaces.add(classification.namespace);
			report(
				context,
				"warning",
				"CODEGEN_INVALID_NAMESPACE",
				{
					filePath: file.path,
					pointer: "$",
					symbolKind: kindOfDirectory(classification.directory),
				},
				`namespace "${classification.namespace}" is not a valid resource location namespace (${PACK_NAMESPACE_PATTERN.source}).`,
			);
		}
		const document = readDocument(file, classification.directory, context);
		if (document === undefined) {
			continue;
		}
		switch (classification.directory) {
			case "models":
				extractLegacyModel(
					file.path,
					classification,
					document,
					context,
					customModelData,
				);
				break;
			case "items":
				extractItemModel(
					file.path,
					classification,
					document,
					context,
					itemModels,
					customModelData,
				);
				break;
			case "font":
				extractBitmapFont(
					file.path,
					classification,
					document,
					context,
					bitmapFonts,
				);
				break;
			case "sounds":
				extractSoundEvents(
					file.path,
					classification,
					document,
					context,
					soundEvents,
				);
				break;
		}
	}

	const collisions = resolveIdentifiers(context.claims);
	for (const collision of collisions) {
		const detail = collision.candidates
			.map(
				(candidate) =>
					`${candidate.symbolKind} ${candidate.resourceId} in ${candidate.sourcePath} -> ${candidate.identifier}`,
			)
			.join("; ");
		report(
			context,
			"warning",
			"CODEGEN_IDENTIFIER_COLLISION",
			{
				filePath: collision.filePath,
				symbolKind: collision.candidates[0]?.symbolKind,
			},
			`${collision.candidates.length} symbols normalize to identifier "${collision.identifier}" and receive disambiguated names: ${detail}.`,
		);
	}

	const sortedCustomModelData = [...customModelData].sort(compareSymbols);
	const sortedItemModels = [...itemModels].sort(compareSymbols);
	const sortedBitmapFonts = [...bitmapFonts].sort(compareSymbols);
	const sortedSoundEvents = [...soundEvents].sort(compareSymbols);
	const symbols: PackSymbol[] = [
		...sortedCustomModelData,
		...sortedItemModels,
		...sortedBitmapFonts,
		...sortedSoundEvents,
	].sort(compareSymbols);
	const diagnostics = sortDiagnostics(context.diagnostics);
	const counts: PackSymbolCounts = {
		files: filesRead,
		symbols: symbols.length,
		customModelData: sortedCustomModelData.length,
		itemModels: sortedItemModels.length,
		bitmapFonts: sortedBitmapFonts.length,
		fontCodePoints: sortedBitmapFonts.reduce(
			(total, font) => total + font.codePointCount,
			0,
		),
		soundEvents: sortedSoundEvents.length,
		collisions: collisions.length,
		errors: diagnostics.filter((item) => item.severity === "error").length,
		warnings: diagnostics.filter((item) => item.severity === "warning").length,
	};

	return {
		namespaces: [...namespaces].sort(compareCodeUnits),
		symbols,
		customModelData: sortedCustomModelData,
		itemModels: sortedItemModels,
		bitmapFonts: sortedBitmapFonts,
		soundEvents: sortedSoundEvents,
		collisions,
		diagnostics,
		counts,
	};
}
