import {
	addLayer,
	addRegion,
	createCanvas,
	getLayer,
	getPixel,
	getRegion,
	setPixel,
	setRegionValue,
} from "../../src/core/canvas.ts";
import {
	BUILTIN_MATERIAL_IDS,
	getMaterial,
	getMaterialPalette,
} from "../../src/core/material.ts";
import {
	type FamilyRole,
	mapRoleToBand,
	type RecolorBand,
	recolorColor,
	recolorLayer,
	recolorLayerByFamily,
} from "../../src/core/recolor.ts";
import type { PaletteRole, PixelCanvas, RGBA } from "../../src/core/types.ts";
import {
	bytes,
	chance,
	createRng,
	forSeeds,
	nextByte,
	nextInt,
	pick,
	string,
} from "../support/property.ts";
import type { CaseCheck } from "./model-cases.ts";

/**
 * Property coverage for the material / recolor state machine. Only the
 * documented invariants are asserted: registry deep-copy stability, explicit
 * role idempotence, byte-identical replay, output membership in the target
 * palette or ramp, and untouched A=0 and out-of-scope pixels. Luminance-path
 * idempotence is deliberately NOT asserted: recoloring a ramp color can land
 * in a different luminance band on the next call.
 */
const SEEDS = 20;
const ROLES: readonly PaletteRole[] = [
	"shadow",
	"dark",
	"base",
	"light",
	"highlight",
	"outline",
	"accent",
	"custom",
];
const FAMILY_ROLES: readonly FamilyRole[] = [
	"outline",
	"shadow",
	"dark",
	"base",
	"light",
	"highlight",
];

function keyOf(color: RGBA): string {
	return `${color.r},${color.g},${color.b},${color.a}`;
}

function isByteColor(color: RGBA): boolean {
	return [color.r, color.g, color.b, color.a].every(
		(channel) => Number.isInteger(channel) && channel >= 0 && channel <= 255,
	);
}

function randomColor(rng: ReturnType<typeof createRng>, opaque: boolean): RGBA {
	return {
		r: nextByte(rng),
		g: nextByte(rng),
		b: nextByte(rng),
		a: opaque ? 255 : nextByte(rng),
	};
}

function targetColor(materialId: string, band: RecolorBand): RGBA {
	const entry = getMaterialPalette(materialId).entries.find(
		(candidate) => candidate.role === band,
	);
	if (entry === undefined) {
		throw new Error(`material ${materialId} misses the ${band} role`);
	}
	return { ...entry.color };
}

function snapshot(canvas: PixelCanvas, layerId: string): Uint8Array {
	return getLayer(canvas, layerId).pixels.slice();
}

function readColor(pixels: Uint8Array, cell: number): RGBA {
	const base = cell * 4;
	return {
		r: pixels[base] as number,
		g: pixels[base + 1] as number,
		b: pixels[base + 2] as number,
		a: pixels[base + 3] as number,
	};
}

function buffersEqual(left: Uint8Array, right: Uint8Array): boolean {
	if (left.length !== right.length) return false;
	for (let index = 0; index < left.length; index += 1) {
		if (left[index] !== right[index]) return false;
	}
	return true;
}

/** Build two identical canvases so replay can be compared byte for byte. */
function pairedCanvases(
	width: number,
	height: number,
	pixels: Uint8Array,
): Array<{ canvas: PixelCanvas; layerId: string }> {
	return [0, 1].map(() => {
		const canvas = createCanvas(width, height);
		const layer = addLayer(canvas, { id: "paint" });
		for (let cell = 0; cell < width * height; cell += 1) {
			setPixel(
				canvas,
				layer.id,
				cell % width,
				Math.floor(cell / width),
				readColor(pixels, cell),
			);
		}
		return { canvas, layerId: layer.id };
	});
}

const BAD_RAMPS: readonly Partial<Record<FamilyRole, RGBA | string>>[] = [
	{},
	{ base: "#zzzzzz" },
	{ base: "#12345" },
	{ light: "#112233" },
	{ base: { r: 1, g: 2, b: 3, a: 255 }, outline: "red" },
];

