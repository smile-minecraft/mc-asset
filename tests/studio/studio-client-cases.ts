import {
	ancestorFolders,
	assetKind,
	assetStats,
	buildAssetTree,
	formatBytes,
	hasThumbnail,
	visibleRows,
} from "../../src/studio/client/assets.ts";
import {
	ICON_NAMES,
	iconMap,
	pixelPath,
} from "../../src/studio/client/icons.ts";
import {
	createPrefsStore,
	parsePrefs,
	pushRecent,
	RECENT_LIMIT,
	type StorageLike,
	serializePrefs,
} from "../../src/studio/client/prefs.ts";
import { SHORTCUTS, withShortcut } from "../../src/studio/client/shortcuts.ts";
import {
	fitZoom,
	GRID_MIN_ZOOM,
	MAX_ZOOM,
	MIN_ZOOM,
	pixelAt,
	rgbaHex,
	stepZoom,
	thumbnailPixels,
	ZOOM_STEPS,
	zoomLabel,
} from "../../src/studio/client/view-math.ts";
import { STUDIO_STYLES, studioPageHtml } from "../../src/studio/page.ts";
import type { StudioCase } from "./support.ts";

export type { StudioCheck } from "./support.ts";

const FILES = [
	{ path: "README.md", size: 10 },
	{ path: "assets/minecraft/models/item/gem.json", size: 20 },
	{ path: "assets/minecraft/textures/item/gem.png", size: 300 },
	{ path: "assets/minecraft/textures/item/gem.png.mcmeta", size: 40 },
	{ path: "pack.mcmeta", size: 50 },
	{ path: "src/gem.grid", size: 60 },
	{ path: "src/gem.mcpx", size: 70 },
	{ path: "src/notes.json", size: 80 },
	{ path: "tools/build.sh", size: 90 },
];

function memoryStorage(): StorageLike & { data: Map<string, string> } {
	const data = new Map<string, string>();
	return {
		data,
		getItem: (key) => data.get(key) ?? null,
		setItem: (key, value) => {
			data.set(key, value);
		},
	};
}

