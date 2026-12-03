import {
	applyMat3,
	createRasterTarget,
	DEPTH_EMPTY,
	type FixedVec3,
	type FragmentSink,
	ISOMETRIC_DIRECTIONS,
	projectIsometric,
	projectOrthographic,
	type RasterVertex,
	rasterizeQuad,
	rasterizeQuadFragments,
	rasterizeTriangle,
	rotationMatrix,
	SUBPIXEL,
	toSubpixel,
} from "../../src/model/geometry/index.ts";
import {
	createRng,
	forSeeds,
	nextByte,
	nextInt,
	pick,
	type Rng,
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

/** Fixed seed count for every property, well inside the time budget. */
const SEED_COUNT = 24;
/** Panels stay at 32 px; generated subpixel coordinates may sit outside them. */
const PANEL = 32;

const AXES = ["x", "y", "z"] as const;
const ORTHOGRAPHIC_VIEWS = ["front", "right", "top"] as const;

function squaredLength(v: FixedVec3): number {
	return v[0] * v[0] + v[1] * v[1] + v[2] * v[2];
}

function isFiniteInteger(value: number): boolean {
	return Number.isInteger(value) && Number.isFinite(value);
}

function finiteIntegers(values: readonly number[]): boolean {
	return values.every(isFiniteInteger);
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
	if (a.length !== b.length) return false;
	for (let index = 0; index < a.length; index += 1) {
		if (a[index] !== b[index]) return false;
	}
	return true;
}

function sameDepths(a: Int32Array, b: Int32Array): boolean {
	if (a.length !== b.length) return false;
	for (let index = 0; index < a.length; index += 1) {
		if (a[index] !== b[index]) return false;
	}
	return true;
}

function validPixels(pixels: Uint8Array): boolean {
	for (let index = 0; index < pixels.length; index += 1) {
		const byte = pixels[index] as number;
		if (!isFiniteInteger(byte) || byte < 0 || byte > 255) return false;
	}
	return true;
}

function validDepths(depth: Int32Array): boolean {
	for (let index = 0; index < depth.length; index += 1) {
		if (!isFiniteInteger(depth[index] as number)) return false;
	}
	return true;
}

function randomVector(rng: Rng, bound: number): FixedVec3 {
	return [
		nextInt(rng, -bound, bound),
		nextInt(rng, -bound, bound),
		nextInt(rng, -bound, bound),
	];
}

/** A vertex in 1/16 px covering the panel and a band just outside each edge. */
function randomVertex(rng: Rng): RasterVertex {
	return {
		x: nextInt(rng, -2 * SUBPIXEL, (PANEL + 2) * SUBPIXEL),
		y: nextInt(rng, -2 * SUBPIXEL, (PANEL + 2) * SUBPIXEL),
		z: nextInt(rng, -100000, 100000),
		u: nextInt(rng, -256, 16 * 256 + 256),
		v: nextInt(rng, -256, 16 * 256 + 256),
	};
}

function opaqueColor(rng: Rng): readonly [number, number, number, number] {
	return [nextByte(rng), nextByte(rng), nextByte(rng), 255];
}

export const GEOMETRY_PROPERTY_CASES: PropertyCase[] = [
	{
		name: "four quarter turns return the original vector with integer coordinates and the same squared length",
		run(check) {
			forSeeds(SEED_COUNT, (seed) => {
				const rng = createRng(seed);
				const vector = randomVector(rng, 2048);
				const axis = pick(rng, AXES);
				const turns = pick(rng, [1, 2, 3]);
				const matrix = rotationMatrix(axis, 90000 * turns);
				const length = squaredLength(vector);
				let current = vector;
				for (let step = 1; step <= 4; step += 1) {
					current = applyMat3(matrix, current);
					check.ok(
						finiteIntegers(current),
						`seed ${seed}: step ${step} of ${axis} ${turns * 90} deg stayed integral: ${current.join(",")}`,
					);
					check.equal(
						squaredLength(current),
						length,
						`seed ${seed}: step ${step} preserved the integer squared length`,
					);
				}
				check.deepEqual(
					[...current],
					[...vector],
					`seed ${seed}: four ${turns * 90}-degree turns about ${axis} are the identity`,
				);
				check.deepEqual(
					[...applyMat3(rotationMatrix(axis, 360000), vector)],
					[...vector],
					`seed ${seed}: a full turn about ${axis} is the identity`,
				);
			});
		},
	},
	{
		name: "projections and subpixel placement stay finite integers and repeat exactly",
		run(check) {
			forSeeds(SEED_COUNT, (seed) => {
				const rng = createRng(seed);
				const vector = randomVector(rng, 1024);
				const viewport = {
					scale: 128,
					offsetX: 64 * SUBPIXEL,
					offsetY: 64 * SUBPIXEL,
				};
				for (const view of ORTHOGRAPHIC_VIEWS) {
					const point = projectOrthographic(view, vector);
					const triple = [point.x, point.y, point.depth];
					check.ok(
						finiteIntegers(triple),
						`seed ${seed}: ${view} projection is an integer triple: ${triple.join(",")}`,
					);
					const again = projectOrthographic(view, vector);
					check.deepEqual(
						[again.x, again.y, again.depth],
						triple,
						`seed ${seed}: ${view} projection is deterministic`,
					);
				}
				for (const direction of ISOMETRIC_DIRECTIONS) {
					const point = projectIsometric(vector, direction);
					const triple = [point.x, point.y, point.depth];
					check.ok(
						finiteIntegers(triple),
						`seed ${seed}: ${direction} projection is an integer triple: ${triple.join(",")}`,
					);
					const sub = toSubpixel(point, viewport);
					check.ok(
						finiteIntegers([sub.x, sub.y, sub.z]),
						`seed ${seed}: ${direction} subpixel placement is integral: ${sub.x},${sub.y},${sub.z}`,
					);
					check.deepEqual(
						toSubpixel(point, viewport),
						sub,
						`seed ${seed}: ${direction} subpixel placement is deterministic`,
					);
				}
			});
		},
	},
	{
		name: "sampled triangle and quad fragments stay inside the panel and carry finite integer payloads",
		run(check) {
			forSeeds(SEED_COUNT, (seed) => {
				const rng = createRng(seed);
				const color = opaqueColor(rng);
				const quad = [
					randomVertex(rng),
					randomVertex(rng),
					randomVertex(rng),
					randomVertex(rng),
				] as const;
				const sink: FragmentSink = (pixel, depth, fragment) => {
					check.ok(
						isFiniteInteger(pixel) && pixel >= 0 && pixel < PANEL * PANEL,
						`seed ${seed}: quad fragment index ${pixel} is inside the ${PANEL}x${PANEL} panel`,
					);
					check.ok(
						isFiniteInteger(depth),
						`seed ${seed}: quad fragment depth ${depth} is a finite integer`,
					);
					check.ok(
						fragment.length === 4 &&
							fragment.every(
								(channel) =>
									isFiniteInteger(channel) && channel >= 0 && channel <= 255,
							),
						`seed ${seed}: quad fragment colour is four RGBA bytes`,
					);
				};
				rasterizeQuadFragments(
					PANEL,
					PANEL,
					quad[0],
					quad[1],
					quad[2],
					quad[3],
					{ color },
					sink,
				);
				const triangle = [
					randomVertex(rng),
					randomVertex(rng),
					randomVertex(rng),
				] as const;
				rasterizeQuadFragments(
					PANEL,
					PANEL,
					triangle[0],
					triangle[1],
					triangle[2],
					triangle[2],
					{ color },
					(pixel, depth, fragment) => {
						check.ok(
							isFiniteInteger(pixel) && pixel >= 0 && pixel < PANEL * PANEL,
							`seed ${seed}: triangle fragment index ${pixel} is inside the panel`,
						);
						check.ok(
							isFiniteInteger(depth) && finiteIntegers([...fragment]),
							`seed ${seed}: triangle fragment payload is integral`,
						);
					},
				);
			});
		},
	},
	{
		name: "identical triangle and quad draws produce byte-identical raster targets",
		run(check) {
			forSeeds(SEED_COUNT, (seed) => {
				const rng = createRng(seed);
				const color = opaqueColor(rng);
				const quad = [
					randomVertex(rng),
					randomVertex(rng),
					randomVertex(rng),
					randomVertex(rng),
				] as const;
				const triangle = [
					randomVertex(rng),
					randomVertex(rng),
					randomVertex(rng),
				] as const;
				const first = createRasterTarget(PANEL, PANEL);
				const second = createRasterTarget(PANEL, PANEL);
				for (const target of [first, second]) {
					rasterizeQuad(target, quad[0], quad[1], quad[2], quad[3], { color });
					rasterizeTriangle(target, triangle[0], triangle[1], triangle[2], {
						color,
					});
				}
				check.ok(
					validPixels(first.pixels),
					`seed ${seed}: quad/triangle pixels are RGBA bytes`,
				);
				check.ok(
					validDepths(first.depth),
					`seed ${seed}: quad/triangle depths are integers`,
				);
				check.ok(
					sameBytes(first.pixels, second.pixels),
					`seed ${seed}: two draws produced byte-identical pixels`,
				);
				check.ok(
					sameDepths(first.depth, second.depth),
					`seed ${seed}: two draws produced an identical depth buffer`,
				);
				// Only the pixels sampled as fragments may ever be written.
				const sampled = new Set<number>();
				rasterizeQuadFragments(
					PANEL,
					PANEL,
					quad[0],
					quad[1],
					quad[2],
					quad[3],
					{ color },
					(pixel) => {
						sampled.add(pixel);
					},
				);
				rasterizeQuadFragments(
					PANEL,
					PANEL,
					triangle[0],
					triangle[1],
					triangle[2],
					triangle[2],
					{ color },
					(pixel) => {
						sampled.add(pixel);
					},
				);
				let unsampledWrites = 0;
				for (let pixel = 0; pixel < PANEL * PANEL; pixel += 1) {
					if (
						(first.depth[pixel] as number) !== DEPTH_EMPTY &&
						!sampled.has(pixel)
					) {
						unsampledWrites += 1;
					}
				}
				check.equal(
					unsampledWrites,
					0,
					`seed ${seed}: every written pixel came from an in-panel fragment`,
				);
			});
		},
	},
];
