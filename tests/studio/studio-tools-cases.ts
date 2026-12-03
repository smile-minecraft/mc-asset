import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { ensureMcpxText } from "../../src/cli/artifacts.ts";
import type { OutputStreams } from "../../src/cli/channels.ts";
import { runRender } from "../../src/cli/cmd-render.ts";
import { parseGridFile } from "../../src/cli/grid.ts";
import type { PixelCanvas } from "../../src/core/types.ts";
import { decodePng, flattenCanvas } from "../../src/io/png.ts";
import { handleApplyAssetOperations } from "../../src/mcp/handlers.ts";
import { TOOL_INPUT_SCHEMAS } from "../../src/mcp/schema.ts";
import { parseMcpx } from "../../src/mcpx/index.ts";
import { SHORTCUTS } from "../../src/studio/client/shortcuts.ts";
import {
	agentSummary,
	canRedo,
	canUndo,
	describeStep,
	EDITOR_TOOLS,
	EMPTY_HISTORY,
	fillOperations,
	type History,
	historyJump,
	historyPush,
	historyRedo,
	historyUndo,
	lineOperations,
	type Mirror,
	paletteMatch,
	parseRecentColors,
	pushRecentColor,
	RECENT_COLOR_LIMIT,
	rectOf,
	rectOperations,
	type StagedEntry,
	stagedBatch,
	stagedSteps,
	type ToolTarget,
} from "../../src/studio/client/tools.ts";
import { startStudioServer } from "../../src/studio/server.ts";
import {
	applyEditSteps,
	cloneCanvas,
	type EditStep,
} from "../../src/studio/steps.ts";
import { http, type StudioCase, tempDir } from "./support.ts";

export type { StudioCheck } from "./support.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const SWORD_GRID = join(
	HERE,
	"..",
	"..",
	"docs",
	"assets",
	"showcase",
	"items",
	"sword.grid",
);
const TOKEN = "tools-token-0123456789abcdef";

const RED = "#E04848FF";
const BLUE = "#2050E0FF";

const MIRRORS: readonly [string, Mirror][] = [
	["horizontal", { horizontal: true, vertical: false }],
	["vertical", { horizontal: false, vertical: true }],
	["both", { horizontal: true, vertical: true }],
];

function sha(text: string | Uint8Array): string {
	return createHash("sha256").update(text).digest("hex");
}

function quietStreams(): OutputStreams {
	const sink = () => ({ write(_chunk: string | Uint8Array) {} });
	return { stdout: sink(), stderr: sink() };
}

/** A transparent single-layer canvas from a `.grid` text. */
function blankCanvas(width: number, height: number): PixelCanvas {
	const rows = Array.from({ length: height }, () => ".".repeat(width));
	return parseGridFile(
		`[palette]\n. = transparent\nR = ${RED} role=base\n\n[grid]\n${rows.join("\n")}\n`,
	);
}

function rgbaAt(rgba: Uint8Array, width: number, x: number, y: number) {
	const offset = (y * width + x) * 4;
	return [...rgba.subarray(offset, offset + 4)].join(",");
}

/** True when every pixel equals its mirror image across the requested axes. */
function isSymmetric(canvas: PixelCanvas, mirror: Mirror): boolean {
	const rgba = flattenCanvas(canvas);
	const { width, height } = canvas;
	for (let y = 0; y < height; y += 1) {
		for (let x = 0; x < width; x += 1) {
			const here = rgbaAt(rgba, width, x, y);
			if (mirror.horizontal && here !== rgbaAt(rgba, width, width - 1 - x, y))
				return false;
			if (mirror.vertical && here !== rgbaAt(rgba, width, x, height - 1 - y))
				return false;
		}
	}
	return true;
}

function painted(canvas: PixelCanvas): number {
	const rgba = flattenCanvas(canvas);
	let count = 0;
	for (let index = 3; index < rgba.length; index += 4)
		if ((rgba[index] ?? 0) !== 0) count += 1;
	return count;
}

