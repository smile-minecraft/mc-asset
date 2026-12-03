import {
	addLayer,
	addRegion,
	createCanvas,
	getLayer,
	getPixel,
	replaceLayerPixels,
	replaceRegionMask,
	setPixel,
	setRegionValue,
} from "../../src/core/canvas.ts";
import {
	clearLayer,
	duplicateLayer,
	mergeLayer,
	removeLayer,
	renameLayer,
	reorderLayer,
} from "../../src/core/layers.ts";
import { drawLine } from "../../src/core/ops.ts";
import {
	countSelectedPixels,
	evaluateSelectionExpr,
	isPixelSelected,
	listSelectedPixels,
	resolveSelection,
} from "../../src/core/selection.ts";
import {
	crop,
	flipHorizontal,
	flipVertical,
	resize,
	rotate90,
	rotate180,
	rotate270,
} from "../../src/core/transform.ts";
import type { PixelCanvas, RGBA } from "../../src/core/types.ts";
import {
	bytes,
	chance,
	createRng,
	forSeeds,
	nextByte,
	nextInt,
	pick,
	type Rng,
	shuffle,
	string,
} from "../support/property.ts";

/**
 * Runner-agnostic assertion surface: bun:test and node:test adapt to this.
 * Every case runs the same seeded assertions in both runtimes.
 */
export interface PropertyCheck {
	equal(actual: unknown, expected: unknown, message?: string): void;
	deepEqual(actual: unknown, expected: unknown, message?: string): void;
	ok(value: unknown, message?: string): void;
	fail(message: string): never;
	throwsCode(fn: () => unknown, code: string, message?: string): void;
}

export interface PropertyCase {
	name: string;
	run(check: PropertyCheck): void;
}

const SEEDS = 24;
const MAX_EDGE = 12;
const CLEAR: RGBA = { r: 0, g: 0, b: 0, a: 0 };
const OPACITIES = [0, 0.25, 0.5, 1] as const;

interface LayerFlags {
	id: string;
	visible: boolean;
	opacity: number;
	blendMode: string;
}

interface CanvasSnapshot {
	width: number;
	height: number;
	layers: Array<LayerFlags & { pixels: number[] }>;
	regions: Array<{ id: string; mask: number[] }>;
}

function snapshot(canvas: PixelCanvas): CanvasSnapshot {
	return {
		width: canvas.width,
		height: canvas.height,
		layers: canvas.layers.map((layer) => ({
			id: layer.id,
			visible: layer.visible,
			opacity: layer.opacity,
			blendMode: layer.blendMode,
			pixels: Array.from(layer.pixels),
		})),
		regions: canvas.regions.map((region) => ({
			id: region.id,
			mask: Array.from(region.mask),
		})),
	};
}

function randomColor(rng: Rng): RGBA {
	return {
		r: nextByte(rng),
		g: nextByte(rng),
		b: nextByte(rng),
		a: nextByte(rng),
	};
}

function makeCanvas(rng: Rng, withRegions = false): PixelCanvas {
	const width = nextInt(rng, 1, MAX_EDGE);
	const height = nextInt(rng, 1, MAX_EDGE);
	const canvas = createCanvas(width, height);
	const layerCount = nextInt(rng, 1, 4);
	for (let index = 0; index < layerCount; index += 1) {
		addLayer(canvas, {
			id: `layer-${index}`,
			visible: chance(rng, 1, 2),
			opacity: pick(rng, OPACITIES),
		});
	}
	// Scatter verbatim RGBA, including hidden RGB under alpha 0.
	for (const layer of canvas.layers) {
		for (let y = 0; y < height; y += 1) {
			for (let x = 0; x < width; x += 1) {
				if (chance(rng, 1, 3)) {
					setPixel(canvas, layer.id, x, y, randomColor(rng));
				}
			}
		}
	}
	if (withRegions) {
		const regionCount = nextInt(rng, 1, 2);
		for (let index = 0; index < regionCount; index += 1) {
			const region = addRegion(canvas, { id: `region-${index}` });
			const mask = bytes(rng, width * height);
			for (let y = 0; y < height; y += 1) {
				for (let x = 0; x < width; x += 1) {
					setRegionValue(
						canvas,
						region.id,
						x,
						y,
						(mask[y * width + x] as number) >= 128 ? 1 : 0,
					);
				}
			}
		}
	}
	return canvas;
}

