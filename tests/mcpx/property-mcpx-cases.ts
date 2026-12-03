import { readFileSync } from "node:fs";
import { applyOperations, type BatchOperation } from "../../src/core/batch.ts";
import {
	addLayer,
	createCanvas,
	replaceLayerPixels,
} from "../../src/core/canvas.ts";
import { McAssetError } from "../../src/core/errors.ts";
import type { PixelCanvas, RGBA } from "../../src/core/types.ts";
import { assignSymbols, collectCanvasColors } from "../../src/mcpx/assign.ts";
import { parseMcpx, serializeMcpx } from "../../src/mcpx/index.ts";
import { type McpxDocument, parseDocument } from "../../src/mcpx/parser.ts";
import { tokenize } from "../../src/mcpx/tokenizer.ts";
import { validateDocument } from "../../src/mcpx/validator.ts";
import {
	chance,
	createRng,
	forSeeds,
	nextInt,
	pick,
	type Rng,
	string,
} from "../support/property.ts";

/**
 * Runner-agnostic assertion surface: bun:test and node:test adapt to this.
 * Assertions describe documented contracts only — the error type/code seam,
 * canonical round-trips, atomic batches, and the validator's error surface.
 */
export interface McpxPropertyCheck {
	equal(actual: unknown, expected: unknown, message?: string): void;
	deepEqual(actual: unknown, expected: unknown, message?: string): void;
	ok(value: unknown, message?: string): void;
	fail(message: string): never;
}

export interface McpxPropertyCase {
	name: string;
	run(check: McpxPropertyCheck): void;
}

/** Fixed seed count, well above the 20 required by the work. */
const SEEDS = 24;

const FIXTURES = ["canonical.mcpx", "tokenized.mcpx"] as const;
const ALL_FIXTURES = [
	"canonical.mcpx",
	"commented.mcpx",
	"tokenized.mcpx",
] as const;

const TRANSPARENT: RGBA = { r: 0, g: 0, b: 0, a: 0 };

/** The complete, documented mcpx error-code surface (src/mcpx/errors.ts). */
const MCPX_CODES = new Set([
	"MCPX_SYNTAX_ERROR",
	"MCPX_SCHEMA_ERROR",
	"MCPX_SEMANTIC_ERROR",
	"MCPX_PALETTE_OVERFLOW",
	"MCPX_UNSUPPORTED_VERSION",
	"INVALID_GRID_SIZE",
	"INVALID_MASK_SIZE",
]);

function fixture(name: string): string {
	return readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
}

/** Deterministic and pairwise distinct for i < 256 (all multipliers are odd). */
function opaqueColor(index: number): RGBA {
	return {
		r: (index * 37) & 0xff,
		g: (index * 91) & 0xff,
		b: (index * 149) & 0xff,
		a: 255,
	};
}

/** A fresh, small, canonical mcpx document generated entirely from a seed. */
function generatedText(rng: Rng): string {
	const width = nextInt(rng, 1, 4);
	const height = nextInt(rng, 1, 4);
	const colors: RGBA[] = [TRANSPARENT];
	const extra = nextInt(rng, 1, 3);
	for (let index = 0; index < extra; index += 1)
		colors.push(opaqueColor(index + 1));

	const canvas = createCanvas(width, height);
	canvas.palette = { entries: assignSymbols([], colors) };
	const layer = addLayer(canvas, { id: "base" });
	const pixels = new Uint8Array(width * height * 4);
	for (let index = 0; index < width * height; index += 1) {
		const color = colors[nextInt(rng, 0, colors.length - 1)] as RGBA;
		pixels[index * 4] = color.r;
		pixels[index * 4 + 1] = color.g;
		pixels[index * 4 + 2] = color.b;
		pixels[index * 4 + 3] = color.a;
	}
	replaceLayerPixels(canvas, layer.id, pixels);
	return serializeMcpx(canvas);
}

/** Every failure on the parse seam is a McAssetError carrying a stable code. */
function expectCodedError(
	check: McpxPropertyCheck,
	error: unknown,
	label: string,
	codes?: ReadonlySet<string>,
): void {
	check.ok(
		error instanceof McAssetError,
		`${label}: expected McAssetError, got ${String(error)}`,
	);
	const code = (error as McAssetError).code;
	check.ok(
		typeof code === "string" && code.length > 0,
		`${label}: error has no code`,
	);
	if (codes !== undefined)
		check.ok(
			codes.has(code),
			`${label}: code ${code} is outside the documented set`,
		);
}

/**
 * A bounded prefix of a valid file (or of generated garbage) either parses or
 * throws McAssetError. Inputs are short and every loop in the parser/validator
 * is bounded by the text, so a non-terminating path would hang this test.
 */