function entry(
	operations: unknown[],
	tool: StagedEntry["label"]["tool"],
	color?: string,
): StagedEntry {
	return { step: { operations }, label: { tool, color } };
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
	return a.length === b.length && a.every((value, index) => value === b[index]);
}

export const STUDIO_TOOLS_CASES: StudioCase[] = [
	{
		name: "fill, line, and rect tools stage plain batch operations",
		run: (check) => {
			const target: ToolTarget = { width: 16, height: 16 };
			check.deepEqual(rectOf([5, 7], [2, 3]), {
				x: 2,
				y: 3,
				width: 4,
				height: 5,
			});
			check.deepEqual(fillOperations([3, 4], RED, target), [
				{ type: "floodFill", x: 3, y: 4, color: RED },
			]);
			check.deepEqual(lineOperations([1, 2], [9, 5], RED, target), [
				{ type: "drawLine", from: [1, 2], to: [9, 5], color: RED },
			]);
			check.deepEqual(rectOperations([6, 6], [2, 3], RED, false, target), [
				{
					type: "drawRect",
					rect: { x: 2, y: 3, width: 5, height: 4 },
					color: RED,
				},
			]);
			check.deepEqual(
				rectOperations([2, 3], [6, 6], RED, true, {
					...target,
					layerId: "detail",
				}),
				[
					{
						type: "fillRect",
						rect: { x: 2, y: 3, width: 5, height: 4 },
						color: RED,
						layerId: "detail",
					},
				],
				"Shift fills; multi-layer canvases name the layer",
			);
		},
	},
	{
		name: "tool keys are unique and listed in the shortcut table",
		run: (check) => {
			const singleKeys = SHORTCUTS.flatMap((group) =>
				group.items
					.filter((item) => item.keys.length === 1)
					.flatMap((item) => item.keys.map((key) => key.toLowerCase())),
			);
			check.equal(
				new Set(singleKeys).size,
				singleKeys.length,
				`no single key is bound twice: ${singleKeys.join(" ")}`,
			);
			const edit = SHORTCUTS.find((group) => group.title === "Edit");
			for (const tool of EDITOR_TOOLS) {
				const item = edit?.items.find(
					(candidate) => candidate.action === tool.label,
				);
				check.ok(item !== undefined, `${tool.label} is in the shortcut table`);
				check.deepEqual(item?.keys, [tool.key.toUpperCase()]);
				check.ok(item?.editing === true, `${tool.label} is an editing key`);
			}
			const keys = EDITOR_TOOLS.map((tool) => tool.key);
			check.ok(keys.includes("f") && keys.includes("l") && keys.includes("r"));
			check.ok(!keys.includes("g"), "G stays the pixel grid toggle");
			check.ok(!keys.includes("h"), "H stays the overview");
		},
	},
	{
		name: "fill, line, and rect writes on a sword.grid copy equal render --operations",
		run: async (check) => {
			const base = await tempDir("mc-asset-studio-tools-");
			const sword = await readFile(SWORD_GRID, "utf-8");
			const canvas = parseGridFile(sword);
			const target: ToolTarget = {
				width: canvas.width,
				height: canvas.height,
			};
			const cases: [string, unknown[]][] = [
				["fill", fillOperations([0, 0], BLUE, target)],
				["line", lineOperations([0, 15], [15, 0], RED, target)],
				["rect", rectOperations([2, 2], [9, 6], RED, false, target)],
				["rect-filled", rectOperations([9, 6], [2, 2], BLUE, true, target)],
			];
			await mkdir(join(base, "root"), { recursive: true });
			for (const [name] of cases)
				await writeFile(join(base, "root", `${name}.grid`), sword);
			const server = await startStudioServer({
				root: join(base, "root"),
				port: 0,
				watch: false,
				clientScript: "/* client */",
				allowWrite: true,
				writeToken: TOKEN,
			});
			try {
				for (const [name, operations] of cases) {
					const response = await http(server.port, "/api/edit", {
						method: "POST",
						headers: {
							origin: `http://127.0.0.1:${server.port}`,
							"content-type": "application/json",
							"x-mc-asset-token": TOKEN,
						},
						body: JSON.stringify({
							path: `${name}.grid`,
							baseHash: sha(sword),
							steps: [{ operations }],
							writePng: true,
						}),
					});
					check.equal(response.status, 200, `${name}: ${response.text}`);
					const opsPath = join(base, `${name}.json`);
					await writeFile(opsPath, JSON.stringify(operations));
					const rendered = join(base, `${name}-render.png`);
					const code = await runRender(
						SWORD_GRID,
						{ operations: opsPath, output: rendered },
						false,
						quietStreams(),
					);
					check.equal(code, 0, `${name}: render --operations`);
					const studioPng = new Uint8Array(
						await readFile(join(base, "root", `${name}.png`)),
					);
					const renderPng = new Uint8Array(await readFile(rendered));
					check.ok(
						sameBytes(studioPng, renderPng),
						`${name}: studio PNG equals render --operations byte for byte`,
					);
					const written = parseGridFile(
						await readFile(join(base, "root", `${name}.grid`), "utf-8"),
					);
					const expected = cloneCanvas(canvas);
					applyEditSteps(expected, [{ operations }]);
					check.deepEqual(
						[...flattenCanvas(written)],
						[...flattenCanvas(expected)],
						`${name}: written grid equals the client preview`,
					);
					check.ok(
						!sameBytes(flattenCanvas(written), flattenCanvas(canvas)),
						`${name}: the tool changed pixels`,
					);
				}
			} finally {
				await server.close();
				await rm(base, { recursive: true, force: true });
			}
		},
	},
	{
		name: "mirror modes give symmetric pixels and one undo removes every copy",
		run: (check) => {
			for (const [name, mirror] of MIRRORS) {
				for (const [width, height] of [
					[16, 16],
					[15, 9],
				] as const) {
					const original = blankCanvas(width, height);
					const target: ToolTarget = { width, height, mirror };
					// A brush stroke is several drawLine segments; add a line and both rects.
					const stroke = [
						...lineOperations([1, 1], [4, 2], RED, target),
						...lineOperations([4, 2], [6, 7], RED, target),
					];
					let history: History = EMPTY_HISTORY;
					history = historyPush(history, entry(stroke, "brush", RED));
					history = historyPush(
						history,
						entry(lineOperations([0, 8], [5, 0], RED, target), "line", RED),
					);
					history = historyPush(
						history,
						entry(rectOperations([2, 3], [4, 5], RED, false, target), "rect"),
					);
					history = historyPush(
						history,
						entry(rectOperations([0, 0], [1, 1], RED, true, target), "rect"),
					);
					const work = cloneCanvas(original);
					applyEditSteps(work, stagedSteps(history));
					check.ok(
						isSymmetric(work, mirror),
						`${name} ${width}×${height}: symmetric`,
					);
					// Without the mirror the same edits are not symmetric.
					const plain = cloneCanvas(original);
					applyEditSteps(plain, [
						{
							operations: lineOperations([0, 8], [5, 0], RED, {
								width,
								height,
							}),
						},
					]);
					check.ok(
						!isSymmetric(plain, mirror),
						`${name}: control is asymmetric`,
					);

					// Eraser strokes mirror too.
					const erase = lineOperations([1, 1], [6, 7], "transparent", target);
					history = historyPush(history, entry(erase, "eraser"));
					const erased = cloneCanvas(original);
					applyEditSteps(erased, stagedSteps(history));
					check.ok(isSymmetric(erased, mirror), `${name}: eraser symmetric`);

					// One undo restores the state before the step, mirror copies included.
					const beforeErase = cloneCanvas(original);
					applyEditSteps(beforeErase, stagedSteps(historyUndo(history)));
					check.deepEqual(
						[...flattenCanvas(beforeErase)],
						[...flattenCanvas(work)],
						`${name}: undo removes the mirrored eraser in one step`,
					);
					const first = historyPush(EMPTY_HISTORY, entry(stroke, "brush", RED));
					const undone = cloneCanvas(original);
					applyEditSteps(undone, stagedSteps(historyUndo(first)));
					check.equal(painted(undone), 0, `${name}: undo clears every copy`);
					const redone = cloneCanvas(original);
					applyEditSteps(redone, stagedSteps(first));
					const copies = name === "both" ? 4 : 2;
					check.ok(
						painted(redone) > copies,
						`${name}: the stroke painted its ${copies} copies`,
					);
				}
			}
			// A stroke on the axis maps onto itself and is not duplicated.
			check.equal(
				lineOperations([7, 0], [7, 4], RED, {
					width: 15,
					height: 9,
					mirror: { horizontal: true, vertical: false },
				}).length,
				1,
			);
		},
	},
	{
		name: "staged step list, undo, redo, and jump share one history",
		run: (check) => {
			const target: ToolTarget = { width: 16, height: 16 };
			const a = entry(fillOperations([0, 0], BLUE, target), "fill", BLUE);
			const b = entry(lineOperations([0, 0], [3, 0], RED, target), "line", RED);
			const c = entry(
				rectOperations([1, 1], [4, 3], RED, true, target),
				"rect",
				RED,
			);
			let history = [a, b, c].reduce(historyPush, EMPTY_HISTORY);
			check.equal(history.cursor, 3);
			check.equal(stagedSteps(history).length, 3);
			check.ok(canUndo(history) && !canRedo(history));

			history = historyJump(history, 1);
			check.deepEqual(stagedSteps(history), [a.step], "jump back to step 1");
			check.ok(canRedo(history), "later steps can be redone");
			check.deepEqual(
				historyRedo(history),
				historyJump(history, 2),
				"redo is a jump forward by one",
			);
			check.deepEqual(
				historyUndo(historyJump(history, 3)),
				historyJump(history, 2),
				"undo is a jump back by one",
			);
			check.equal(historyJump(history, 0).cursor, 0, "file as loaded");
			check.equal(historyJump(history, 99).cursor, 3, "jump is clamped");
			check.equal(historyUndo(historyJump(history, 0)).cursor, 0);

			const d = entry(
				lineOperations([5, 5], [6, 6], RED, target),
				"brush",
				RED,
			);
			const branched = historyPush(history, d);
			check.deepEqual(
				stagedSteps(branched),
				[a.step, d.step],
				"a new step after jumping back drops the undone steps",
			);
			check.ok(!canRedo(branched));

			// The preview after a jump equals applying the listed prefix.
			const canvas = blankCanvas(16, 16);
			const jumped = cloneCanvas(canvas);
			applyEditSteps(jumped, stagedSteps(historyJump(history, 2)));
			const manual = cloneCanvas(canvas);
			applyEditSteps(manual, [a.step, b.step]);
			check.deepEqual([...flattenCanvas(jumped)], [...flattenCanvas(manual)]);

			check.equal(describeStep(a), `Fill · 0,0 · ${BLUE}`);
			check.equal(describeStep(c), `Rect · 1,1 4×3 · ${RED}`);
			const mirrorH = { horizontal: true, vertical: false };
			check.equal(
				describeStep({
					step: {
						operations: lineOperations([1, 1], [2, 1], RED, {
							...target,
							mirror: mirrorH,
						}),
					},
					label: { tool: "brush", color: RED, mirror: mirrorH },
				}),
				`Brush · 1,1 14×1 · ${RED} · mirror H`,
			);
			check.equal(
				describeStep({
					step: { palette: { id: "s", color: "#112233FF" } },
					label: { tool: "recolor" },
				}),
				"Recolor · s → #112233FF",
			);
		},
	},
	{
		name: "palette match and recent colors",
		run: (check) => {
			const canvas = parseGridFile(
				"[palette]\n. = transparent\nR = #E04848FF role=base\n\n[grid]\nR.\n",
			);
			const entries = canvas.palette?.entries ?? [];
			check.equal(paletteMatch(entries, "#e04848ff"), "R");
			check.equal(paletteMatch(entries, "#00000000"), ".");
			check.equal(paletteMatch(entries, "#123456FF"), undefined);

			let recent: string[] = [];
			for (let index = 0; index < 10; index += 1)
				recent = pushRecentColor(
					recent,
					`#0000${index.toString(16).padStart(2, "0")}FF`,
				);
			check.equal(recent.length, RECENT_COLOR_LIMIT);
			check.equal(recent[0], "#000009FF", "newest first");
			recent = pushRecentColor(recent, "#000005ff");
			check.equal(recent[0], "#000005FF", "re-used colour moves to the front");
			check.equal(new Set(recent).size, recent.length, "no duplicates");
			check.deepEqual(pushRecentColor(recent, "transparent"), recent);
			check.deepEqual(parseRecentColors(JSON.stringify(recent)), recent);
			check.deepEqual(parseRecentColors("{"), []);
			check.deepEqual(parseRecentColors(null), []);
			check.deepEqual(
				parseRecentColors(JSON.stringify(["#ABCDEF12", 3, "red", "#abcdef12"])),
				["#ABCDEF12"],
				"malformed stored values are dropped",
			);
		},
	},
	{
		name: "Copy for agent exports staged steps as a batch apply_asset_operations accepts",
		run: async (check) => {
			const base = await tempDir("mc-asset-studio-agent-");
			try {
				const sword = parseGridFile(await readFile(SWORD_GRID, "utf-8"));
				const mcpx = ensureMcpxText(sword, () => undefined);
				const source = join(base, "sword.mcpx");
				await writeFile(source, mcpx);
				const canvas = parseMcpx(mcpx);
				const target: ToolTarget = {
					width: canvas.width,
					height: canvas.height,
					mirror: { horizontal: true, vertical: true },
				};
				const steps: EditStep[] = [
					{ operations: fillOperations([0, 0], BLUE, target) },
					{ operations: lineOperations([1, 14], [5, 10], RED, target) },
					{ operations: rectOperations([6, 6], [9, 9], RED, true, target) },
					{ operations: rectOperations([0, 0], [3, 2], BLUE, false, target) },
					{ palette: { id: "o", color: "#101040FF" } },
				];
				const operations = stagedBatch(canvas, steps);
				const types = new Set(
					operations.map((op) => (op as { type: string }).type),
				);
				for (const type of ["floodFill", "drawLine", "drawRect", "fillRect"])
					check.ok(types.has(type), `batch has ${type}`);
				check.ok(
					operations.every(
						(op) => typeof (op as { layerId?: unknown }).layerId === "string",
					),
					"every operation names its layer",
				);
				check.ok(
					operations.some(
						(op) =>
							typeof (op as { selection?: unknown }).selection === "string",
					),
					"the recolor becomes a selection-clipped fillRect",
				);

				const args = z.object(TOOL_INPUT_SCHEMAS.apply_asset_operations).parse({
					sourcePath: source,
					operations,
					outputPngPath: join(base, "agent.png"),
				});
				const result = await handleApplyAssetOperations(args);
				check.ok(
					result.isError !== true,
					`apply_asset_operations: ${JSON.stringify(result.content).slice(0, 400)}`,
				);
				const expected = cloneCanvas(canvas);
				applyEditSteps(expected, steps);
				const agentPixels = flattenCanvas(
					decodePng(new Uint8Array(await readFile(join(base, "agent.png"))))
						.canvas,
				);
				check.deepEqual(
					[...agentPixels],
					[...flattenCanvas(expected)],
					"the agent batch reproduces the staged edits",
				);

				const summary = agentSummary({
					path: "items/sword.mcpx",
					selection: { x: 1, y: 2, width: 3, height: 4 },
					operations,
				});
				const lines = summary.split("\n");
				check.equal(lines[0], "file: items/sword.mcpx");
				check.equal(lines[1], "selection: rect:1,2,3,4 (x 1..3, y 2..5)");
				const json = summary.slice(summary.indexOf("["));
				check.deepEqual(JSON.parse(json), operations, "the batch parses back");
			} finally {
				await rm(base, { recursive: true, force: true });
			}
		},
	},
];
