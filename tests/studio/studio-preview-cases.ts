import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runModelRequest } from "../../src/cli/cmd-model.ts";
import { prepareCompare } from "../../src/cli/compare-request.ts";
import { parseGridFile } from "../../src/cli/grid.ts";
import {
	addLayer,
	createCanvas,
	replaceLayerPixels,
} from "../../src/core/canvas.ts";
import { McAssetError } from "../../src/core/errors.ts";
import type { PixelCanvas } from "../../src/core/types.ts";
import { decodePng, flattenCanvas } from "../../src/io/png.ts";
import { isModelDocument } from "../../src/studio/client/assets.ts";
import {
	COMPARE_DIFF_EDGE_LIMIT,
	compareAssets,
	compareCandidates,
	comparePartner,
	compareRows,
	diffOverlay,
	OVERLAY_DIM_SHIFT,
} from "../../src/studio/client/compare-view.ts";
import { ICON_NAMES } from "../../src/studio/client/icons.ts";
import {
	MARKDOWN_TAGS,
	type MarkdownDocument,
	type MarkdownTag,
	parseInline,
	parseMarkdown,
	renderMarkdown,
	safeLinkHref,
} from "../../src/studio/client/markdown.ts";
import {
	DEFAULT_SEQUENCE_FPS,
	frameIntervalMs,
	frameSequence,
	ONION_ALPHA_SHIFT,
	onionComposite,
	padFrame,
	SEQUENCE_SPEEDS,
	stepFrame,
} from "../../src/studio/client/sequence.ts";
import { SHORTCUTS } from "../../src/studio/client/shortcuts.ts";
import { viewerKind } from "../../src/studio/client/viewers.ts";
import { STUDIO_STYLES } from "../../src/studio/page.ts";
import {
	type StudioServer,
	startStudioServer,
} from "../../src/studio/server.ts";
import { http, type StudioCase, tempDir } from "./support.ts";

export type { StudioCheck } from "./support.ts";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SHOWCASE = join(REPO, "docs", "assets", "showcase");
const CLIENT_DIR = join(REPO, "src", "studio", "client");

const NOT_A_MODEL = `${JSON.stringify({ variants: { "": { model: "x" } } })}\n`;
const HOSTILE_MD = [
	"# Notes <img src=x onerror=alert(1)>",
	"",
	"<script>alert('owned')</script>",
	"",
	"Text with `<b>code</b>` and [bad](javascript:alert(1)) and [good](https://example.com/a).",
	"",
	"```html",
	"<script>document.title = 'x'</script>",
	"```",
	"",
].join("\n");

/** A copy of the showcase folder plus a few extra fixtures. */
async function showcaseRoot(): Promise<{ base: string; root: string }> {
	const base = await tempDir("mc-asset-studio-preview-");
	const root = join(base, "showcase");
	await cp(SHOWCASE, root, { recursive: true });
	await writeFile(join(root, "blockstate-like.json"), NOT_A_MODEL);
	await writeFile(join(root, "hostile.md"), HOSTILE_MD);
	await mkdir(join(root, "solo"), { recursive: true });
	await cp(
		join(root, "anim", "frame-1.grid"),
		join(root, "solo", "frame-1.grid"),
	);
	return { base, root };
}

async function withShowcaseServer(
	run: (server: StudioServer, root: string) => Promise<void>,
): Promise<void> {
	const { base, root } = await showcaseRoot();
	const server = await startStudioServer({
		root,
		port: 0,
		watch: false,
		clientScript: "/* client */",
	});
	try {
		await run(server, root);
	} finally {
		await server.close();
		await rm(base, { recursive: true, force: true });
	}
}

async function listFiles(root: string, prefix = ""): Promise<string[]> {
	const out: string[] = [];
	for (const entry of await readdir(join(root, prefix), {
		withFileTypes: true,
	})) {
		const rel = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
		if (entry.isDirectory()) out.push(...(await listFiles(root, rel)));
		else out.push(rel);
	}
	return out.sort();
}