export const STUDIO_CLIENT_CASES: StudioCase[] = [
	{
		name: "asset kinds and per-kind counts match the workbench viewers",
		run: (check) => {
			check.equal(assetKind("a/b.PNG"), "png");
			check.equal(assetKind("x.grid"), "grid");
			check.equal(assetKind("x.mcpx"), "mcpx");
			check.equal(assetKind("assets/m/models/block/a.json"), "model");
			check.equal(assetKind("models/a.json"), "model");
			check.equal(assetKind("assets/m/blockstates/a.json"), "json");
			check.equal(assetKind("t.png.mcmeta"), "mcmeta");
			check.equal(assetKind("pack.mcmeta"), "mcmeta");
			check.equal(assetKind("en_us.lang"), "text");
			check.equal(assetKind("build.sh"), "other");
			check.ok(
				hasThumbnail("png") && hasThumbnail("grid") && hasThumbnail("mcpx"),
			);
			check.ok(!hasThumbnail("model") && !hasThumbnail("json"));
			check.deepEqual(ancestorFolders("a/b/c.png"), ["a", "a/b"]);
			check.deepEqual(ancestorFolders("c.png"), []);

			const stats = assetStats(FILES);
			check.equal(stats.total, 9);
			check.equal(stats.totalBytes, 720);
			check.deepEqual(stats.byKind, {
				png: 1,
				grid: 1,
				mcpx: 1,
				model: 1,
				mcmeta: 2,
				json: 1,
				text: 1,
				other: 1,
			});
			// assets, assets/minecraft, .../models, .../models/item,
			// .../textures, .../textures/item, src, tools
			check.equal(stats.folders, 8);
			check.equal(formatBytes(0), "0 B");
			check.equal(formatBytes(1023), "1023 B");
			check.equal(formatBytes(1024), "1 KB");
			check.equal(formatBytes(1536), "1.5 KB");
			check.equal(formatBytes(82124), "80.2 KB");
			check.equal(formatBytes(5 * 1024 * 1024), "5 MB");
		},
	},
	{
		name: "folder tree collapses, expands, and opens every folder holding a filter match",
		run: (check) => {
			const tree = buildAssetTree(FILES);
			check.equal(tree.count, 9);
			const top = visibleRows(tree, new Set(), "", 100);
			check.deepEqual(
				top.rows.map((row) => `${row.type}:${row.path}`),
				[
					"folder:assets",
					"folder:src",
					"folder:tools",
					"file:README.md",
					"file:pack.mcmeta",
				],
			);
			check.equal(top.matches, 9);
			check.equal(top.truncated, false);
			const assets = top.rows[0];
			check.ok(assets?.type === "folder" && assets.count === 3, "folder count");
			check.ok(assets?.type === "folder" && assets.expanded === false);

			const open = visibleRows(
				tree,
				new Set(["src", "assets", "assets/minecraft"]),
				"",
				100,
			);
			check.deepEqual(
				open.rows.map((row) => `${row.depth}:${row.path}`),
				[
					"0:assets",
					"1:assets/minecraft",
					"2:assets/minecraft/models",
					"2:assets/minecraft/textures",
					"0:src",
					"1:src/gem.grid",
					"1:src/gem.mcpx",
					"1:src/notes.json",
					"0:tools",
					"0:README.md",
					"0:pack.mcmeta",
				],
			);

			// A filter ignores the collapsed state and hides non-matching folders.
			const filtered = visibleRows(tree, new Set(), "GEM.P", 100);
			check.deepEqual(
				filtered.rows.map((row) => row.path),
				[
					"assets",
					"assets/minecraft",
					"assets/minecraft/textures",
					"assets/minecraft/textures/item",
					"assets/minecraft/textures/item/gem.png",
					"assets/minecraft/textures/item/gem.png.mcmeta",
				],
			);
			check.equal(filtered.matches, 2);
			check.ok(
				filtered.rows.every((row) => row.type === "file" || row.expanded),
				"filtered folders are open",
			);
			const none = visibleRows(tree, new Set(), "zzz", 100);
			check.equal(none.rows.length, 0);
			check.equal(none.matches, 0);

			const cut = visibleRows(tree, new Set(["src"]), "", 3);
			check.equal(cut.rows.length, 3);
			check.equal(cut.truncated, true);
		},
	},
	{
		name: "zoom comes from the step table: fit, steps, labels, grid threshold",
		run: (check) => {
			check.ok(
				ZOOM_STEPS.every(
					(step, index) => index === 0 || step > (ZOOM_STEPS[index - 1] ?? 0),
				),
				"steps ascend",
			);
			check.equal(MIN_ZOOM, 0.25);
			check.equal(MAX_ZOOM, 32);
			check.equal(GRID_MIN_ZOOM, 6);
			// A 16×16 texture in a large stage is capped at the largest step.
			check.equal(fitZoom(16, 16, 820, 735), 32);
			// Width and height fit independently (wide sheets use the width).
			check.equal(fitZoom(64, 16, 820, 735), 12);
			check.equal(fitZoom(64, 64, 820, 735), 11);
			// The 128×128 GUI scaling preview below a 256 px border editor
			// (283 px tall + 28 px gap) must fit in what is left: 3×, not 5×.
			check.equal(fitZoom(128, 128, 820, 735 - 311), 3);
			check.ok(128 * fitZoom(128, 128, 820, 735 - 311) <= 735 - 311);
			// Larger than the room: ½, then ¼ as the floor.
			check.equal(fitZoom(1000, 100, 820, 735), 0.5);
			check.equal(fitZoom(4000, 100, 820, 735), 0.25);
			check.equal(fitZoom(0, 0, 0, 0), 1);

			check.equal(stepZoom(1, 1), 2);
			check.equal(stepZoom(11, 1), 12);
			check.equal(stepZoom(11, -1), 10);
			check.equal(stepZoom(1, -1), 0.5);
			check.equal(stepZoom(0.5, -1), 0.25);
			check.equal(stepZoom(0.25, -1), 0.25);
			check.equal(stepZoom(32, 1), 32);
			check.equal(stepZoom(0.25, 1), 0.5);

			check.equal(zoomLabel(3), "3×");
			check.equal(zoomLabel(32), "32×");
			check.equal(zoomLabel(0.5), "50%");
			check.equal(zoomLabel(0.25), "25%");
		},
	},
	{
		name: "pointer read-out maps CSS offsets to pixels and formats RGBA",
		run: (check) => {
			check.deepEqual(pixelAt(0, 0, 8, 16, 16), { x: 0, y: 0, inside: true });
			check.deepEqual(pixelAt(127.9, 8, 8, 16, 16), {
				x: 15,
				y: 1,
				inside: true,
			});
			check.deepEqual(pixelAt(128, 8, 8, 16, 16), {
				x: 15,
				y: 1,
				inside: false,
			});
			check.deepEqual(pixelAt(-1, 3, 0.5, 16, 16), {
				x: 0,
				y: 6,
				inside: false,
			});
			check.equal(rgbaHex(217, 40, 47, 255), "#D9282FFF");
			check.equal(rgbaHex(0, 0, 0, 0), "#00000000");
		},
	},
	{
		name: "thumbnails downscale nearest-neighbour with integer arithmetic",
		run: (check) => {
			const small = new Uint8Array(4 * 4 * 4).fill(7);
			const same = thumbnailPixels(small, 4, 4, 32);
			check.equal(same.rgba, small, "small pictures are reused as-is");
			const width = 64;
			const height = 32;
			const rgba = new Uint8Array(width * height * 4);
			for (let y = 0; y < height; y += 1) {
				for (let x = 0; x < width; x += 1) {
					const offset = (y * width + x) * 4;
					rgba[offset] = x;
					rgba[offset + 1] = y;
					rgba[offset + 2] = 0;
					rgba[offset + 3] = 255;
				}
			}
			const thumb = thumbnailPixels(rgba, width, height, 32);
			check.equal(thumb.width, 32);
			check.equal(thumb.height, 16);
			const at = (x: number, y: number) => {
				const offset = (y * thumb.width + x) * 4;
				return [thumb.rgba[offset], thumb.rgba[offset + 1]];
			};
			check.deepEqual(at(0, 0), [0, 0]);
			check.deepEqual(at(1, 1), [2, 2]);
			check.deepEqual(at(31, 15), [62, 30]);
			const tall = thumbnailPixels(new Uint8Array(1 * 300 * 4), 1, 300, 32);
			check.deepEqual([tall.width, tall.height], [1, 32]);
		},
	},
	{
		name: "preferences survive malformed data and keep working without storage",
		run: (check) => {
			const defaults = parsePrefs(null);
			check.equal(defaults.grid, true);
			check.equal(defaults.expanded.size, 0);
			check.deepEqual(parsePrefs("{not json").recent, []);
			check.deepEqual(parsePrefs("42").recent, []);
			const mixed = parsePrefs(
				JSON.stringify({
					expanded: ["a", 3],
					recent: ["x.png", "y.grid"],
					lastOpened: 5,
					grid: "yes",
				}),
			);
			check.equal(mixed.expanded.size, 0, "a non-string entry drops the field");
			check.deepEqual(mixed.recent, ["x.png", "y.grid"]);
			check.equal(mixed.lastOpened, undefined);
			check.equal(mixed.grid, true);

			check.deepEqual(pushRecent(["a", "b", "c"], "b"), ["b", "a", "c"]);
			const long = Array.from({ length: 20 }, (_, index) => `f${index}`);
			check.equal(pushRecent(long, "new").length, RECENT_LIMIT);

			// Working storage: round trip under the per-root key.
			const storage = memoryStorage();
			const store = createPrefsStore(() => storage, "k");
			store.update({
				expanded: new Set(["b", "a"]),
				recent: ["x.png"],
				lastOpened: "x.png",
				grid: false,
			});
			check.equal(store.persistent, true);
			const reread = createPrefsStore(() => storage, "k").get();
			check.deepEqual([...reread.expanded], ["a", "b"]);
			check.deepEqual(reread.recent, ["x.png"]);
			check.equal(reread.lastOpened, "x.png");
			check.equal(reread.grid, false);
			check.equal(
				storage.data.get("k"),
				serializePrefs(reread),
				"serialization is stable",
			);

			// Touching localStorage throws (blocked site data).
			const blocked = createPrefsStore(() => {
				throw new Error("SecurityError");
			}, "k");
			check.equal(blocked.persistent, false);
			check.equal(blocked.get().grid, true);
			const after = blocked.update({ recent: ["y.png"], grid: false });
			check.deepEqual(after.recent, ["y.png"], "kept in memory");
			check.equal(blocked.get().grid, false);

			// Reads work but writes fail (quota exceeded).
			const full = createPrefsStore(
				() => ({
					getItem: () => null,
					setItem: () => {
						throw new Error("QuotaExceededError");
					},
				}),
				"k",
			);
			check.equal(full.persistent, true);
			full.update({ lastOpened: "z.png" });
			check.equal(full.persistent, false);
			check.equal(full.get().lastOpened, "z.png");

			// No storage at all.
			const missing = createPrefsStore(() => undefined, "k");
			missing.update({ grid: false });
			check.equal(missing.persistent, false);
			check.equal(missing.get().grid, false);
		},
	},
	{
		name: "pixel icons are 8×8 maps rendered as whole-pixel SVG runs",
		run: (check) => {
			check.ok(ICON_NAMES.length >= 30, "icon set");
			for (const name of ICON_NAMES) {
				const rows = iconMap(name);
				check.equal(rows.length, 8, `${name} rows`);
				for (const row of rows) {
					check.ok(/^[#.]{8}$/.test(row), `${name} row ${row}`);
				}
				check.ok(pixelPath(rows).length > 0, `${name} has pixels`);
			}
			check.equal(pixelPath(["##.#", "...."]), "M0 0h2v1h-2zM3 0h1v1h-1z");
			for (const kind of [
				"png",
				"grid",
				"mcpx",
				"model",
				"mcmeta",
				"json",
				"text",
				"other",
			] as const) {
				check.ok(ICON_NAMES.includes(kind), `icon for ${kind}`);
			}
		},
	},
	{
		name: "shortcut table feeds tooltips; the page follows the system theme",
		run: (check) => {
			check.equal(withShortcut("Zoom in", "Zoom in"), "Zoom in (+)");
			check.equal(
				withShortcut("Pixel grid", "Toggle the pixel grid"),
				"Pixel grid (G)",
			);
			check.equal(withShortcut("Overview", "nothing"), "Overview");
			const keys = SHORTCUTS.flatMap((group) =>
				group.items.map((item) => item.keys.join("+")),
			);
			check.ok(keys.includes("?"), "? opens the shortcut list");
			check.ok(keys.includes("Space+Drag"), "space pans");
			check.ok(keys.includes("Ctrl/Cmd+Wheel"), "wheel zooms");

			check.ok(
				STUDIO_STYLES.includes("@media (prefers-color-scheme: light)"),
				"light theme",
			);
			check.ok(STUDIO_STYLES.includes("prefers-reduced-motion"));
			const page = studioPageHtml("pack <x>");
			check.ok(page.includes('role="tree"'), "tree role");
			check.ok(page.includes('<dialog id="shortcuts"'), "shortcut dialog");
			check.ok(page.includes('id="readout"'), "pointer read-out");
			check.ok(page.includes('aria-label="Keyboard shortcuts"'));
			check.ok(page.includes("pack &lt;x&gt;"), "title is escaped");
			check.ok(!page.includes("<script>"), "no inline script");
			check.ok(!/https?:\/\//.test(STUDIO_STYLES), "no external resources");
		},
	},
];