function parseOrCodedError(
	check: McpxPropertyCheck,
	text: string,
	label: string,
): void {
	try {
		parseMcpx(text);
	} catch (error) {
		expectCodedError(check, error, label);
	}
}

/** Deep clone of the mutable parts of a canvas, for before/after snapshots. */
function cloneCanvas(canvas: PixelCanvas): PixelCanvas {
	const clone: PixelCanvas = {
		...canvas,
		metadata: { ...canvas.metadata },
		layers: canvas.layers.map((layer) => ({
			...layer,
			pixels: layer.pixels.slice(),
			...(layer.metadata !== undefined
				? { metadata: { ...layer.metadata } }
				: {}),
		})),
		regions: canvas.regions.map((region) => ({
			...region,
			mask: region.mask.slice(),
			...(region.metadata !== undefined
				? { metadata: { ...region.metadata } }
				: {}),
		})),
	};
	if (canvas.palette !== undefined) {
		clone.palette = {
			...canvas.palette,
			entries: canvas.palette.entries.map((entry) => ({
				...entry,
				color: { ...entry.color },
			})),
		};
	}
	return clone;
}

function paletteColor(canvas: PixelCanvas, index: number): RGBA {
	const entry = canvas.palette?.entries[index];
	return entry === undefined ? { ...TRANSPARENT } : { ...entry.color };
}

/** Mutate one line while keeping every field a string, as the parser emits. */
function mutateText(rng: Rng, source: string): string {
	const lines = source.split("\n");
	const bank = [
		"mcpx 2",
		"[canvas]",
		"width = 0",
		"width = abc",
		"height = 99999",
		"key = v",
		"..",
		"##",
		"[grid]",
		"[mask]",
		"[layer x]",
		"; note",
		"x = #ZZZZZZZZ",
		"",
	];
	const at = nextInt(rng, 0, lines.length - 1);
	const operation = nextInt(rng, 0, 3);
	if (operation === 0) {
		lines.splice(at, 1);
	} else if (operation === 1) {
		lines.splice(at, 0, pick(rng, bank));
	} else if (operation === 2) {
		lines[at] = pick(rng, bank);
	} else {
		const target = lines[at] as string;
		const cut = nextInt(rng, 0, target.length);
		lines[at] =
			`${target.slice(0, cut)}${string(rng, nextInt(rng, 0, 3), "ABCabc019#[]=. \t")}${target.slice(cut)}`;
	}
	return lines.join("\n");
}

