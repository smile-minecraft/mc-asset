import {
	addLayer,
	createCanvas,
	replaceLayerPixels,
} from "../../src/core/canvas.ts";
import { McAssetError } from "../../src/core/errors.ts";
import { encodePng } from "../../src/io/png.ts";
import type { ModelResolutionContext } from "../../src/model/context.ts";
import {
	ISOMETRIC_DIRECTIONS,
	type IsometricDirection,
} from "../../src/model/geometry/index.ts";
import {
	type ModelPreviewOptions,
	renderModelPreview,
} from "../../src/model/preview/render.ts";
import {
	chance,
	createRng,
	forSeeds,
	nextInt,
	pick,
} from "../support/property.ts";

/** Runner-agnostic assertion surface, adapted by the Bun and Node entries. */
export interface PropertyCheck {
	equal(actual: unknown, expected: unknown, message?: string): void;
	deepEqual(actual: unknown, expected: unknown, message?: string): void;
	ok(value: unknown, message?: string): void;
	fail(message: string): never;
}

export interface PropertyCase {
	name: string;
	run(check: PropertyCheck): void | Promise<void>;
}

const SEED_COUNT = 24;
const MODEL_PATH = "assets/demo/models/item/property.json";
const TEXTURE_REL = "assets/demo/textures/property.png";
const OUT_OF_RANGE_UVS = [
	[-40, -30, 70, 80],
	[-256, 0, 8, 16],
	[0, 0, 4096, 4096],
] as const;

function solidPng(r: number, g: number, b: number): Uint8Array {
	const canvas = createCanvas(16, 16);
	const layer = addLayer(canvas, { id: "base" });
	const pixels = new Uint8Array(16 * 16 * 4);
	for (let index = 0; index < 16 * 16; index += 1) {
		pixels[index * 4] = r;
		pixels[index * 4 + 1] = g;
		pixels[index * 4 + 2] = b;
		pixels[index * 4 + 3] = 255;
	}
	replaceLayerPixels(canvas, layer.id, pixels);
	return encodePng(canvas);
}

function contextFor(png: Uint8Array): ModelResolutionContext {
	return {
		layers: [
			{
				source: "current",
				has: (rel) => rel === TEXTURE_REL,
				async read(rel) {
					return rel === TEXTURE_REL ? png : undefined;
				},
			},
		],
		hasVanilla: false,
	};
}

const CONTEXT = contextFor(solidPng(180, 40, 90));
const SIZES = [64, 128] as const;
const VIEW_KINDS = ["three-view", "isometric", "display"] as const;

interface PreviewInput {
	readonly seed: number;
	readonly text: string;
	readonly options: ModelPreviewOptions;
}

/** Small deterministic model plus one view/size/lighting combination per seed. */
function buildInput(seed: number): PreviewInput {
	const rng = createRng(seed);
	const empty = chance(rng, 1, 3);
	const badUv = chance(rng, 1, 2);
	const rotated = chance(rng, 1, 2);
	const lighting = chance(rng, 1, 4);
	const size = pick(rng, SIZES);
	const kind = pick(rng, VIEW_KINDS);
	const direction: IsometricDirection = pick(rng, ISOMETRIC_DIRECTIONS);
	const element: Record<string, unknown> = {
		from: [0, 0, 0],
		to: [nextInt(rng, 4, 12), 8, 8],
		faces: {
			north: {
				texture: "#all",
				...(badUv ? { uv: pick(rng, OUT_OF_RANGE_UVS) } : {}),
			},
		},
	};
	if (rotated) {
		element.rotation = { origin: [0, 0, 0], axis: "y", angle: 22.5 };
	}
	const text = JSON.stringify({
		textures: { all: "demo:property" },
		elements: empty ? [] : [element],
	});
	return {
		seed,
		text,
		options: {
			path: MODEL_PATH,
			context: CONTEXT,
			size,
			...(kind === "isometric"
				? { view: { kind: "isometric" as const, direction } }
				: {}),
			...(kind === "display" ? { display: "gui" as const } : {}),
			...(lighting && kind !== "display" ? { lighting: true } : {}),
		},
	};
}

