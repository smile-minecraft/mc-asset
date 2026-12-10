import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import {
	mkdtemp,
	readdir,
	readFile,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PNG } from "pngjs";
import {
	comparePngCanvases,
	compareReferenceCanvases,
} from "../../src/analyze/compare.ts";
import {
	type CompareCliOptions,
	runCompare,
} from "../../src/cli/cmd-compare.ts";
import {
	addLayer,
	createCanvas,
	replaceLayerPixels,
} from "../../src/core/canvas.ts";
import { decodePng, encodePng } from "../../src/io/png.ts";
import {
	handleCompareAssets,
	handlePixelizeAsset,
} from "../../src/mcp/handlers.ts";
import { captureQuantizeStreams } from "./quantize-palette-cases.ts";

function canvas(width: number, height: number, bytes?: number[], id = "base") {
	const c = createCanvas(width, height);
	const l = addLayer(c, { id });
	if (bytes) replaceLayerPixels(c, l.id, Uint8Array.from(bytes));
	return c;
}
function required<T>(value: T | undefined): T {
	assert.ok(value !== undefined);
	return value;
}
const bounds = (x: number, y: number, width = 1, height = 1) => ({
	x,
	y,
	width,
	height,
});
async function cli(
	before: string,
	after: string,
	options: CompareCliOptions = {},
) {
	const capture = captureQuantizeStreams();
	const code = await runCompare(before, after, options, true, capture.streams);
	return { code, out: capture.stdout(), err: capture.stderrText() };
}
async function fixture(
	body: (root: string, before: string, after: string) => Promise<void>,
) {
	const root = await mkdtemp(join(tmpdir(), "compare-png-"));
	const before = join(root, "before.png");
	const after = join(root, "other-name.png");
	const a = PNG.sync.write({
		width: 2,
		height: 1,
		gamma: 0,
		data: Buffer.from([0, 0, 0, 255, 10, 20, 30, 0]),
	} as PNG);
	const b = PNG.sync.write({
		width: 2,
		height: 1,
		gamma: 0,
		data: Buffer.from([255, 0, 0, 255, 40, 20, 30, 0]),
	} as PNG);
	try {
		await writeFile(before, a);
		await writeFile(after, b);
		await body(root, before, after);
		assert.deepEqual(new Uint8Array(await readFile(before)), new Uint8Array(a));
		assert.deepEqual(new Uint8Array(await readFile(after)), new Uint8Array(b));
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}
export const COMPARE_CASES = [
	{
		name: "compare image limits reject before stdout bytes while report-only accepts large PNG",
		async run() {
			await fixture(async (root, a, b) => {
				const large = join(root, "large.png");
				await writeFile(large, encodePng(canvas(1025, 1)));
				assert.equal((await cli(large, large)).code, 0);
				const refused = await cli(large, large, { stdout: true });
				assert.notEqual(refused.code, 0);
				assert.equal(refused.out.length, 0);
				assert.match(refused.err, /RESOURCE_LIMIT_EXCEEDED/);
				for (const scale of [0, 17, 1.5])
					assert.throws(
						() => comparePngCanvases(canvas(1, 1), canvas(1, 1), false, scale),
						/INVALID_ARGUMENT/,
					);
				const m = await handleCompareAssets({
					beforePath: a,
					afterPath: b,
					image: "diff",
					outputPath: a,
					force: true,
				});
				assert.equal(m.isError, true);
			});
		},
	},
	{
		name: "compare identical PNG reports null bounds",
		run() {
			const a = canvas(2, 2);
			assert.deepEqual(comparePngCanvases(a, a).report, {
				width: 2,
				height: 2,
				totalPixels: 4,
				rawChangedPixels: 0,
				visibleChangedPixels: 0,
				rawBounds: null,
				visibleBounds: null,
			});
		},
	},
	{
		name: "compare corner pixel ignores source layer ids",
		run() {
			const a = canvas(2, 2, undefined, "before");
			const b = canvas(
				2,
				2,
				[0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 3, 4, 5, 255],
				"after",
			);
			const r = comparePngCanvases(a, b).report;
			assert.equal(r.rawChangedPixels, 1);
			assert.equal(r.visibleChangedPixels, 1);
			assert.deepEqual(r.rawBounds, bounds(1, 1));
			assert.deepEqual(r.visibleBounds, bounds(1, 1));
		},
	},
	{
		name: "compare multiple points form inclusive pixel rectangle",
		run() {
			const a = canvas(3, 2);
			const b = canvas(3, 2);
			required(b.layers[0]).pixels.set([9, 8, 7, 255], 4);
			required(b.layers[0]).pixels.set([1, 2, 3, 255], 20);
			const r = comparePngCanvases(a, b).report;
			assert.equal(r.rawChangedPixels, 2);
			assert.deepEqual(r.rawBounds, bounds(1, 0, 2, 2));
		},
	},
	{
		name: "compare alpha-only change is visible",
		run() {
			const r = comparePngCanvases(
				canvas(1, 1, [7, 8, 9, 1]),
				canvas(1, 1, [7, 8, 9, 2]),
			).report;
			assert.equal(r.rawChangedPixels, 1);
			assert.equal(r.visibleChangedPixels, 1);
		},
	},
	{
		name: "compare hidden RGB is raw-only",
		run() {
			const r = comparePngCanvases(
				canvas(1, 1, [7, 8, 9, 0]),
				canvas(1, 1, [70, 8, 9, 0]),
			).report;
			assert.equal(r.rawChangedPixels, 1);
			assert.equal(r.visibleChangedPixels, 0);
			assert.deepEqual(r.rawBounds, bounds(0, 0));
			assert.equal(r.visibleBounds, null);
		},
	},
	{
		name: "compare diagnostic exact magenta cyan and transparent with nearest scale",
		run() {
			const a = canvas(3, 1, [0, 0, 0, 255, 1, 2, 3, 0, 8, 9, 10, 255]);
			const b = canvas(3, 1, [3, 0, 0, 255, 4, 2, 3, 0, 8, 9, 10, 255]);
			const base = comparePngCanvases(a, b, true);
			assert.deepEqual(
				Array.from(required(required(base.image).layers[0]).pixels),
				[255, 0, 255, 255, 0, 255, 255, 255, 0, 0, 0, 0],
			);
			const scaled = comparePngCanvases(a, b, true, 2);
			assert.deepEqual(scaled.report, base.report);
			assert.equal(required(scaled.image).width, 6);
			assert.equal(required(scaled.image).height, 2);
			const row = [
				255, 0, 255, 255, 255, 0, 255, 255, 0, 255, 255, 255, 0, 255, 255, 255,
				0, 0, 0, 0, 0, 0, 0, 0,
			];
			assert.deepEqual(
				Array.from(required(required(scaled.image).layers[0]).pixels),
				[...row, ...row],
			);
		},
	},
	{
		name: "compare validates dimensions scale and image budget",
		run() {
			assert.throws(
				() => comparePngCanvases(canvas(1, 1), canvas(2, 1)),
				/INVALID_ARGUMENT/,
			);
			for (const scale of [0, 17, 1.5, Number.NaN])
				assert.throws(
					() => comparePngCanvases(canvas(1, 1), canvas(1, 1), false, scale),
					/INVALID_ARGUMENT/,
				);
			const large = canvas(1025, 1);
			assert.equal(comparePngCanvases(large, large).report.totalPixels, 1025);
			assert.throws(
				() => comparePngCanvases(large, large, true),
				/RESOURCE_LIMIT_EXCEEDED/,
			);
			const edge = canvas(64, 1);
			assert.equal(
				required(comparePngCanvases(edge, edge, true, 16).image).width,
				1024,
			);
			assert.throws(
				() => comparePngCanvases(canvas(65, 1), canvas(65, 1), true, 16),
				/RESOURCE_LIMIT_EXCEEDED/,
			);
		},
	},
	{
		name: "compare CLI MCP reports agree and report-only writes nothing",
		async run() {
			await fixture(async (root, a, b) => {
				const c = await cli(a, b);
				assert.equal(c.code, 0);
				const m = await handleCompareAssets({ beforePath: a, afterPath: b });
				const text = required(m.content[0]);
				assert.equal(text.type, "text");
				const report = JSON.parse(text.type === "text" ? text.text : "null");
				assert.deepEqual(
					JSON.parse(Buffer.from(c.out).toString()).result,
					report,
				);
				assert.equal(report.rawChangedPixels, 2);
				assert.equal(report.visibleChangedPixels, 1);
				assert.deepEqual((await readdir(root)).sort(), [
					"before.png",
					"other-name.png",
				]);
			});
		},
	},
	{
		name: "compare MCP image is a standard block without duplicate base64",
		async run() {
			await fixture(async (_root, a, b) => {
				const m = await handleCompareAssets({
					beforePath: a,
					afterPath: b,
					image: "diff",
					scale: 2,
				});
				assert.equal(m.content.length, 2);
				const image = required(m.content[1]);
				assert.equal(image.type, "image");
				if (image.type !== "image") throw new Error("image block missing");
				assert.equal(image.mimeType, "image/png");
				const decoded = decodePng(Buffer.from(image.data, "base64")).canvas;
				assert.equal(decoded.width, 4);
				assert.deepEqual(
					Array.from(required(decoded.layers[0]).pixels.slice(0, 4)),
					[255, 0, 255, 255],
				);
				assert.ok(!JSON.stringify(m.content[0]).includes(image.data));
			});
		},
	},
	{
		name: "compare output safety refuses aliases links exists and missing parents",
		async run() {
			await fixture(async (root, a, b) => {
				const existing = join(root, "existing.png");
				await writeFile(existing, "sentinel");
				const link = join(root, "link.png");
				await symlink(a, link);
				const parent = join(root, "linked");
				await symlink(root, parent);
				for (const output of [
					a,
					b,
					join(root, ".", "before.png"),
					link,
					existing,
					join(parent, "new.png"),
					join(root, "missing", "new.png"),
					join(root, "wrong.json"),
				]) {
					const r = await cli(a, b, { output });
					assert.notEqual(r.code, 0, output);
					assert.equal(await readFile(existing, "utf8"), "sentinel");
				}
				for (const output of [a, b, link, join(parent, "new.png")])
					assert.notEqual((await cli(a, b, { output, force: true })).code, 0);
				assert.equal(
					(await cli(a, b, { output: existing, force: true })).code,
					0,
				);
				assert.equal(
					(
						await cli(a, b, {
							output: join(root, "created", "new.png"),
							mkdir: true,
						})
					).code,
					0,
				);
			});
		},
	},
	{
		name: "compare stdout failures emit zero artifact bytes",
		async run() {
			await fixture(async (root, a, b) => {
				for (const options of [
					{ stdout: true, output: join(root, "out.png") },
					{ stdout: true, scale: "0" },
					{ stdout: true, scale: "17" },
				]) {
					const r = await cli(a, b, options);
					assert.notEqual(r.code, 0);
					assert.equal(r.out.length, 0);
				}
				const wrong = join(root, "wrong.png");
				await writeFile(wrong, encodePng(canvas(1, 1)));
				const r = await cli(a, wrong, { stdout: true });
				assert.notEqual(r.code, 0);
				assert.equal(r.out.length, 0);
			});
		},
	},
	{
		name: "compare MCP rejects output without image and outputless write flags",
		async run() {
			await fixture(async (root, a, b) => {
				for (const flags of [
					{ outputPath: join(root, "new.png") },
					{ force: true },
					{ mkdir: true },
				]) {
					const r = await handleCompareAssets({
						beforePath: a,
						afterPath: b,
						...flags,
					});
					assert.equal(r.isError, true);
				}
			});
		},
	},
	{
		name: "reference mode aligns different sizes with integer IoU permille",
		run() {
			function bottomRow() {
				const c = canvas(4, 4);
				const px = required(c.layers[0]).pixels;
				px.set([0, 0, 0, 255], 0);
				px.set([0, 0, 0, 255], 4);
				px.set([0, 0, 0, 255], 8);
				px.set([0, 0, 0, 255], 12);
				return c;
			}
			const reference = bottomRow();
			const candidate = canvas(
				2,
				2,
				[0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 0, 0, 0, 0, 0],
			);
			const result = compareReferenceCanvases(reference, candidate);
			assert.equal(result.report.mode, "reference");
			assert.equal(result.report.width, 2);
			assert.equal(result.report.referenceWidth, 4);
			assert.equal(result.report.candidateWidth, 2);
			assert.equal(result.report.intersectionPixels, 2);
			assert.equal(result.report.unionPixels, 2);
			assert.equal(result.report.referenceOnlyPixels, 0);
			assert.equal(result.report.candidateOnlyPixels, 0);
			assert.equal(result.report.silhouetteIouPermille, 1000);
			assert.equal(result.image, undefined);
		},
	},
	{
		name: "reference mode counts partial overlap and empty unions",
		run() {
			const reference = canvas(
				2,
				2,
				[0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 0, 0, 0, 0, 0],
			);
			const candidate = canvas(
				2,
				2,
				[0, 0, 0, 0, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 0],
			);
			const partial = compareReferenceCanvases(reference, candidate).report;
			assert.equal(partial.intersectionPixels, 1);
			assert.equal(partial.unionPixels, 3);
			assert.equal(partial.referenceOnlyPixels, 1);
			assert.equal(partial.candidateOnlyPixels, 1);
			assert.equal(partial.silhouetteIouPermille, 333);
			const empty = compareReferenceCanvases(canvas(2, 2), canvas(2, 2)).report;
			assert.equal(empty.unionPixels, 0);
			assert.equal(empty.silhouetteIouPermille, 0);
		},
	},
	{
		name: "reference background key auto removes the flat backdrop",
		run() {
			function backdrop() {
				const c = canvas(4, 4);
				const px = required(c.layers[0]).pixels;
				for (let i = 0; i < px.length; i += 4) {
					px[i] = 240;
					px[i + 1] = 240;
					px[i + 2] = 240;
					px[i + 3] = 255;
				}
				px.set([255, 0, 0, 255], (2 * 4 + 2) * 4);
				return c;
			}
			const candidate = canvas(4, 4);
			required(candidate.layers[0]).pixels.set([0, 0, 0, 255], (2 * 4 + 2) * 4);
			const keyed = compareReferenceCanvases(backdrop(), candidate, {
				backgroundKey: "auto",
			}).report;
			assert.equal(keyed.intersectionPixels, 1);
			assert.equal(keyed.unionPixels, 1);
			assert.equal(keyed.silhouetteIouPermille, 1000);
			const named = compareReferenceCanvases(backdrop(), candidate, {
				backgroundKey: "#F0F0F0",
				backgroundKeyTolerance: 0,
			}).report;
			assert.equal(named.silhouetteIouPermille, 1000);
			const unkeyed = compareReferenceCanvases(backdrop(), candidate).report;
			assert.equal(unkeyed.unionPixels, 16);
			assert.throws(
				() =>
					compareReferenceCanvases(backdrop(), candidate, {
						backgroundKey: "red",
					}),
				/INVALID_ARGUMENT/,
			);
			assert.throws(
				() =>
					compareReferenceCanvases(backdrop(), candidate, {
						backgroundKeyTolerance: 65,
					}),
				/INVALID_ARGUMENT/,
			);
		},
	},
	{
		name: "reference overlay and side-by-side visuals are exact",
		run() {
			const reference = canvas(
				2,
				2,
				[0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 0, 0, 0, 0, 0],
			);
			const candidate = canvas(
				2,
				2,
				[0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 255, 0, 0, 0, 255],
			);
			const overlay = compareReferenceCanvases(reference, candidate, {
				image: "overlay",
			});
			assert.deepEqual(
				Array.from(required(required(overlay.image).layers[0]).pixels),
				[255, 0, 0, 255, 255, 0, 0, 255, 0, 0, 255, 255, 0, 0, 255, 255],
			);
			const side = compareReferenceCanvases(reference, candidate, {
				image: "side-by-side",
			});
			assert.equal(required(side.image).width, 5);
			assert.equal(required(side.image).height, 2);
			assert.deepEqual(
				Array.from(required(required(side.image).layers[0]).pixels.slice(0, 8)),
				[0, 0, 0, 255, 0, 0, 0, 255],
			);
			const exact = compareReferenceCanvases(reference, candidate, {
				image: "overlay",
			});
			assert.deepEqual(exact.report, overlay.report);
			assert.throws(
				() =>
					compareReferenceCanvases(reference, candidate, {
						image: "overlay",
						scale: 17,
					}),
				/INVALID_ARGUMENT/,
			);
		},
	},
	{
		name: "reference CLI and MCP agree across sizes and guard outputs",
		async run() {
			const root = await mkdtemp(join(tmpdir(), "compare-ref-"));
			const referencePath = join(root, "reference.png");
			const candidatePath = join(root, "candidate.png");
			try {
				const reference = canvas(4, 4);
				const refPx = required(reference.layers[0]).pixels;
				refPx.set([0, 0, 0, 255], 0);
				refPx.set([0, 0, 0, 255], 4);
				refPx.set([0, 0, 0, 255], 8);
				refPx.set([0, 0, 0, 255], 12);
				const candidate = canvas(
					2,
					2,
					[0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 0, 0, 0, 0, 0],
				);
				await writeFile(referencePath, encodePng(reference));
				await writeFile(candidatePath, encodePng(candidate));
				const viaCli = await cli(referencePath, candidatePath, {
					mode: "reference",
				});
				assert.equal(viaCli.code, 0);
				const cliReport = JSON.parse(Buffer.from(viaCli.out).toString()).result;
				assert.equal(cliReport.mode, "reference");
				assert.equal(cliReport.silhouetteIouPermille, 1000);
				const viaMcp = await handleCompareAssets({
					beforePath: referencePath,
					afterPath: candidatePath,
					mode: "reference",
				});
				const text = required(viaMcp.content[0]);
				assert.equal(text.type, "text");
				const mcpReport = JSON.parse(text.type === "text" ? text.text : "null");
				assert.deepEqual(mcpReport, cliReport);
				const overlayPath = join(root, "overlay.png");
				const written = await cli(referencePath, candidatePath, {
					mode: "reference",
					image: "side-by-side",
					output: overlayPath,
				});
				assert.equal(written.code, 0);
				const overlay = decodePng(
					new Uint8Array(await readFile(overlayPath)),
				).canvas;
				assert.equal(overlay.width, 5);
				const refused = await cli(referencePath, candidatePath, {
					mode: "reference",
					output: overlayPath,
				});
				assert.notEqual(refused.code, 0);
				const badMode = await cli(referencePath, candidatePath, {
					mode: "bogus",
				});
				assert.notEqual(badMode.code, 0);
				assert.match(
					badMode.err + Buffer.from(badMode.out).toString(),
					/INVALID_ARGUMENT/,
				);
				const keyedCli = await cli(referencePath, candidatePath, {
					mode: "reference",
					backgroundKey: "auto",
				});
				assert.equal(keyedCli.code, 0);
			} finally {
				await rm(root, { recursive: true, force: true });
			}
		},
	},
	{
		name: "pixelize MCP forwards key background and color override",
		async run() {
			const root = await mkdtemp(join(tmpdir(), "pixelize-mcp-key-"));
			try {
				const input = join(root, "reference.png");
				const c = canvas(8, 8);
				const px = required(c.layers[0]).pixels;
				for (let i = 0; i < px.length; i += 4) {
					px[i] = 10;
					px[i + 1] = 20;
					px[i + 2] = 30;
					px[i + 3] = 255;
				}
				px.set([255, 0, 0, 255], (4 * 8 + 4) * 4);
				await writeFile(input, encodePng(c));
				const plain = await handlePixelizeAsset({
					inputPath: input,
					size: "8",
					preset: "generic",
				});
				assert.equal(plain.isError, undefined);
				const keyed = await handlePixelizeAsset({
					inputPath: input,
					size: "8",
					preset: "generic",
					keyBackground: "auto",
					colors: 1,
				});
				assert.equal(keyed.isError, undefined);
				const keyedText = required(keyed.content[0]);
				const keyedReport = JSON.parse(
					keyedText.type === "text" ? keyedText.text : "null",
				);
				assert.equal(keyedReport.colors, 1);
				const stage = (
					keyedReport.stages as { stage: string; status: string }[]
				).find((s) => s.stage === "background");
				assert.equal(stage?.status, "applied");
				const bad = await handlePixelizeAsset({
					inputPath: input,
					size: "8",
					preset: "generic",
					keyBackground: "red",
				});
				assert.equal(bad.isError, true);
			} finally {
				await rm(root, { recursive: true, force: true });
			}
		},
	},
];