interface FakeElement {
	readonly tag: MarkdownTag;
	readonly attrs: Record<string, string>;
	readonly children: (FakeElement | FakeText)[];
}
interface FakeText {
	readonly text: string;
}

/** A recording document: proves which tags and attributes the renderer uses. */
function fakeDocument(): MarkdownDocument<FakeElement, FakeText> & {
	created: string[];
} {
	const created: string[] = [];
	return {
		created,
		createElement: (tag) => {
			created.push(tag);
			return { tag, attrs: {}, children: [] };
		},
		createTextNode: (text) => ({ text }),
		append: (parent, children) => {
			parent.children.push(...children);
		},
		setAttribute: (element, name, value) => {
			element.attrs[name] = value;
		},
	};
}

function textOf(node: FakeElement | FakeText): string {
	return "text" in node ? node.text : node.children.map(textOf).join("");
}

function findAll(
	node: FakeElement | FakeText,
	tag: MarkdownTag,
	out: FakeElement[] = [],
): FakeElement[] {
	if ("text" in node) return out;
	if (node.tag === tag) out.push(node);
	for (const child of node.children) findAll(child, tag, out);
	return out;
}

function canvasOf(width: number, height: number, rgba: number[]): PixelCanvas {
	const canvas = createCanvas(width, height);
	const layer = addLayer(canvas, { id: "base" });
	replaceLayerPixels(canvas, layer.id, new Uint8Array(rgba));
	return canvas;
}