export const MCPX_PROPERTY_CASES: readonly McpxPropertyCase[] = [
	{
		name: "byte prefixes of valid mcpx files only parse or throw a coded McAssetError",
		run(check) {
			forSeeds(SEEDS, (seed) => {
				const rng = createRng(seed);
				const fixtureText = fixture(pick(rng, ALL_FIXTURES));
				const garbage = string(
					rng,
					nextInt(rng, 0, 48),
					"mcpx 1[]=.\n;#ABCxyz0123 \t",
				);
				const sources = [fixtureText, generatedText(rng), garbage];
				for (const [index, source] of sources.entries()) {
					for (let sample = 0; sample < 5; sample += 1) {
						const cut = nextInt(rng, 0, source.length);
						parseOrCodedError(
							check,
							source.slice(0, cut),
							`seed ${seed} source ${index} cut ${cut}`,
						);
					}
					parseOrCodedError(
						check,
						source,
						`seed ${seed} source ${index} full text`,
					);
				}
			});
		},
	},
	{
		name: "parse/serialize/parse holds text, canvas, and validated AST fixed",
		run(check) {
			forSeeds(SEEDS, (seed) => {
				const rng = createRng(seed);
				const generated = generatedText(rng);
				const fixtureText = fixture(pick(rng, ALL_FIXTURES));
				for (const [index, source] of [generated, fixtureText].entries()) {
					const first = serializeMcpx(parseMcpx(source));
					const second = serializeMcpx(parseMcpx(first));
					check.equal(
						second,
						first,
						`seed ${seed} source ${index}: canonical text drifted`,
					);
					check.deepEqual(
						parseMcpx(second),
						parseMcpx(first),
						`seed ${seed} source ${index}: canvas changed across round-trip`,
					);
					check.deepEqual(
						validateDocument(parseDocument(tokenize(second))),
						validateDocument(parseDocument(tokenize(first))),
						`seed ${seed} source ${index}: validated AST changed`,
					);
					// Generated documents are already canonical; the serializer
					// must be a fixed point on them (fixtures may carry comments).
					if (index === 0)
						check.equal(
							first,
							source,
							`seed ${seed}: serializer was not a fixed point`,
						);
				}
			});
		},
	},
	{
		name: "failed atomic apply and assign leave the document unchanged",
		run(check) {
			forSeeds(SEEDS, (seed) => {
				const rng = createRng(seed);
				const canvas = parseMcpx(fixture(pick(rng, FIXTURES)));
				const before = cloneCanvas(canvas);
				const color = paletteColor(canvas, 1);
				// First write succeeds, second fails: rollback must undo the write.
				const operations: BatchOperation[] = [
					{ type: "setPixel", layerId: "base", x: 0, y: 0, color },
					{
						type: "setPixel",
						layerId: `missing-${seed}`,
						x: 0,
						y: 0,
						color,
					},
				];
				expectCodedError(
					check,
					(() => {
						try {
							applyOperations(canvas, operations);
							return undefined;
						} catch (error) {
							return error;
						}
					})(),
					`seed ${seed}: atomic apply`,
				);
				check.deepEqual(
					canvas,
					before,
					`seed ${seed}: atomic rollback did not restore the canvas`,
				);

				// assignSymbols must not mutate its input palette on overflow.
				const existing = assignSymbols(
					[],
					[TRANSPARENT, opaqueColor(1), opaqueColor(2)],
				);
				const existingBefore = existing.map((entry) => ({
					...entry,
					color: { ...entry.color },
				}));
				const overflow: RGBA[] = [];
				for (let index = 0; index < 63; index += 1)
					overflow.push(opaqueColor(index));
				expectCodedError(
					check,
					(() => {
						try {
							assignSymbols(existing, overflow, { mode: "compact" });
							return undefined;
						} catch (error) {
							return error;
						}
					})(),
					`seed ${seed}: compact assign overflow`,
					MCPX_CODES,
				);
				check.deepEqual(
					existing,
					existingBefore,
					`seed ${seed}: assign mutated its input on failure`,
				);
			});
		},
	},
	{
		name: "successful apply and assign results still serialize and validate",
		run(check) {
			forSeeds(SEEDS, (seed) => {
				const rng = createRng(seed);
				const canvas = parseMcpx(fixture(pick(rng, FIXTURES)));
				const color = paletteColor(canvas, 1);
				const report = applyOperations(canvas, [
					{ type: "setPixel", layerId: "base", x: 0, y: 0, color },
				]);
				check.equal(report.applied, 1, `seed ${seed}: expected one applied op`);
				check.equal(report.failed, 0, `seed ${seed}: unexpected failed op`);
				const appliedText = serializeMcpx(canvas);
				parseMcpx(appliedText);
				check.equal(
					serializeMcpx(parseMcpx(appliedText)),
					appliedText,
					`seed ${seed}: applied canvas did not stay canonical`,
				);

				const entries = assignSymbols([], collectCanvasColors(canvas));
				const rebuilt = createCanvas(canvas.width, canvas.height);
				rebuilt.palette = { entries };
				const layer = addLayer(rebuilt, { id: "base" });
				const pixels =
					canvas.layers[0]?.pixels.slice() ??
					new Uint8Array(canvas.width * canvas.height * 4);
				replaceLayerPixels(rebuilt, layer.id, pixels);
				const assignedText = serializeMcpx(rebuilt);
				parseMcpx(assignedText);
				check.equal(
					serializeMcpx(parseMcpx(assignedText)),
					assignedText,
					`seed ${seed}: assigned canvas did not stay canonical`,
				);
			});
		},
	},
	{
		name: "validator exposes only stable McAssetError codes on mutated documents",
		run(check) {
			forSeeds(SEEDS, (seed) => {
				const rng = createRng(seed);
				const source = chance(rng, 1, 2)
					? fixture(pick(rng, ALL_FIXTURES))
					: generatedText(rng);
				for (let trial = 0; trial < 4; trial += 1) {
					const mutated = mutateText(rng, source);
					const label = `seed ${seed} trial ${trial}`;
					let document: McpxDocument;
					try {
						document = parseDocument(tokenize(mutated));
					} catch (error) {
						expectCodedError(check, error, `${label} parse`, MCPX_CODES);
						continue;
					}
					const outcome = (): { code: string; message: string } | null => {
						try {
							validateDocument(document);
							return null;
						} catch (error) {
							expectCodedError(check, error, `${label} validate`, MCPX_CODES);
							const typed = error as McAssetError;
							return { code: typed.code, message: typed.message };
						}
					};
					const first = outcome();
					const second = outcome();
					check.deepEqual(
						second,
						first,
						`${label}: validator error was not deterministic`,
					);
				}
			});
		},
	},
];
