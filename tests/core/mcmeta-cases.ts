import { McAssetError } from "../../src/core/errors.ts";
import {
	checkAnimationFrameIndices,
	computeCycleLcm,
	deriveAnimationCycle,
	deriveAnimationGeometry,
	deriveNineSliceRegions,
	extractAnimationSection,
	extractGuiScaling,
	extractTextureSection,
	mipmapCutoutMeanWarning,
	NINE_SLICE_GUIDE,
	nineSliceGeometryError,
	paintNineSliceGuides,
	parseMcmetaText,
} from "../../src/core/mcmeta.ts";

/** Runner-agnostic assertion surface: bun:test and node:test entries adapt to this. */
export interface CaseCheck {
	equal(actual: unknown, expected: unknown, message?: string): void;
	deepEqual(actual: unknown, expected: unknown, message?: string): void;
	ok(value: unknown, message?: string): void;
	fail(message: string): never;
	throwsCode(fn: () => unknown, code: string, message?: string): void;
}

function throwsCode(check: CaseCheck, fn: () => unknown, code: string): void {
	try {
		fn();
	} catch (error) {
		if (error instanceof McAssetError && error.code === code) {
			return;
		}
		check.fail(
			`expected McAssetError(${code}) but got ${error instanceof McAssetError ? error.code : String(error)}`,
		);
	}
	check.fail(`expected McAssetError(${code}) but nothing was thrown`);
}

export interface McmetaCase {
	name: string;
	run(check: CaseCheck): void;
}

const NINE_SLICE_DOC = JSON.stringify({
	gui: {
		scaling: {
			type: "nine_slice",
			width: 16,
			height: 16,
			border: { left: 4, top: 4, right: 4, bottom: 4 },
			stretch_inner: false,
		},
	},
});