/** Error-surface inputs: empty geometry and UV rectangles outside the texture. */
function buildErrorInput(seed: number): PreviewInput {
	const rng = createRng(seed);
	const empty = chance(rng, 1, 2);
	const badUv = chance(rng, 3, 4);
	const rotated = chance(rng, 1, 3);
	const element: Record<string, unknown> = {
		from: [0, 0, 0],
		to: [8, 8, 8],
		faces: {
			north: {
				texture: "#all",
				...(badUv ? { uv: pick(rng, OUT_OF_RANGE_UVS) } : {}),
			},
		},
	};
	if (rotated) {
		element.rotation = { origin: [0, 0, 0], axis: "x", angle: 45 };
	}
	return {
		seed,
		text: JSON.stringify({
			textures: { all: "demo:property" },
			elements: empty ? [] : [element],
		}),
		options: { path: MODEL_PATH, context: CONTEXT, size: 64 },
	};
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
	if (a.length !== b.length) return false;
	for (let index = 0; index < a.length; index += 1) {
		if (a[index] !== b[index]) return false;
	}
	return true;
}

export const PREVIEW_PROPERTY_CASES: PropertyCase[] = [
	{
		name: "rendering the same model, texture and options twice gives identical PNG bytes and report structure",
		async run(check) {
			const inputs: PreviewInput[] = [];
			forSeeds(SEED_COUNT, (seed) => {
				inputs.push(buildInput(seed));
			});
			for (const input of inputs) {
				const first = await renderModelPreview(input.text, input.options);
				const second = await renderModelPreview(input.text, input.options);
				check.ok(
					sameBytes(first.png, second.png),
					`seed ${input.seed}: consecutive renders produced identical PNG bytes`,
				);
				check.deepEqual(
					first.report.panels,
					second.report.panels,
					`seed ${input.seed}: panel list is stable`,
				);
				check.deepEqual(
					first.report.warnings,
					second.report.warnings,
					`seed ${input.seed}: warning list is stable`,
				);
				check.deepEqual(
					first.report.coverage.skipped,
					second.report.coverage.skipped,
					`seed ${input.seed}: skipped list is stable`,
				);
				check.equal(
					first.report.coverage.status,
					second.report.coverage.status,
					`seed ${input.seed}: coverage status is stable`,
				);
				check.deepEqual(
					first.report.unapplied,
					second.report.unapplied,
					`seed ${input.seed}: unapplied list is stable`,
				);
			}
		},
	},
	{
		name: "empty elements and out-of-range UVs produce a report or a documented McAssetError, never a raw error",
		async run(check) {
			const inputs: PreviewInput[] = [];
			forSeeds(SEED_COUNT, (seed) => {
				inputs.push(buildErrorInput(seed));
			});
			for (const input of inputs) {
				let result: Awaited<ReturnType<typeof renderModelPreview>> | undefined;
				let caught: unknown;
				try {
					result = await renderModelPreview(input.text, input.options);
				} catch (error) {
					caught = error;
				}
				if (caught !== undefined) {
					check.ok(
						caught instanceof McAssetError,
						`seed ${input.seed}: expected McAssetError, got ${caught instanceof Error ? caught.constructor.name : typeof caught}`,
					);
					if (caught instanceof McAssetError) {
						check.ok(
							typeof caught.code === "string" && caught.code.length > 0,
							`seed ${input.seed}: the documented error has a code`,
						);
					}
					continue;
				}
				check.ok(result !== undefined, `seed ${input.seed}: render returned`);
				if (result === undefined) continue;
				check.ok(
					result.png.length > 0,
					`seed ${input.seed}: a successful render emits PNG bytes`,
				);
				check.ok(
					Array.isArray(result.report.panels) &&
						Array.isArray(result.report.warnings) &&
						Array.isArray(result.report.unapplied),
					`seed ${input.seed}: the report keeps its documented arrays`,
				);
				check.ok(
					result.report.coverage !== undefined &&
						Array.isArray(result.report.coverage.skipped),
					`seed ${input.seed}: the report keeps coverage.skipped`,
				);
			}
		},
	},
];