export const STUDIO_PREVIEW_CASES: StudioCase[] = [
	{
		name: "JSON with elements or parent reads as a model; other JSON stays text",
		run: async (check) => {
			const shrine = await readFile(
				join(SHOWCASE, "model-shrine.json"),
				"utf-8",
			);
			check.ok(isModelDocument(shrine), "showcase model-shrine.json");
			check.ok(isModelDocument('{"parent":"minecraft:block/cube_all"}'));
			check.ok(isModelDocument('{"elements":[]}'));
			check.ok(!isModelDocument(NOT_A_MODEL), "blockstate-like JSON");
			check.ok(!isModelDocument('{"pack":{"pack_format":46}}'), "pack.mcmeta");
			check.ok(!isModelDocument('{"parent":3}'), "parent must be a string");
			check.ok(!isModelDocument('{"elements":{}}'), "elements must be a list");
			check.ok(!isModelDocument("[1,2]"), "array");
			check.ok(!isModelDocument("{nope"), "malformed JSON");
			check.equal(
				viewerKind("model-shrine.json"),
				"text",
				"text viewer + toggle",
			);
			check.equal(viewerKind("assets/m/models/block/a.json"), "model");
			check.equal(viewerKind("README.md"), "markdown");
			check.equal(viewerKind("docs/Guide.MD"), "markdown");
			check.equal(viewerKind("en_us.lang"), "text");
		},
	},
	{
		name: "model-shrine.json outside models/ previews through the studio route like `model preview`",
		run: async (check) => {
			await withShowcaseServer(async (server, root) => {
				const cases = [
					{ query: "&size=128", request: { size: 128 } },
					{
						query: "&view=iso:north-west&size=256&lighting=true",
						request: {
							view: "isometric",
							viewDirection: "north-west",
							size: 256,
							lighting: true,
						},
					},
					{
						query: "&view=display:gui&size=64",
						request: { display: "gui", size: 64 },
					},
				];
				for (const { query, request } of cases) {
					const response = await http(
						server.port,
						`/api/model-preview?path=model-shrine.json${query}`,
					);
					check.equal(response.status, 200, `studio preview ${query}`);
					const body = response.json<{
						report: Record<string, unknown>;
						png: string;
					}>();
					const cli = await runModelRequest({
						mode: "preview",
						inputPath: join(root, "model-shrine.json"),
						stdout: true,
						requireOutput: false,
						...request,
					});
					check.ok(cli.artifact !== undefined, "CLI produced a PNG");
					check.equal(
						Buffer.from(body.png, "base64").toString("hex"),
						Buffer.from(cli.artifact ?? new Uint8Array()).toString("hex"),
						`same PNG bytes as model preview ${query}`,
					);
					const { path: studioPath, ...studioReport } = body.report;
					const { path: cliPath, ...cliReport } =
						cli.result as unknown as Record<string, unknown>;
					check.equal(studioPath, "model-shrine.json");
					check.ok(String(cliPath).endsWith("model-shrine.json"));
					check.deepEqual(studioReport, cliReport, `same report ${query}`);
				}
				const plain = await http(
					server.port,
					"/api/file?path=blockstate-like.json",
				);
				check.equal(plain.status, 200);
				check.equal(
					plain.text,
					NOT_A_MODEL,
					"non-model JSON is served as text",
				);
				check.ok(!isModelDocument(plain.text), "no model toggle for it");
			});
		},
	},
	{
		name: "anim/frame-1.grid opens a 4-frame sequence; a lone or gapped frame does not",
		run: async (check) => {
			const { base, root } = await showcaseRoot();
			try {
				const files = await listFiles(root);
				const sequence = frameSequence("anim/frame-1.grid", files);
				check.deepEqual(sequence, {
					frames: [
						"anim/frame-1.grid",
						"anim/frame-2.grid",
						"anim/frame-3.grid",
						"anim/frame-4.grid",
					],
					index: 0,
				});
				check.equal(frameSequence("anim/frame-3.grid", files)?.index, 2);
				check.equal(
					frameSequence("solo/frame-1.grid", files),
					undefined,
					"no numbered siblings: no sequence controls",
				);
				check.equal(frameSequence("model-shrine.json", files), undefined);
				check.equal(frameSequence("pixelize-after.png", files), undefined);
				// All four showcase frames decode to one size, so no padding.
				const canvases = await Promise.all(
					(sequence?.frames ?? []).map(async (path) =>
						parseGridFile(await readFile(join(root, path), "utf-8")),
					),
				);
				check.equal(canvases.length, 4);
				for (const canvas of canvases) {
					check.equal(canvas.width, canvases[0]?.width);
					check.equal(canvas.height, canvases[0]?.height);
				}
			} finally {
				await rm(base, { recursive: true, force: true });
			}
			const synthetic = [
				"a/walk_1.png",
				"a/walk_2.png",
				"a/walk_3.png",
				"a/walk_5.png",
				"a/walk_2.grid",
				"a/run-1.png",
				"a/sub/walk_4.png",
				"a/walk_1.png.mcmeta",
				"b/f-01.mcpx",
				"b/f-02.mcpx",
				"b/f-2.mcpx",
				"b/f-03.mcpx",
			];
			check.deepEqual(frameSequence("a/walk_2.png", synthetic), {
				frames: ["a/walk_1.png", "a/walk_2.png", "a/walk_3.png"],
				index: 1,
			});
			check.equal(
				frameSequence("a/walk_5.png", synthetic),
				undefined,
				"a gap ends the run; sub-folders and other extensions do not count",
			);
			check.equal(frameSequence("a/walk_2.grid", synthetic), undefined);
			check.equal(frameSequence("a/run-1.png", synthetic), undefined);
			check.deepEqual(
				frameSequence("b/f-01.mcpx", synthetic)?.frames,
				["b/f-01.mcpx", "b/f-02.mcpx", "b/f-03.mcpx"],
				"same-width spelling wins over f-2",
			);
		},
	},
	{
		name: "sequence playback speed, frame stepping, and onion skin are integer-exact",
		run: (check) => {
			check.ok(SEQUENCE_SPEEDS.includes(DEFAULT_SEQUENCE_FPS), "default speed");
			check.ok(SEQUENCE_SPEEDS.length >= 3, "speed is adjustable");
			check.equal(frameIntervalMs(8), 125);
			check.equal(frameIntervalMs(12), 83);
			check.equal(frameIntervalMs(20), 50);
			check.equal(frameIntervalMs(0), 1000, "invalid speed falls back");
			check.equal(stepFrame(0, -1, 4), 3, "previous wraps");
			check.equal(stepFrame(3, 1, 4), 0, "next wraps");
			check.equal(stepFrame(1, 1, 4), 2);
			check.equal(stepFrame(0, 1, 0), 0);
			check.equal(ONION_ALPHA_SHIFT, 2);
			const current = new Uint8Array([
				10, 20, 30, 255, 0, 0, 0, 0, 200, 100, 0, 128, 0, 0, 0, 0,
			]);
			const previous = new Uint8Array([
				255, 255, 255, 255, 40, 80, 120, 200, 0, 0, 255, 255, 1, 2, 3, 0,
			]);
			check.deepEqual(
				[...onionComposite(current, previous)],
				[
					// opaque current wins unchanged
					10, 20, 30, 255,
					// transparent current shows the ghost at alpha 200 >> 2
					40, 80, 120, 50,
					// half-transparent current over a blue ghost (alpha 63)
					// alpha255 = 128*255 + 63*127 = 40641, alpha = round(40641/255)
					// r = round(200*128*255 / 40641), b = round(255*63*127 / 40641)
					161, 80, 50, 159,
					// nothing under nothing stays empty
					0, 0, 0, 0,
				],
			);
			const padded = padFrame(new Uint8Array([1, 2, 3, 4]), 1, 1, 2, 2);
			check.deepEqual([...padded], [1, 2, 3, 4, ...new Array(12).fill(0)]);
		},
	},
	{
		name: "pixelize-before.png vs pixelize-after.png: same numbers and diff as `mc-asset compare`",
		run: async (check) => {
			const beforePath = join(SHOWCASE, "pixelize-before.png");
			const afterPath = join(SHOWCASE, "pixelize-after.png");
			const before = decodePng(await readFile(beforePath)).canvas;
			const after = decodePng(await readFile(afterPath)).canvas;
			const studio = compareAssets(before, after);
			const cli = await prepareCompare({
				beforePath,
				afterPath,
				image: "diff",
			});
			check.deepEqual(studio.report, cli.report, "summary numbers");
			check.ok(studio.report.visibleChangedPixels > 0, "the pair differs");
			check.ok(cli.png !== undefined && studio.diff !== undefined);
			const cliDiff = flattenCanvas(
				decodePng(cli.png ?? new Uint8Array()).canvas,
			);
			check.equal(
				Buffer.from(studio.diff ?? []).toString("hex"),
				Buffer.from(cliDiff).toString("hex"),
				"diff mask equals the compare --output image",
			);
			const overlay = studio.overlay ?? new Uint8Array();
			const afterRgba = flattenCanvas(after);
			let marked = 0;
			for (let index = 0; index < cliDiff.length; index += 4) {
				if ((cliDiff[index + 3] ?? 0) !== 0) {
					marked += 1;
					check.deepEqual(
						[...overlay.subarray(index, index + 4)],
						[...cliDiff.subarray(index, index + 4)],
						"changed pixel uses the engine colour",
					);
				} else if (index % 4096 === 0) {
					check.equal(
						overlay[index + 3],
						(afterRgba[index + 3] ?? 0) >> OVERLAY_DIM_SHIFT,
						"unchanged pixels are dimmed",
					);
				}
			}
			check.equal(
				marked,
				cli.report.rawChangedPixels,
				"every changed pixel is marked",
			);
			const rows = Object.fromEntries(compareRows(studio.report));
			check.equal(rows.totalPixels, String(cli.report.totalPixels));
			check.equal(
				rows.visibleChangedPixels,
				String(cli.report.visibleChangedPixels),
			);
			check.equal(rows.rawChangedPixels, String(cli.report.rawChangedPixels));
		},
	},
	{
		name: "compare picker pairs before/after files and refuses mismatched sizes",
		run: (check) => {
			const files = new Set([
				"pixelize-before.png",
				"pixelize-after.png",
				"anim/frame-1.grid",
				"src/old_gem.mcpx",
				"src/new_gem.mcpx",
				"model-shrine.json",
				"README.md",
			]);
			check.equal(
				comparePartner("pixelize-before.png", files),
				"pixelize-after.png",
			);
			check.equal(
				comparePartner("pixelize-after.png", files),
				"pixelize-before.png",
			);
			check.equal(
				comparePartner("src/old_gem.mcpx", files),
				"src/new_gem.mcpx",
			);
			check.equal(comparePartner("anim/frame-1.grid", files), undefined);
			check.deepEqual(compareCandidates("pixelize-before.png", files), [
				"anim/frame-1.grid",
				"pixelize-after.png",
				"src/new_gem.mcpx",
				"src/old_gem.mcpx",
			]);
			try {
				compareAssets(
					canvasOf(1, 1, [0, 0, 0, 255]),
					canvasOf(2, 1, [0, 0, 0, 255, 0, 0, 0, 255]),
				);
				check.fail("different sizes must be refused");
			} catch (error) {
				check.ok(error instanceof McAssetError);
				check.equal((error as McAssetError).code, "INVALID_ARGUMENT");
			}
			check.equal(COMPARE_DIFF_EDGE_LIMIT, 1024);
			check.deepEqual(
				[
					...diffOverlay(
						new Uint8Array([9, 9, 9, 200, 9, 9, 9, 200]),
						new Uint8Array([255, 0, 255, 255, 0, 0, 0, 0]),
					),
				],
				[255, 0, 255, 255, 9, 9, 9, 50],
			);
			check.ok(ICON_NAMES.includes("compare"), "compare icon");
		},
	},
	{
		name: "Markdown renders headings, paragraphs, and code as text nodes; <script> never becomes markup",
		run: async (check) => {
			const blocks = parseMarkdown(HOSTILE_MD);
			check.deepEqual(
				blocks.map((block) => block.kind),
				["heading", "paragraph", "paragraph", "code"],
			);
			const doc = fakeDocument();
			const article = renderMarkdown(blocks, doc);
			for (const tag of doc.created) {
				check.ok(
					(MARKDOWN_TAGS as readonly string[]).includes(tag),
					`only whitelisted tags (${tag})`,
				);
			}
			check.ok(!doc.created.includes("script"), "no script element");
			check.ok(!doc.created.includes("img"), "no img element");
			check.equal(
				textOf(findAll(article, "h1")[0] ?? { text: "" }),
				"Notes <img src=x onerror=alert(1)>",
				"heading markup stays text",
			);
			check.equal(
				textOf(findAll(article, "p")[0] ?? { text: "" }),
				"<script>alert('owned')</script>",
				"script tag is shown as text",
			);
			const code = findAll(article, "pre")[0];
			check.equal(
				textOf(code ?? { text: "" }),
				"<script>document.title = 'x'</script>",
			);
			check.equal(findAll(article, "code")[1]?.attrs["data-lang"], "html");
			const anchors = findAll(article, "a");
			check.equal(anchors.length, 1, "only the https link is an anchor");
			check.deepEqual(anchors[0]?.attrs, {
				href: "https://example.com/a",
				target: "_blank",
				rel: "noopener noreferrer",
			});
			check.equal(safeLinkHref("javascript:alert(1)"), undefined);
			check.equal(safeLinkHref("data:text/html,x"), undefined);
			check.equal(safeLinkHref("/api/file?path=x"), undefined);

			const readme = parseMarkdown(
				[
					"# Title",
					"## Section ##",
					"First line",
					"second line.",
					"",
					"- one",
					"- **two**",
					"  continued",
					"",
					"1. first",
					"2) second",
					"",
					"> quoted",
					"> more",
					"",
					"---",
					"~~~",
					"raw `text`",
					"~~~",
					"unclosed *emphasis and \\*escaped\\*",
				].join("\n"),
			);
			check.deepEqual(readme, [
				{
					kind: "heading",
					level: 1,
					inline: [{ kind: "text", text: "Title" }],
				},
				{
					kind: "heading",
					level: 2,
					inline: [{ kind: "text", text: "Section" }],
				},
				{
					kind: "paragraph",
					inline: [{ kind: "text", text: "First line second line." }],
				},
				{
					kind: "list",
					ordered: false,
					items: [
						[{ kind: "text", text: "one" }],
						[
							{ kind: "strong", text: "two" },
							{ kind: "text", text: " continued" },
						],
					],
				},
				{
					kind: "list",
					ordered: true,
					items: [
						[{ kind: "text", text: "first" }],
						[{ kind: "text", text: "second" }],
					],
				},
				{ kind: "quote", inline: [{ kind: "text", text: "quoted more" }] },
				{ kind: "rule" },
				{ kind: "code", lang: "", text: "raw `text`" },
				{
					kind: "paragraph",
					inline: [{ kind: "text", text: "unclosed *emphasis and *escaped*" }],
				},
			]);
			check.deepEqual(parseInline("a `x` *y* _z_ snake_case"), [
				{ kind: "text", text: "a " },
				{ kind: "code", text: "x" },
				{ kind: "text", text: " " },
				{ kind: "em", text: "y" },
				{ kind: "text", text: " " },
				{ kind: "em", text: "z" },
				{ kind: "text", text: " snake_case" },
			]);
			check.deepEqual(parseInline("![alt](pic.png)"), [
				{ kind: "text", text: "alt" },
			]);

			// The client never writes markup into the page.
			for (const name of await readdir(CLIENT_DIR)) {
				const source = await readFile(join(CLIENT_DIR, name), "utf-8");
				for (const sink of [
					"innerHTML",
					"outerHTML",
					"insertAdjacentHTML",
					"document.write",
					"DOMParser",
				]) {
					check.ok(!source.includes(sink), `${name} has no ${sink}`);
				}
			}
			check.ok(STUDIO_STYLES.includes(".markdown"), "markdown styles");
		},
	},
	{
		name: "the showcase README is served as text and parses into formatted blocks",
		run: async (check) => {
			await withShowcaseServer(async (server) => {
				const response = await http(server.port, "/api/file?path=README.md");
				check.equal(response.status, 200);
				check.equal(
					response.headers["content-type"],
					"text/plain; charset=utf-8",
				);
				const blocks = parseMarkdown(response.text);
				check.ok(
					blocks.some((block) => block.kind === "heading"),
					"has a heading",
				);
				check.ok(
					blocks.some((block) => block.kind === "paragraph"),
					"has a paragraph",
				);
				const hostile = await http(server.port, "/api/file?path=hostile.md");
				check.equal(
					hostile.headers["content-type"],
					"text/plain; charset=utf-8",
				);
				check.equal(hostile.headers["x-content-type-options"], "nosniff");
			});
		},
	},
	{
		name: "new viewers add no single-key shortcut and no server route",
		run: async (check) => {
			const single = SHORTCUTS.flatMap((group) =>
				group.items.filter((item) => item.keys.length === 1),
			).map((item) => item.keys[0]);
			check.equal(new Set(single).size, single.length, "no duplicate keys");
			const server = await readFile(
				join(REPO, "src", "studio", "server.ts"),
				"utf-8",
			);
			const routes = [...server.matchAll(/case "(\/[^"]*)"/g)].map(
				(match) => match[1],
			);
			check.deepEqual(
				routes,
				[
					"/",
					"/index.html",
					"/client.js",
					"/api/info",
					"/api/tree",
					"/api/file",
					"/api/model-preview",
					"/api/validate",
					"/api/events",
				],
				"read routes unchanged",
			);
		},
	},
];