function blankCanvas(width: number, height: number): PixelCanvas {
	const canvas = createCanvas(width, height);
	addLayer(canvas, { id: "base" });
	return canvas;
}

function cloneLayerFlags(layer: PixelCanvas["layers"][number]): LayerFlags {
	return {
		id: layer.id,
		visible: layer.visible,
		opacity: layer.opacity,
		blendMode: layer.blendMode,
	};
}

function cloneCanvas(source: PixelCanvas): PixelCanvas {
	const canvas = createCanvas(source.width, source.height, {
		metadata: { ...source.metadata },
		...(source.palette !== undefined ? { palette: source.palette } : {}),
	});
	for (const layer of source.layers) {
		const copy = addLayer(canvas, {
			id: layer.id,
			visible: layer.visible,
			opacity: layer.opacity,
			...(layer.name !== undefined ? { name: layer.name } : {}),
			...(layer.metadata !== undefined ? { metadata: layer.metadata } : {}),
		});
		copy.pixels.set(layer.pixels);
	}
	for (const region of source.regions) {
		const copy = addRegion(canvas, {
			id: region.id,
			...(region.name !== undefined ? { name: region.name } : {}),
			...(region.metadata !== undefined ? { metadata: region.metadata } : {}),
		});
		copy.mask.set(region.mask);
	}
	return canvas;
}

function packedColor(color: RGBA): number {
	return ((color.r * 256 + color.g) * 256 + color.b) * 256 + color.a;
}