export const PROPERTY_RECOLOR_CASES: readonly {
	name: string;
	run(check: CaseCheck): void;
}[] = [
	{
		name: "material reads are stable, byte-valid and mutation-isolated across seeded ids",
		run(check) {
			forSeeds(SEEDS, (seed) => {
				const rng = createRng(seed);
				const id = pick(rng, BUILTIN_MATERIAL_IDS);
				const first = getMaterial(id);
				const second = getMaterial(id);
				check.equal(first.id, id, `seed ${seed}: id`);
				check.deepEqual(first, second, `seed ${seed}: repeat read`);
				check.equal(
					first.palette.entries.length,
					7,
					`seed ${seed}: seven roles`,
				);
				const seen = new Set<string>();
				for (const entry of first.palette.entries) {
					check.ok(entry.id.length > 0, `seed ${seed}: empty entry id`);
					check.ok(!seen.has(entry.id), `seed ${seed}: duplicate entry id`);
					seen.add(entry.id);
					check.ok(isByteColor(entry.color), `seed ${seed}: bad RGBA bytes`);
				}
				for (const band of ["shadow", "base", "highlight"] as const) {
					check.ok(
						first.palette.entries.some((entry) => entry.role === band),
						`seed ${seed}: missing ${band}`,
					);
				}
				const firstEntry = first.palette.entries[0] as { color: RGBA };
				firstEntry.color.r = (firstEntry.color.r + 1) % 256;
				check.deepEqual(
					getMaterial(id),
					second,
					`seed ${seed}: mutation leaked`,
				);
				const unknown = `zzz-${string(rng, 5, "abcdefghijklmnopqrstuvwxyz0123456789")}`;
				check.throwsCode(
					() => getMaterial(unknown),
					"INVALID_ARGUMENT",
					`seed ${seed}: unknown material`,
				);
			});
		},
	},
	{
		name: "recolorColor is deterministic, band-bound and idempotent for explicit roles",
		run(check) {
			forSeeds(SEEDS, (seed) => {
				const rng = createRng(seed);
				const id = pick(rng, BUILTIN_MATERIAL_IDS);
				const role = pick(rng, ROLES);
				const color = randomColor(rng, false);
				const first = recolorColor(color, role, id);
				check.deepEqual(
					first,
					recolorColor(color, role, id),
					`seed ${seed}: replay`,
				);
				if (color.a === 0) {
					check.deepEqual(first, color, `seed ${seed}: A=0 kept`);
					check.deepEqual(
						recolorColor(first, role, id),
						first,
						`seed ${seed}: A=0 idempotence`,
					);
					return;
				}
				const band = mapRoleToBand(role);
				if (band === "keep") {
					check.deepEqual(first, color, `seed ${seed}: keep role`);
				} else {
					check.deepEqual(
						first,
						targetColor(id, band),
						`seed ${seed}: ${role} maps to ${band}`,
					);
				}
				check.deepEqual(
					recolorColor(first, role, id),
					first,
					`seed ${seed}: explicit role idempotence`,
				);
				const byLuminance = recolorColor(color, undefined, id);
				check.deepEqual(
					byLuminance,
					recolorColor(color, undefined, id),
					`seed ${seed}: luminance replay`,
				);
				const members = new Set(
					getMaterialPalette(id).entries.map((entry) => keyOf(entry.color)),
				);
				check.ok(
					members.has(keyOf(byLuminance)),
					`seed ${seed}: luminance output outside the material palette`,
				);
			});
		},
	},
	{
		name: "roleless full-layer recolor replays byte-identically and emits palette members",
		run(check) {
			forSeeds(SEEDS, (seed) => {
				const rng = createRng(seed);
				const width = nextInt(rng, 1, 16);
				const height = nextInt(rng, 1, 16);
				const pixels = bytes(rng, width * height * 4);
				for (let cell = 0; cell < width * height; cell += 1) {
					pixels[cell * 4 + 3] = 255;
				}
				const [first, second] = pairedCanvases(width, height, pixels);
				const id = pick(rng, BUILTIN_MATERIAL_IDS);
				const report = recolorLayer(first.canvas, first.layerId, id);
				recolorLayer(second.canvas, second.layerId, id);
				check.ok(
					buffersEqual(
						snapshot(first.canvas, first.layerId),
						snapshot(second.canvas, second.layerId),
					),
					`seed ${seed}: replay diverged`,
				);
				const members = new Set(
					getMaterialPalette(id).entries.map((entry) => keyOf(entry.color)),
				);
				const after = snapshot(first.canvas, first.layerId);
				for (let cell = 0; cell < width * height; cell += 1) {
					check.ok(
						members.has(keyOf(readColor(after, cell))),
						`seed ${seed}: pixel ${cell} outside the material palette`,
					);
				}
				check.ok(report.pixelsChanged >= 0, `seed ${seed}: invalid report`);
			});
		},
	},
	{
		name: "region-scoped recolor preserves out-of-region bytes, A=0 hidden RGB and the mask",
		run(check) {
			forSeeds(SEEDS, (seed) => {
				const rng = createRng(seed);
				const width = nextInt(rng, 2, 16);
				const height = nextInt(rng, 2, 16);
				const pixels = bytes(rng, width * height * 4);
				for (let cell = 0; cell < width * height; cell += 1) {
					if (chance(rng, 1, 3)) pixels[cell * 4 + 3] = 0;
				}
				const [first, second] = pairedCanvases(width, height, pixels);
				const firstRegion = addRegion(first.canvas, { id: "blade" });
				const secondRegion = addRegion(second.canvas, { id: "blade" });
				const inside = new Set<number>();
				for (let cell = 0; cell < width * height; cell += 1) {
					if (!chance(rng, 1, 2)) continue;
					inside.add(cell);
					const x = cell % width;
					const y = Math.floor(cell / width);
					setRegionValue(first.canvas, firstRegion.id, x, y, 1);
					setRegionValue(second.canvas, secondRegion.id, x, y, 1);
				}
				const maskBefore = getRegion(first.canvas, firstRegion.id).mask.slice();
				const before = snapshot(first.canvas, first.layerId);
				const id = pick(rng, BUILTIN_MATERIAL_IDS);
				recolorLayer(first.canvas, first.layerId, id, {
					regionId: firstRegion.id,
				});
				recolorLayer(second.canvas, second.layerId, id, {
					regionId: secondRegion.id,
				});
				check.ok(
					buffersEqual(
						snapshot(first.canvas, first.layerId),
						snapshot(second.canvas, second.layerId),
					),
					`seed ${seed}: replay diverged`,
				);
				const after = snapshot(first.canvas, first.layerId);
				for (let cell = 0; cell < width * height; cell += 1) {
					if (!inside.has(cell) || before[cell * 4 + 3] === 0) {
						check.deepEqual(
							readColor(after, cell),
							readColor(before, cell),
							`seed ${seed}: pixel ${cell} should stay byte-identical`,
						);
					}
				}
				check.deepEqual(
					Array.from(getRegion(first.canvas, firstRegion.id).mask),
					Array.from(maskBefore),
					`seed ${seed}: mask mutated`,
				);
			});
		},
	},
	{
		name: "family recolor replays byte-identically and emits only ramp colors outside A=0",
		run(check) {
			forSeeds(SEEDS, (seed) => {
				const rng = createRng(seed);
				const width = nextInt(rng, 2, 16);
				const height = nextInt(rng, 2, 16);
				const pixels = bytes(rng, width * height * 4);
				for (let cell = 0; cell < width * height; cell += 1) {
					if (chance(rng, 1, 3)) pixels[cell * 4 + 3] = 0;
				}
				const ramp = {} as Record<FamilyRole, RGBA>;
				for (const role of FAMILY_ROLES) ramp[role] = randomColor(rng, true);
				const [first, second] = pairedCanvases(width, height, pixels);
				recolorLayerByFamily(first.canvas, first.layerId, "custom", { ramp });
				recolorLayerByFamily(second.canvas, second.layerId, "custom", { ramp });
				check.ok(
					buffersEqual(
						snapshot(first.canvas, first.layerId),
						snapshot(second.canvas, second.layerId),
					),
					`seed ${seed}: replay diverged`,
				);
				const members = new Set(FAMILY_ROLES.map((role) => keyOf(ramp[role])));
				const after = snapshot(first.canvas, first.layerId);
				for (let cell = 0; cell < width * height; cell += 1) {
					if (pixels[cell * 4 + 3] === 0) {
						check.deepEqual(
							readColor(after, cell),
							readColor(pixels, cell),
							`seed ${seed}: A=0 pixel ${cell} changed`,
						);
					} else {
						check.ok(
							members.has(keyOf(readColor(after, cell))),
							`seed ${seed}: pixel ${cell} outside the family ramp`,
						);
					}
				}
			});
		},
	},
	{
		name: "unknown material ids, styles and malformed ramps throw McAssetError",
		run(check) {
			forSeeds(SEEDS, (seed) => {
				const rng = createRng(seed);
				const unknown = `zzz-${string(rng, 5, "abcdefghijklmnopqrstuvwxyz0123456789")}`;
				const color = randomColor(rng, false);
				const badRamp = pick(rng, BAD_RAMPS);
				const canvas = createCanvas(2, 1);
				const layer = addLayer(canvas, { id: "paint" });
				setPixel(canvas, layer.id, 0, 0, color);
				check.throwsCode(
					() => getMaterial(unknown),
					"INVALID_ARGUMENT",
					`seed ${seed}: getMaterial`,
				);
				check.throwsCode(
					() => getMaterialPalette(unknown),
					"INVALID_ARGUMENT",
					`seed ${seed}: getMaterialPalette`,
				);
				check.throwsCode(
					() => recolorColor(color, undefined, unknown),
					"INVALID_ARGUMENT",
					`seed ${seed}: recolorColor`,
				);
				check.throwsCode(
					() =>
						recolorLayerByFamily(canvas, layer.id, "custom", {
							ramp: badRamp,
						}),
					"INVALID_ARGUMENT",
					`seed ${seed}: malformed ramp`,
				);
				check.throwsCode(
					() =>
						recolorLayerByFamily(canvas, layer.id, "custom", {
							style: unknown,
						}),
					"INVALID_ARGUMENT",
					`seed ${seed}: unknown style`,
				);
				check.deepEqual(
					getPixel(canvas, layer.id, 0, 0),
					color,
					`seed ${seed}: failed calls wrote nothing`,
				);
			});
		},
	},
];