export const MCMETA_CASES: McmetaCase[] = [
	{
		name: "nine_slice scaling parses with border and stretch_inner false",
		run: (check) => {
			const scaling = extractGuiScaling(parseMcmetaText(NINE_SLICE_DOC));
			check.equal(scaling.kind, "nine_slice", "kind");
			if (scaling.kind === "nine_slice") {
				check.equal(scaling.width, 16, "design width");
				check.equal(scaling.height, 16, "design height");
				check.deepEqual(
					scaling.border,
					{ left: 4, top: 4, right: 4, bottom: 4 },
					"border",
				);
				check.equal(scaling.stretchInner, false, "stretchInner");
			} else {
				check.fail("expected nine_slice scaling");
			}
		},
	},
	{
		name: "top-level scaling is accepted when no gui section exists",
		run: (check) => {
			const doc = parseMcmetaText(
				JSON.stringify({
					scaling: {
						type: "nine_slice",
						width: 16,
						height: 16,
						border: { left: 1, top: 2, right: 3, bottom: 4 },
					},
				}),
			);
			const scaling = extractGuiScaling(doc);
			check.equal(scaling.kind, "nine_slice", "kind");
			if (scaling.kind === "nine_slice") {
				check.equal(scaling.width, 16, "design width");
				check.equal(scaling.height, 16, "design height");
				check.deepEqual(
					scaling.border,
					{ left: 1, top: 2, right: 3, bottom: 4 },
					"border",
				);
				check.equal(scaling.stretchInner, false, "stretchInner defaults false");
			} else {
				check.fail("expected nine_slice scaling");
			}
		},
	},
	{
		name: "missing scaling reports none",
		run: (check) => {
			check.deepEqual(
				extractGuiScaling(parseMcmetaText(JSON.stringify({ gui: {} }))),
				{ kind: "none" },
				"empty gui section",
			);
			check.deepEqual(
				extractGuiScaling(parseMcmetaText(JSON.stringify({}))),
				{ kind: "none" },
				"empty document",
			);
		},
	},
	{
		name: "stretch reports its kind without design dimensions",
		run: (check) => {
			const scaling = extractGuiScaling(
				parseMcmetaText(
					JSON.stringify({ gui: { scaling: { type: "stretch" } } }),
				),
			);
			check.equal(scaling.kind, "stretch", "stretch kind");
		},
	},
	{
		name: "tile reports its kind with design dimensions",
		run: (check) => {
			const scaling = extractGuiScaling(
				parseMcmetaText(
					JSON.stringify({
						gui: { scaling: { type: "tile", width: 16, height: 16 } },
					}),
				),
			);
			check.equal(scaling.kind, "tile", "tile kind");
			if (scaling.kind === "tile") {
				check.equal(scaling.width, 16, "design width");
				check.equal(scaling.height, 16, "design height");
			} else {
				check.fail("expected tile scaling");
			}
		},
	},
	{
		name: "stretch_inner true is parsed and reported, never applied",
		run: (check) => {
			const scaling = extractGuiScaling(
				parseMcmetaText(
					JSON.stringify({
						gui: {
							scaling: {
								type: "nine_slice",
								width: 16,
								height: 16,
								border: { left: 4, top: 4, right: 4, bottom: 4 },
								stretch_inner: true,
							},
						},
					}),
				),
			);
			check.equal(scaling.kind, "nine_slice", "kind");
			if (scaling.kind === "nine_slice") {
				check.equal(scaling.stretchInner, true, "stretchInner reported true");
			} else {
				check.fail("expected nine_slice scaling");
			}
		},
	},
	{
		name: "integer border expands to four equal sides",
		run: (check) => {
			const scaling = extractGuiScaling(
				parseMcmetaText(
					JSON.stringify({
						gui: {
							scaling: {
								type: "nine_slice",
								width: 16,
								height: 16,
								border: 3,
							},
						},
					}),
				),
			);
			check.equal(scaling.kind, "nine_slice", "kind");
			if (scaling.kind === "nine_slice") {
				check.deepEqual(
					scaling.border,
					{ left: 3, top: 3, right: 3, bottom: 3 },
					"integer border expands",
				);
			} else {
				check.fail("expected nine_slice scaling");
			}
		},
	},
	{
		name: "tile and nine_slice need positive integer design dimensions",
		run: (check) => {
			const badDimensions: unknown[] = [
				{},
				{ width: 16 },
				{ height: 16 },
				{ width: 0, height: 16 },
				{ width: 16, height: -1 },
				{ width: 1.5, height: 16 },
				{ width: "16", height: 16 },
			];
			for (const type of ["tile", "nine_slice"]) {
				for (const dims of badDimensions) {
					throwsCode(
						check,
						() =>
							extractGuiScaling(
								parseMcmetaText(
									JSON.stringify({
										gui: {
											scaling: {
												type,
												...(dims as Record<string, unknown>),
												border: { left: 1, top: 1, right: 1, bottom: 1 },
											},
										},
									}),
								),
							),
						"INVALID_MCMETA",
					);
				}
			}
		},
	},
	{
		name: "malformed mcmeta text is INVALID_MCMETA",
		run: (check) => {
			throwsCode(check, () => parseMcmetaText("{not json"), "INVALID_MCMETA");
			throwsCode(check, () => parseMcmetaText("[1,2]"), "INVALID_MCMETA");
			throwsCode(check, () => parseMcmetaText("42"), "INVALID_MCMETA");
			throwsCode(
				check,
				() =>
					extractGuiScaling(
						parseMcmetaText(
							JSON.stringify({ gui: { scaling: { type: "stretchy" } } }),
						),
					),
				"INVALID_MCMETA",
			);
			throwsCode(
				check,
				() =>
					extractGuiScaling(
						parseMcmetaText(JSON.stringify({ gui: { scaling: {} } })),
					),
				"INVALID_MCMETA",
			);
			throwsCode(
				check,
				() =>
					extractGuiScaling(
						parseMcmetaText(JSON.stringify({ gui: { scaling: 7 } })),
					),
				"INVALID_MCMETA",
			);
		},
	},
	{
		name: "bad border values are INVALID_MCMETA",
		run: (check) => {
			const badBorders: unknown[] = [
				{ left: -1, top: 4, right: 4, bottom: 4 },
				{ left: 1.5, top: 4, right: 4, bottom: 4 },
				{ left: 4, top: 4, right: 4 },
				{ left: "4", top: 4, right: 4, bottom: 4 },
				undefined,
				"4",
				-1,
				1.5,
			];
			for (const border of badBorders) {
				throwsCode(
					check,
					() =>
						extractGuiScaling(
							parseMcmetaText(
								JSON.stringify({
									gui: {
										scaling: {
											type: "nine_slice",
											width: 16,
											height: 16,
											border,
										},
									},
								}),
							),
						),
					"INVALID_MCMETA",
				);
			}
			throwsCode(
				check,
				() =>
					extractGuiScaling(
						parseMcmetaText(
							JSON.stringify({
								gui: {
									scaling: {
										type: "nine_slice",
										width: 16,
										height: 16,
										border: { left: 4, top: 4, right: 4, bottom: 4 },
										stretch_inner: "yes",
									},
								},
							}),
						),
					),
				"INVALID_MCMETA",
			);
		},
	},
	{
		name: "16x16 border 4 derives the nine frozen regions",
		run: (check) => {
			const regions = deriveNineSliceRegions(16, 16, {
				left: 4,
				top: 4,
				right: 4,
				bottom: 4,
			});
			check.deepEqual(
				regions,
				{
					topLeft: { x: 0, y: 0, width: 4, height: 4 },
					top: { x: 4, y: 0, width: 8, height: 4 },
					topRight: { x: 12, y: 0, width: 4, height: 4 },
					left: { x: 0, y: 4, width: 4, height: 8 },
					center: { x: 4, y: 4, width: 8, height: 8 },
					right: { x: 12, y: 4, width: 4, height: 8 },
					bottomLeft: { x: 0, y: 12, width: 4, height: 4 },
					bottom: { x: 4, y: 12, width: 8, height: 4 },
					bottomRight: { x: 12, y: 12, width: 4, height: 4 },
				},
				"frozen nine regions",
			);
		},
	},
	{
		name: "border geometry rejects equality and overflow",
		run: (check) => {
			check.equal(
				nineSliceGeometryError(16, 16, {
					left: 4,
					top: 4,
					right: 4,
					bottom: 4,
				}),
				undefined,
				"fitting border is quiet",
			);
			check.ok(
				typeof nineSliceGeometryError(16, 16, {
					left: 8,
					top: 4,
					right: 8,
					bottom: 4,
				}) === "string",
				"exact horizontal fit is an error",
			);
			check.ok(
				typeof nineSliceGeometryError(16, 16, {
					left: 4,
					top: 8,
					right: 4,
					bottom: 8,
				}) === "string",
				"exact vertical fit is an error",
			);
			check.ok(
				typeof nineSliceGeometryError(16, 16, {
					left: 9,
					top: 4,
					right: 8,
					bottom: 4,
				}) === "string",
				"horizontal overflow reports",
			);
			check.ok(
				typeof nineSliceGeometryError(16, 16, {
					left: 4,
					top: 9,
					right: 4,
					bottom: 8,
				}) === "string",
				"vertical overflow reports",
			);
		},
	},
	{
		name: "guide paint marks four 1px lines and leaves other pixels alone",
		run: (check) => {
			check.deepEqual(
				{ ...NINE_SLICE_GUIDE },
				{ r: 255, g: 0, b: 255, a: 255 },
				"frozen guide color",
			);
			const width = 8;
			const height = 8;
			const pixels = new Uint8Array(width * height * 4).fill(7);
			paintNineSliceGuides(pixels, width, height, {
				left: 2,
				top: 2,
				right: 2,
				bottom: 2,
			});
			const at = (x: number, y: number): number[] => [
				...pixels.slice((y * width + x) * 4, (y * width + x) * 4 + 4),
			];
			const guide = [255, 0, 255, 255];
			check.deepEqual(at(2, 0), guide, "vertical line x=left");
			check.deepEqual(at(6, 7), guide, "vertical line x=width-right");
			check.deepEqual(at(0, 2), guide, "horizontal line y=top");
			check.deepEqual(at(7, 6), guide, "horizontal line y=height-bottom");
			check.deepEqual(at(2, 2), guide, "line crossing");
			check.deepEqual(at(0, 0), [7, 7, 7, 7], "corner untouched");
			check.deepEqual(at(3, 3), [7, 7, 7, 7], "center untouched");
			// Deterministic: repainting the same inputs yields the same bytes.
			const again = new Uint8Array(width * height * 4).fill(7);
			paintNineSliceGuides(again, width, height, {
				left: 2,
				top: 2,
				right: 2,
				bottom: 2,
			});
			check.deepEqual([...again], [...pixels], "repaint is identical");
		},
	},
	{
		name: "edge: zero border keeps lines on the outer rim",
		run: (check) => {
			const width = 4;
			const height = 4;
			const pixels = new Uint8Array(width * height * 4);
			paintNineSliceGuides(pixels, width, height, {
				left: 0,
				top: 0,
				right: 0,
				bottom: 0,
			});
			const at = (x: number, y: number): number[] => [
				...pixels.slice((y * width + x) * 4, (y * width + x) * 4 + 4),
			];
			const guide = [255, 0, 255, 255];
			check.deepEqual(at(0, 0), guide, "rim pixel guided");
			check.deepEqual(at(1, 1), [0, 0, 0, 0], "inner pixel untouched");
			const regions = deriveNineSliceRegions(4, 4, {
				left: 0,
				top: 0,
				right: 0,
				bottom: 0,
			});
			check.deepEqual(
				regions.center,
				{ x: 0, y: 0, width: 4, height: 4 },
				"center covers the sprite",
			);
		},
	},
	{
		name: "texture section reads mipmap_strategy and alpha_cutoff_bias verbatim",
		run: (check) => {
			const texture = extractTextureSection(
				parseMcmetaText(
					JSON.stringify({
						texture: {
							mipmap_strategy: "mean",
							alpha_cutoff_bias: 0.25,
						},
					}),
				),
			);
			check.equal(texture.present, true, "present");
			check.equal(texture.mipmapStrategy, "mean", "strategy verbatim");
			check.equal(texture.alphaCutoffBias, 0.25, "bias verbatim");
		},
	},
	{
		name: "missing texture reports absent without warnings",
		run: (check) => {
			const texture = extractTextureSection(
				parseMcmetaText(JSON.stringify({})),
			);
			check.equal(texture.present, false, "absent");
			check.equal(texture.mipmapStrategy, undefined, "no strategy");
			check.equal(texture.alphaCutoffBias, undefined, "no bias");
		},
	},
	{
		name: "bad texture shapes are INVALID_MCMETA",
		run: (check) => {
			throwsCode(
				check,
				() =>
					extractTextureSection(
						parseMcmetaText(JSON.stringify({ texture: 7 })),
					),
				"INVALID_MCMETA",
			);
			throwsCode(
				check,
				() =>
					extractTextureSection(
						parseMcmetaText(
							JSON.stringify({ texture: { mipmap_strategy: 7 } }),
						),
					),
				"INVALID_MCMETA",
			);
			throwsCode(
				check,
				() =>
					extractTextureSection(
						parseMcmetaText(
							JSON.stringify({ texture: { alpha_cutoff_bias: "x" } }),
						),
					),
				"INVALID_MCMETA",
			);
		},
	},
	{
		name: "animation accepts bare-integer and object frames forms",
		run: (check) => {
			const mixed = extractAnimationSection(
				parseMcmetaText(
					JSON.stringify({
						animation: {
							frametime: 2,
							interpolate: true,
							width: 32,
							height: 32,
							frames: [0, { index: 2, time: 4 }, 3],
						},
					}),
				),
			);
			check.equal(mixed.present, true, "present");
			check.equal(mixed.frametime, 2, "frametime");
			check.equal(mixed.interpolate, true, "interpolate");
			check.equal(mixed.width, 32, "width");
			check.equal(mixed.height, 32, "height");
			check.equal(mixed.hasExplicitFrames, true, "explicit frames");
			check.deepEqual(
				mixed.frames,
				[{ index: 0 }, { index: 2, time: 4 }, { index: 3 }],
				"both element forms normalized",
			);
		},
	},
	{
		name: "animation field order does not change the result",
		run: (check) => {
			const first = extractAnimationSection(
				parseMcmetaText(
					'{"animation":{"width":32,"frames":[1,0],"height":32,"interpolate":false,"frametime":3}}',
				),
			);
			const second = extractAnimationSection(
				parseMcmetaText(
					'{"animation":{"frametime":3,"interpolate":false,"height":32,"frames":[1,0],"width":32}}',
				),
			);
			check.deepEqual(second, first, "key order is irrelevant");
		},
	},
	{
		name: "bad animation shapes are INVALID_MCMETA with details.path",
		run: (check) => {
			const cases: Array<{ doc: unknown; path: string }> = [
				{ doc: { animation: 7 }, path: "animation" },
				{ doc: { animation: { frametime: 0 } }, path: "animation.frametime" },
				{
					doc: { animation: { interpolate: "yes" } },
					path: "animation.interpolate",
				},
				{ doc: { animation: { width: -1 } }, path: "animation.width" },
				{ doc: { animation: { frames: {} } }, path: "animation.frames" },
				{
					doc: { animation: { frames: [{ time: 2 }] } },
					path: "animation.frames[0].index",
				},
				{
					doc: { animation: { frames: [{ index: 1, time: 0 }] } },
					path: "animation.frames[0].time",
				},
			];
			for (const entry of cases) {
				let caught: McAssetError | undefined;
				try {
					extractAnimationSection(parseMcmetaText(JSON.stringify(entry.doc)));
				} catch (error) {
					if (error instanceof McAssetError) {
						caught = error;
					} else {
						check.fail(
							`expected McAssetError(INVALID_MCMETA) for ${entry.path}`,
						);
					}
				}
				if (caught === undefined) {
					check.fail(`expected INVALID_MCMETA for ${entry.path}`);
				} else {
					check.equal(caught.code, "INVALID_MCMETA", `code ${entry.path}`);
					const details = caught.details as { path?: unknown };
					check.equal(details.path, entry.path, `details.path ${entry.path}`);
				}
			}
		},
	},
	{
		name: "worked example: 32x128 sheet with 32x32 frames derives 4 frames",
		run: (check) => {
			const animation = extractAnimationSection(
				parseMcmetaText(
					JSON.stringify({
						animation: { width: 32, height: 32, frames: [0, 1, 2, 3] },
					}),
				),
			);
			const geometry = deriveAnimationGeometry(32, 128, animation);
			check.equal(geometry.frameWidth, 32, "frameWidth");
			check.equal(geometry.frameHeight, 32, "frameHeight");
			check.equal(geometry.frameCount, 4, "frameCount");
			check.equal(geometry.layout, "vertical", "layout");
			checkAnimationFrameIndices(animation, geometry.frameCount);
		},
	},
	{
		name: "frame index outside [0, count) reports details.path",
		run: (check) => {
			const animation = extractAnimationSection(
				parseMcmetaText(
					JSON.stringify({
						animation: { width: 32, height: 32, frames: [0, 1, { index: 4 }] },
					}),
				),
			);
			const geometry = deriveAnimationGeometry(32, 128, animation);
			check.equal(geometry.frameCount, 4, "frameCount");
			try {
				checkAnimationFrameIndices(animation, geometry.frameCount);
				check.fail("expected INVALID_ANIMATION_FRAME");
			} catch (error) {
				if (error instanceof McAssetError) {
					check.equal(
						error.code,
						"INVALID_ANIMATION_FRAME",
						"out-of-range code",
					);
					const details = error.details as { path?: unknown; index?: unknown };
					check.equal(
						details.path,
						"animation.frames[2].index",
						"details.path pins the element",
					);
					check.equal(details.index, 4, "details.index");
				} else {
					check.fail("expected McAssetError(INVALID_ANIMATION_FRAME)");
				}
			}
		},
	},
	{
		name: "mipmap raw values ride along and cutout plus mean warns",
		run: (check) => {
			const texture = extractTextureSection(
				parseMcmetaText(
					JSON.stringify({
						texture: { mipmap_strategy: "mean", alpha_cutoff_bias: 1 },
					}),
				),
			);
			const warning = mipmapCutoutMeanWarning("cutout", texture);
			check.ok(warning !== undefined, "cutout plus mean warns");
			check.equal(warning?.level, "warning", "warning level only");
			check.equal(warning?.code, "MIPMAP_CUTOUT_MEAN", "warning code");
			check.equal(
				mipmapCutoutMeanWarning("solid", texture),
				undefined,
				"solid stays quiet",
			);
		},
	},
	{
		name: "animation cycle: explicit frames sum per-frame time over frametime",
		run: (check) => {
			const animation = extractAnimationSection(
				parseMcmetaText(
					'{"animation":{"frametime":2,"frames":[{"index":0,"time":3},1,{"index":0,"time":1}]}}',
				),
			);
			const cycle = deriveAnimationCycle(animation, 99);
			check.equal(cycle.cycleTicks, 6, "3 + 2 + 1 ticks");
			check.equal(cycle.cycleMs, 300, "6 * 50 ms");
			check.equal(cycle.loopClosed, true, "first and last index match");
		},
	},
	{
		name: "animation cycle: open playback sequence reports loopClosed false",
		run: (check) => {
			const animation = extractAnimationSection(
				parseMcmetaText('{"animation":{"frametime":4,"frames":[0,1,2]}}'),
			);
			const cycle = deriveAnimationCycle(animation, 3);
			check.equal(cycle.cycleTicks, 12, "3 * 4 ticks");
			check.equal(cycle.cycleMs, 600, "12 * 50 ms");
			check.equal(cycle.loopClosed, false, "wrap jumps from frame 2 to 0");
		},
	},
	{
		name: "animation cycle: no explicit frames uses frameCount times frametime",
		run: (check) => {
			const animation = extractAnimationSection(
				parseMcmetaText('{"animation":{"frametime":5}}'),
			);
			const cycle = deriveAnimationCycle(animation, 4);
			check.equal(cycle.cycleTicks, 20, "4 * 5 ticks");
			check.equal(cycle.cycleMs, 1000, "20 * 50 ms");
			check.equal(cycle.loopClosed, true, "implicit sequence is closed");
		},
	},
	{
		name: "cycle lcm: shared cycle of several timelines with per-file repeats",
		run: (check) => {
			const report = computeCycleLcm([
				{ cycleTicks: 6, loopClosed: true },
				{ cycleTicks: 10, loopClosed: false },
				{ cycleTicks: 15, loopClosed: true },
			]);
			check.equal(report.lcmTicks, 30, "lcm(6, 10, 15) = 30");
			check.equal(report.lcmMs, 1500, "30 * 50 ms");
			check.deepEqual(
				report.timelines.map((t) => t.cycles),
				[5, 3, 2],
				"each timeline repeats to fill the shared cycle",
			);
			check.deepEqual(
				report.timelines.map((t) => t.index),
				[0, 1, 2],
				"timeline order preserved",
			);
		},
	},
	{
		name: "cycle lcm: empty input yields the zero report",
		run: (check) => {
			const report = computeCycleLcm([]);
			check.equal(report.lcmTicks, 0, "no ticks");
			check.equal(report.lcmMs, 0, "no ms");
			check.deepEqual(report.timelines, [], "no timelines");
		},
	},
	{
		name: "cycle lcm: large cycles stay exact through BigInt division first",
		run: (check) => {
			const report = computeCycleLcm([
				{ cycleTicks: 12345679, loopClosed: true },
				{ cycleTicks: 98765431, loopClosed: true },
			]);
			check.equal(report.lcmTicks, Number(12345679n * 98765431n), "exact lcm");
			check.equal(report.lcmMs, report.lcmTicks * 50, "ms is ticks times 50");
			for (const timeline of report.timelines) {
				check.equal(
					report.lcmTicks % timeline.cycleTicks,
					0,
					"lcm is a multiple of each cycle",
				);
				check.equal(
					timeline.cycles * timeline.cycleTicks,
					report.lcmTicks,
					"repeats fill the cycle",
				);
			}
		},
	},
];