export const PROPERTY_STATE_CASES: PropertyCase[] = [
	{
		name: "setPixel/getPixel roundtrip keeps each 0..255 channel verbatim",
		run: (check) => {
			forSeeds(SEEDS, (seed) => {
				const rng = createRng(seed);
				const canvas = makeCanvas(rng);
				for (const layer of canvas.layers) {
					for (let y = 0; y < canvas.height; y += 1) {
						for (let x = 0; x < canvas.width; x += 1) {
							const color = randomColor(rng);
							setPixel(canvas, layer.id, x, y, color);
							const read = getPixel(canvas, layer.id, x, y);
							check.deepEqual(
								read,
								color,
								"roundtrip returns the written RGBA",
							);
							check.ok(
								Number.isInteger(read.r) &&
									Number.isInteger(read.g) &&
									Number.isInteger(read.b) &&
									Number.isInteger(read.a) &&
									read.r >= 0 &&
									read.r <= 255 &&
									read.g >= 0 &&
									read.g <= 255 &&
									read.b >= 0 &&
									read.b <= 255 &&
									read.a >= 0 &&
									read.a <= 255,
								"all channels are integers in [0, 255]",
							);
						}
					}
				}
			});
		},
	},
	{
		name: "flip and quarter/half turns are byte-identical involutions after four uses",
		run: (check) => {
			forSeeds(SEEDS, (seed) => {
				const canvas = makeCanvas(createRng(seed), true);
				const original = snapshot(canvas);
				flipHorizontal(canvas);
				flipHorizontal(canvas);
				check.deepEqual(snapshot(canvas), original, "flip twice is identity");
				flipVertical(canvas);
				flipVertical(canvas);
				check.deepEqual(
					snapshot(canvas),
					original,
					"vertical flip twice is identity",
				);
				rotate90(canvas);
				rotate90(canvas);
				rotate90(canvas);
				rotate90(canvas);
				check.deepEqual(
					snapshot(canvas),
					original,
					"four quarter turns are identity",
				);
				rotate180(canvas);
				rotate180(canvas);
				check.deepEqual(
					snapshot(canvas),
					original,
					"two half turns are identity",
				);
				rotate270(canvas);
				rotate270(canvas);
				rotate270(canvas);
				rotate270(canvas);
				check.deepEqual(
					snapshot(canvas),
					original,
					"four reverse turns are identity",
				);
			});
		},
	},
	{
		name: "crop keeps the requested size and every retained byte",
		run: (check) => {
			forSeeds(SEEDS, (seed) => {
				const rng = createRng(seed);
				const canvas = makeCanvas(rng, true);
				const width = canvas.width;
				const height = canvas.height;
				const x = nextInt(rng, 0, width - 1);
				const y = nextInt(rng, 0, height - 1);
				const rect = {
					x,
					y,
					width: nextInt(rng, 1, width - x),
					height: nextInt(rng, 1, height - y),
				};
				const before = snapshot(canvas);
				crop(canvas, rect);
				check.equal(canvas.width, rect.width, "cropped width matches the rect");
				check.equal(
					canvas.height,
					rect.height,
					"cropped height matches the rect",
				);
				for (
					let layerIndex = 0;
					layerIndex < before.layers.length;
					layerIndex += 1
				) {
					const previous = (
						before.layers[layerIndex] as (typeof before.layers)[number]
					).pixels;
					const current = canvas.layers[
						layerIndex
					] as (typeof canvas.layers)[number];
					for (let cy = 0; cy < rect.height; cy += 1) {
						for (let cx = 0; cx < rect.width; cx += 1) {
							const from = ((y + cy) * width + (x + cx)) * 4;
							const to = (cy * rect.width + cx) * 4;
							check.equal(
								current.pixels[to] as number,
								previous[from] as number,
								"red byte verbatim",
							);
							check.equal(
								current.pixels[to + 1] as number,
								previous[from + 1] as number,
								"green byte verbatim",
							);
							check.equal(
								current.pixels[to + 2] as number,
								previous[from + 2] as number,
								"blue byte verbatim",
							);
							check.equal(
								current.pixels[to + 3] as number,
								previous[from + 3] as number,
								"alpha verbatim",
							);
						}
					}
				}
				for (
					let regionIndex = 0;
					regionIndex < before.regions.length;
					regionIndex += 1
				) {
					const previous = (
						before.regions[regionIndex] as (typeof before.regions)[number]
					).mask;
					const current = canvas.regions[
						regionIndex
					] as (typeof canvas.regions)[number];
					for (let cy = 0; cy < rect.height; cy += 1) {
						for (let cx = 0; cx < rect.width; cx += 1) {
							check.equal(
								current.mask[cy * rect.width + cx] as number,
								previous[(y + cy) * width + (x + cx)] as number,
								"mask cell verbatim",
							);
						}
					}
				}
			});
		},
	},
	{
		name: "nearest resize changes size without inventing colors or alpha",
		run: (check) => {
			forSeeds(SEEDS, (seed) => {
				const rng = createRng(seed);
				const canvas = makeCanvas(rng);
				const source = new Set<number>();
				for (const layer of canvas.layers) {
					for (let i = 0; i < layer.pixels.length; i += 4) {
						source.add(
							((((((layer.pixels[i] as number) * 256 +
								layer.pixels[i + 1]) as number) *
								256 +
								layer.pixels[i + 2]) as number) *
								256 +
								layer.pixels[i + 3]) as number,
						);
					}
				}
				const width = nextInt(rng, 1, MAX_EDGE);
				const height = nextInt(rng, 1, MAX_EDGE);
				resize(canvas, width, height, "nearest");
				check.equal(canvas.width, width, "resized width");
				check.equal(canvas.height, height, "resized height");
				for (const layer of canvas.layers) {
					check.equal(
						layer.pixels.length,
						width * height * 4,
						"buffer size follows dimensions",
					);
					for (let i = 0; i < layer.pixels.length; i += 4) {
						check.ok(
							source.has(
								((((((layer.pixels[i] as number) * 256 +
									layer.pixels[i + 1]) as number) *
									256 +
									layer.pixels[i + 2]) as number) *
									256 +
									layer.pixels[i + 3]) as number,
							),
							"output pixel is a verbatim source color",
						);
					}
				}
			});
		},
	},
	{
		name: "pixel-aware upscale matches nearest byte for byte",
		run: (check) => {
			forSeeds(SEEDS, (seed) => {
				const rng = createRng(seed);
				const width = nextInt(rng, 1, 6);
				const height = nextInt(rng, 1, 6);
				const canvas = createCanvas(width, height);
				const layer = addLayer(canvas, { id: "base" });
				for (let y = 0; y < height; y += 1) {
					for (let x = 0; x < width; x += 1) {
						setPixel(canvas, layer.id, x, y, randomColor(rng));
					}
				}
				const nextWidth = nextInt(rng, width, MAX_EDGE);
				const nextHeight = nextInt(rng, height, MAX_EDGE);
				const aware = cloneCanvas(canvas);
				const nearest = cloneCanvas(canvas);
				resize(aware, nextWidth, nextHeight, "pixel-aware");
				resize(nearest, nextWidth, nextHeight, "nearest");
				check.deepEqual(
					snapshot(aware),
					snapshot(nearest),
					"upscale paths agree",
				);
			});
		},
	},
	{
		name: "drawLine includes both endpoints and paints only in-bounds cells",
		run: (check) => {
			forSeeds(SEEDS, (seed) => {
				const rng = createRng(seed);
				const width = nextInt(rng, 1, MAX_EDGE);
				const height = nextInt(rng, 1, MAX_EDGE);
				const color: RGBA = {
					r: nextByte(rng),
					g: nextByte(rng),
					b: nextByte(rng),
					a: 255,
				};
				const x0 = nextInt(rng, 0, width - 1);
				const y0 = nextInt(rng, 0, height - 1);
				const x1 = nextInt(rng, 0, width - 1);
				const y1 = nextInt(rng, 0, height - 1);
				const first = blankCanvas(width, height);
				const second = blankCanvas(width, height);
				drawLine(first, "base", x0, y0, x1, y1, color);
				drawLine(second, "base", x0, y0, x1, y1, color);
				check.deepEqual(
					snapshot(first),
					snapshot(second),
					"same inputs give the same bitmap",
				);
				check.deepEqual(
					getPixel(first, "base", x0, y0),
					color,
					"start endpoint is painted",
				);
				check.deepEqual(
					getPixel(first, "base", x1, y1),
					color,
					"end endpoint is painted",
				);
				let painted = 0;
				for (let y = 0; y < height; y += 1) {
					for (let x = 0; x < width; x += 1) {
						const pixel = getPixel(first, "base", x, y);
						if (packedColor(pixel) === packedColor(color)) {
							painted += 1;
						} else {
							check.deepEqual(pixel, CLEAR, "only line cells are written");
						}
					}
				}
				check.ok(
					painted >= 1 && painted <= (width > height ? width : height),
					"bounded footprint",
				);
			});
		},
	},
	{
		name: "illegal coordinates and layer operations throw McAssetError without touching pixels",
		run: (check) => {
			forSeeds(SEEDS, (seed) => {
				const canvas = makeCanvas(createRng(seed), true);
				const before = snapshot(canvas);
				const id = (canvas.layers[0] as (typeof canvas.layers)[number]).id;
				const regionId = (canvas.regions[0] as (typeof canvas.regions)[number])
					.id;
				const color: RGBA = { r: 1, g: 2, b: 3, a: 4 };
				const badCoordinates: Array<[number, number, string]> = [
					[-1, 0, "OUT_OF_BOUNDS"],
					[0, -1, "OUT_OF_BOUNDS"],
					[canvas.width, 0, "OUT_OF_BOUNDS"],
					[0, canvas.height, "OUT_OF_BOUNDS"],
					[0.5, 0, "INVALID_COORDINATE"],
					[0, 0.5, "INVALID_COORDINATE"],
				];
				for (const [x, y, code] of badCoordinates) {
					check.throwsCode(
						() => setPixel(canvas, id, x, y, color),
						code,
						"bad pixel coordinate",
					);
				}
				check.throwsCode(
					() => setPixel(canvas, id, 0, 0, { r: 256, g: 0, b: 0, a: 0 }),
					"INVALID_COLOR",
				);
				check.throwsCode(
					() => setPixel(canvas, "ghost", 0, 0, color),
					"LAYER_NOT_FOUND",
				);
				check.throwsCode(() => getLayer(canvas, "ghost"), "LAYER_NOT_FOUND");
				check.throwsCode(() => addLayer(canvas, { id }), "DUPLICATE_LAYER_ID");
				check.throwsCode(
					() => duplicateLayer(canvas, id, { id }),
					"DUPLICATE_LAYER_ID",
				);
				check.throwsCode(() => reorderLayer(canvas, id, -1), "OUT_OF_BOUNDS");
				check.throwsCode(
					() => reorderLayer(canvas, id, canvas.layers.length),
					"OUT_OF_BOUNDS",
				);
				check.throwsCode(
					() => reorderLayer(canvas, id, 1.5),
					"INVALID_ARGUMENT",
				);
				check.throwsCode(() => mergeLayer(canvas, id, id), "INVALID_ARGUMENT");
				check.throwsCode(
					() =>
						replaceLayerPixels(
							canvas,
							id,
							new Uint8Array(canvas.width * canvas.height * 4 - 1),
						),
					"INVALID_DIMENSION",
				);
				check.throwsCode(
					() => setRegionValue(canvas, regionId, 0, 0, 2),
					"INVALID_ARGUMENT",
				);
				check.throwsCode(
					() =>
						replaceRegionMask(
							canvas,
							regionId,
							new Uint8Array(canvas.width * canvas.height - 1),
						),
					"INVALID_MASK_SIZE",
				);
				check.throwsCode(
					() => drawLine(canvas, id, 0, 0, canvas.width, canvas.height, color),
					"OUT_OF_BOUNDS",
				);
				check.deepEqual(
					snapshot(canvas),
					before,
					"every failed call is atomic",
				);
			});
		},
	},
	{
		name: "layer operations keep ids unique, order stable and flags intact",
		run: (check) => {
			forSeeds(SEEDS, (seed) => {
				const rng = createRng(seed);
				const canvas = makeCanvas(rng);
				const expected = canvas.layers.map(cloneLayerFlags);
				const operations = shuffle(rng, [
					"add",
					"duplicate",
					"remove",
					"reorder",
					"rename",
					"clear",
				]);
				const assertState = (): void => {
					const ids = canvas.layers.map((layer) => layer.id);
					check.deepEqual(
						ids,
						expected.map((layer) => layer.id),
						"bottom-to-top order",
					);
					check.equal(new Set(ids).size, ids.length, "ids are unique");
					check.deepEqual(
						canvas.layers.map(cloneLayerFlags),
						expected,
						"visibility, opacity and blend mode survive",
					);
					for (const layer of canvas.layers) {
						check.equal(
							layer.pixels.length,
							canvas.width * canvas.height * 4,
							"buffer size follows canvas",
						);
					}
				};
				assertState();
				for (const operation of operations) {
					if (operation === "add") {
						const layer = addLayer(canvas, {
							visible: chance(rng, 1, 2),
							opacity: pick(rng, OPACITIES),
						});
						check.ok(layer.id.length > 0, "new layer has an id");
						expected.push(cloneLayerFlags(layer));
					} else if (operation === "duplicate") {
						const index = nextInt(rng, 0, expected.length - 1);
						const sourceId = (expected[index] as LayerFlags).id;
						const source = getLayer(canvas, sourceId);
						const originalPixel = { ...getPixel(canvas, sourceId, 0, 0) };
						const copy = duplicateLayer(canvas, sourceId);
						check.deepEqual(
							Array.from(copy.pixels),
							Array.from(source.pixels),
							"copy starts with identical pixels",
						);
						setPixel(canvas, copy.id, 0, 0, CLEAR);
						check.deepEqual(
							getPixel(canvas, sourceId, 0, 0),
							originalPixel,
							"source is independent",
						);
						expected.splice(index + 1, 0, cloneLayerFlags(copy));
					} else if (operation === "remove") {
						if (expected.length <= 1) continue;
						const index = nextInt(rng, 0, expected.length - 1);
						removeLayer(canvas, (expected[index] as LayerFlags).id);
						expected.splice(index, 1);
					} else if (operation === "reorder") {
						const from = nextInt(rng, 0, expected.length - 1);
						const to = nextInt(rng, 0, expected.length - 1);
						reorderLayer(canvas, (expected[from] as LayerFlags).id, to);
						const moved = expected.splice(from, 1)[0] as LayerFlags;
						expected.splice(to, 0, moved);
					} else if (operation === "rename") {
						const id = pick(rng, expected).id;
						const name = string(rng, nextInt(rng, 1, 6), "abcXYZ0123");
						renameLayer(canvas, id, name);
						check.equal(getLayer(canvas, id).name, name, "rename keeps the id");
					} else {
						const id = pick(rng, expected).id;
						clearLayer(canvas, id);
						for (const byte of getLayer(canvas, id).pixels) {
							check.equal(byte, 0, "clearLayer zeroes every byte");
						}
					}
					assertState();
				}
			});
		},
	},
	{
		name: "selection resolution and evaluation stay read-only and follow set semantics",
		run: (check) => {
			forSeeds(SEEDS, (seed) => {
				const rng = createRng(seed);
				const canvas = makeCanvas(rng, true);
				const before = snapshot(canvas);
				const width = canvas.width;
				const height = canvas.height;
				const all = resolveSelection(canvas, undefined);
				check.equal(all.kind, "all", "omitted flag selects everything");
				check.equal(
					countSelectedPixels(all, canvas),
					width * height,
					"all count",
				);
				const allPoints = listSelectedPixels(all, canvas);
				check.equal(allPoints.length, width * height, "all enumeration length");
				check.deepEqual(
					allPoints[0],
					{ x: 0, y: 0 },
					"first point is top-left",
				);
				check.deepEqual(
					allPoints[allPoints.length - 1],
					{ x: width - 1, y: height - 1 },
					"last point is bottom-right",
				);

				const rectWidth = nextInt(rng, 1, width);
				const rectHeight = nextInt(rng, 1, height);
				const x = nextInt(rng, 0, width - rectWidth);
				const y = nextInt(rng, 0, height - rectHeight);
				const atom = `rect:${x},${y},${rectWidth},${rectHeight}`;
				const rectSelection = resolveSelection(canvas, atom);
				check.equal(rectSelection.kind, "rect", "rect kind");
				check.equal(
					countSelectedPixels(rectSelection, canvas),
					rectWidth * rectHeight,
					"rect count",
				);
				check.equal(
					listSelectedPixels(rectSelection, canvas).length,
					rectWidth * rectHeight,
					"rect enumeration",
				);
				check.ok(
					isPixelSelected(rectSelection, canvas, x, y),
					"rect top-left inside",
				);
				check.ok(
					isPixelSelected(
						rectSelection,
						canvas,
						x + rectWidth - 1,
						y + rectHeight - 1,
					),
					"rect bottom-right inside",
				);
				if (x > 0) {
					check.ok(
						!isPixelSelected(rectSelection, canvas, x - 1, y),
						"left of rect outside",
					);
				}
				if (y > 0) {
					check.ok(
						!isPixelSelected(rectSelection, canvas, x, y - 1),
						"above rect outside",
					);
				}

				const region = canvas.regions[0] as (typeof canvas.regions)[number];
				const regionSelection = resolveSelection(canvas, `region:${region.id}`);
				let selected = 0;
				for (const value of region.mask) {
					if (value === 1) selected += 1;
				}
				check.equal(
					countSelectedPixels(regionSelection, canvas),
					selected,
					"region count follows its mask",
				);

				const direct = evaluateSelectionExpr(canvas, atom);
				const invertedTwice = evaluateSelectionExpr(canvas, {
					op: "invert",
					operands: [{ op: "invert", operands: [atom] }],
				});
				check.equal(
					invertedTwice.count,
					direct.count,
					"double invert keeps the count",
				);
				check.ok(
					direct.mask.every(
						(value, index) => value === invertedTwice.mask[index],
					),
					"double invert keeps the mask",
				);
				check.deepEqual(
					snapshot(canvas),
					before,
					"selection never writes pixels, masks or dimensions",
				);
			});
		},
	},
	{
		name: "drawLine paints the same bitmap from either endpoint order",
		run: (check) => {
			const color: RGBA = { r: 9, g: 8, b: 7, a: 255 };
			for (let width = 1; width <= 4; width += 1) {
				for (let height = 1; height <= 4; height += 1) {
					for (let x0 = 0; x0 < width; x0 += 1) {
						for (let y0 = 0; y0 < height; y0 += 1) {
							for (let x1 = 0; x1 < width; x1 += 1) {
								for (let y1 = 0; y1 < height; y1 += 1) {
									const forward = blankCanvas(width, height);
									const backward = blankCanvas(width, height);
									drawLine(forward, "base", x0, y0, x1, y1, color);
									drawLine(backward, "base", x1, y1, x0, y0, color);
									check.deepEqual(
										snapshot(backward),
										snapshot(forward),
										`${width}x${height} (${x0},${y0})<->(${x1},${y1})`,
									);
								}
							}
						}
					}
				}
			}
		},
	},
];
