/// <reference lib="dom" />
/**
 * Opt-in pixel touch-ups for `.mcpx` / `.grid` sources (`--allow-write`).
 * Every edit is staged locally as a batch-operation step, previewed through
 * the same core engine, and written in one request: the server re-runs the
 * steps on the exact bytes the edit started from (sha256) and refuses the
 * write if anything else changed the file meanwhile.
 */
import { flattenCanvas, type PixelCanvas } from "../../sdk/browser.ts";
import { applyEditSteps, cloneCanvas, type EditStep } from "../steps.ts";
import { errorMessage, h, postJson } from "./dom.ts";
import { type IconName, icon } from "./icons.ts";
import type { RasterContext, RasterExtras, ViewerHost } from "./viewers.ts";

type Tool = "brush" | "eraser" | "picker" | "select";

interface Rect {
	x: number;
	y: number;
	width: number;
	height: number;
}

interface FileState {
	baseHash: string | undefined;
	staged: EditStep[];
	redo: EditStep[];
	conflictHash: string | undefined;
	selection: Rect | undefined;
}

const TOOLS: readonly {
	tool: Tool;
	label: string;
	key: string;
	icon: IconName;
}[] = [
	{ tool: "brush", label: "Brush", key: "b", icon: "brush" },
	{ tool: "eraser", label: "Eraser", key: "e", icon: "eraser" },
	{ tool: "picker", label: "Color picker", key: "i", icon: "picker" },
	{ tool: "select", label: "Rectangle selection", key: "m", icon: "select" },
];

function hex2(value: number): string {
	return value.toString(16).padStart(2, "0").toUpperCase();
}

export function createEditor(): RasterExtras {
	const files = new Map<string, FileState>();
	let tool: Tool = "brush";
	let color = "#000000FF";
	let layerId: string | undefined;
	let writePng = false;
	let keyHandler: ((event: KeyboardEvent) => void) | undefined;

	const state = (path: string): FileState => {
		let entry = files.get(path);
		if (entry === undefined) {
			entry = {
				baseHash: undefined,
				staged: [],
				redo: [],
				conflictHash: undefined,
				selection: undefined,
			};
			files.set(path, entry);
		}
		return entry;
	};

	const write = async (host: ViewerHost): Promise<void> => {
		const st = state(host.path);
		if (st.staged.length === 0 || st.baseHash === undefined) return;
		const result = await postJson<{
			hash: string;
			operations: number;
			png?: string;
		}>("/api/edit", {
			path: host.path,
			baseHash: st.baseHash,
			steps: st.staged,
			writePng,
		});
		if (result.ok) {
			st.staged = [];
			st.redo = [];
			st.conflictHash = undefined;
			st.baseHash = result.value.hash;
			host.status(
				`${host.path}: wrote ${result.value.operations} operation(s)${result.value.png === undefined ? "" : ` and ${result.value.png}`}`,
			);
		} else if (result.status === 409) {
			st.conflictHash = result.currentHash;
			host.status(`${host.path}: changed on disk — nothing was written`, true);
		} else {
			host.status(`${host.path}: [${result.code}] ${result.error}`, true);
		}
		host.rerender();
	};

	const push = (host: ViewerHost, step: EditStep): void => {
		const st = state(host.path);
		st.staged.push(step);
		st.redo = [];
		host.rerender();
	};

	const undo = (host: ViewerHost): void => {
		const st = state(host.path);
		const step = st.staged.pop();
		if (step !== undefined) st.redo.push(step);
		host.rerender();
	};

	const redo = (host: ViewerHost): void => {
		const st = state(host.path);
		const step = st.redo.pop();
		if (step !== undefined) st.staged.push(step);
		host.rerender();
	};

	return {
		prepare(host, canvas, hash) {
			const st = state(host.path);
			if (st.baseHash === undefined || st.staged.length === 0) {
				st.baseHash = hash;
				st.conflictHash = undefined;
			} else if (hash !== st.baseHash) {
				st.conflictHash = hash;
			}
			if (st.staged.length === 0) return canvas;
			const work = cloneCanvas(canvas);
			try {
				applyEditSteps(work, st.staged);
				return work;
			} catch (error) {
				host.status(
					`staged edits no longer apply: ${errorMessage(error)}`,
					true,
				);
				return canvas;
			}
		},

		paletteControl(host, entry) {
			if (entry.color.a === 0) return undefined;
			const value =
				`#${hex2(entry.color.r)}${hex2(entry.color.g)}${hex2(entry.color.b)}`.toLowerCase();
			return h("input", {
				type: "color",
				value,
				title: `Recolor ${entry.id} (keeps its symbol and role)`,
				"aria-label": `Recolor palette entry ${entry.id}`,
				onclick: (event: Event) => event.stopPropagation(),
				onchange: (event: Event) => {
					const picked = (event.target as HTMLInputElement).value.toUpperCase();
					push(host, {
						palette: { id: entry.id, color: `${picked}${hex2(entry.color.a)}` },
					});
				},
			});
		},

		attach(context: RasterContext) {
			const { host, canvas, element, zoom } = context;
			const st = state(host.path);
			const layers = canvas.layers.map((layer) => layer.id);
			if (layerId === undefined || !layers.includes(layerId))
				layerId = layers[0];
			const layerKey = canvas.layers.length > 1 ? { layerId } : {};

			// Toolbar: tools, colour, layer, history, write.
			const toolButtons = TOOLS.map((entry) =>
				h(
					"button",
					{
						type: "button",
						className: "tool",
						"aria-pressed": String(tool === entry.tool),
						"aria-label": entry.label,
						"aria-keyshortcuts": entry.key.toUpperCase(),
						title: `${entry.label} (${entry.key.toUpperCase()})`,
						onclick: () => {
							tool = entry.tool;
							host.rerender();
						},
					},
					[icon(entry.icon)],
				),
			);
			const colorInput = h("input", {
				type: "color",
				value: color.slice(0, 7).toLowerCase(),
				"aria-label": "Brush color",
				onchange: (event: Event) => {
					color = `${(event.target as HTMLInputElement).value.toUpperCase()}FF`;
					host.rerender();
				},
			});
			const layerSelect = h(
				"select",
				{
					"aria-label": "Target layer",
					onchange: (event: Event) => {
						layerId = (event.target as HTMLSelectElement).value;
						// Re-attach so strokes and the selection summary target the new layer.
						host.rerender();
					},
				},
				layers.map((id) =>
					h("option", { value: id, selected: id === layerId }, [id]),
				),
			);
			host.toolbar.append(
				h(
					"div",
					{ className: "group", role: "group", "aria-label": "Tools" },
					toolButtons,
				),
				h("div", { className: "group", role: "group", "aria-label": "Color" }, [
					colorInput,
					h("span", { className: "badge", title: "Brush color" }, [color]),
					layers.length > 1 ? layerSelect : "",
				]),
				h(
					"div",
					{ className: "group", role: "group", "aria-label": "History" },
					[
						h(
							"button",
							{
								type: "button",
								className: "tool",
								disabled: st.staged.length === 0,
								title: "Undo (Ctrl/Cmd+Z)",
								"aria-label": "Undo",
								"aria-keyshortcuts": "Control+Z Meta+Z",
								onclick: () => undo(host),
							},
							[icon("undo")],
						),
						h(
							"button",
							{
								type: "button",
								className: "tool",
								disabled: st.redo.length === 0,
								title: "Redo (Ctrl/Cmd+Shift+Z)",
								"aria-label": "Redo",
								"aria-keyshortcuts": "Control+Shift+Z Meta+Shift+Z",
								onclick: () => redo(host),
							},
							[icon("redo")],
						),
						h("span", { className: "badge" }, [`${st.staged.length} staged`]),
					],
				),
				h("div", { className: "group", role: "group", "aria-label": "Write" }, [
					h(
						"label",
						{ title: "Also write the rendered PNG next to the source" },
						[
							h("input", {
								type: "checkbox",
								checked: writePng,
								onchange: (event: Event) => {
									writePng = (event.target as HTMLInputElement).checked;
								},
							}),
							"+PNG",
						],
					),
					h(
						"button",
						{
							type: "button",
							className: "primary labelled",
							title: "Write staged edits (Ctrl/Cmd+S)",
							"aria-keyshortcuts": "Control+S Meta+S",
							disabled: st.staged.length === 0 || st.conflictHash !== undefined,
							onclick: () => {
								write(host);
							},
						},
						[icon("write"), "Write"],
					),
				]),
			);

			// Conflict and selection panels.
			const panel: (Node | string)[] = [];
			if (st.conflictHash !== undefined) {
				panel.push(
					h("div", { className: "conflict", role: "alert" }, [
						h("strong", {}, ["Changed on disk"]),
						h("p", {}, [
							`Another writer changed ${host.path} after your edits started. Your ${st.staged.length} staged step(s) were not written.`,
						]),
						h(
							"button",
							{
								type: "button",
								onclick: () => {
									st.staged = [];
									st.redo = [];
									st.conflictHash = undefined;
									st.baseHash = undefined;
									host.rerender();
								},
							},
							["Discard mine, keep theirs"],
						),
						h(
							"button",
							{
								type: "button",
								onclick: () => {
									st.baseHash = st.conflictHash;
									st.conflictHash = undefined;
									host.rerender();
								},
							},
							["Re-apply mine on the new version"],
						),
					]),
				);
			}
			const sel = st.selection;
			if (sel !== undefined) {
				const summary = selectionSummary(
					host.path,
					sel,
					color,
					canvas.layers.length > 1 ? layerId : undefined,
				);
				panel.push(
					h("dl", { className: "kv" }, [
						h("dt", {}, ["selection"]),
						h("dd", {}, [`rect:${sel.x},${sel.y},${sel.width},${sel.height}`]),
					]),
					h("pre", { className: "summary" }, [summary]),
					h(
						"button",
						{
							type: "button",
							onclick: async () => {
								try {
									await navigator.clipboard.writeText(summary);
									host.status("Selection summary copied");
								} catch (error) {
									host.status(`copy failed: ${errorMessage(error)}`, true);
								}
							},
						},
						["Copy for agent"],
					),
				);
			}
			host.inspect.prepend(
				h("section", {}, [
					h("h2", {}, ["Edit"]),
					h("p", { className: "note" }, [
						"Edits stay staged until Write; each step runs as mc-asset batch operations and the file is replaced atomically.",
					]),
					...panel,
				]),
			);

			// Pointer tools on the pixel canvas.
			const wrap = h("div", { className: "edit-wrap" });
			element.replaceWith(wrap);
			const overlay = h("div", {
				className: "selection",
				hidden: sel === undefined,
			});
			wrap.append(element, overlay);
			const showRect = (rect: Rect | undefined): void => {
				overlay.hidden = rect === undefined;
				if (rect === undefined) return;
				overlay.style.left = `${rect.x * zoom}px`;
				overlay.style.top = `${rect.y * zoom}px`;
				overlay.style.width = `${rect.width * zoom}px`;
				overlay.style.height = `${rect.height * zoom}px`;
			};
			showRect(sel);
			element.style.cursor = tool === "picker" ? "copy" : "crosshair";
			const pixelAt = (event: PointerEvent): [number, number] => {
				const rect = element.getBoundingClientRect();
				const x = Math.floor((event.clientX - rect.left) / zoom);
				const y = Math.floor((event.clientY - rect.top) / zoom);
				return [
					Math.max(0, Math.min(canvas.width - 1, x)),
					Math.max(0, Math.min(canvas.height - 1, y)),
				];
			};
			const repaint = (): void => {
				const ctx = element.getContext("2d");
				if (ctx === null) return;
				const rgba = flattenCanvas(canvas);
				const clamped = new Uint8ClampedArray(rgba.length);
				clamped.set(rgba);
				ctx.putImageData(
					new ImageData(clamped, canvas.width, canvas.height),
					0,
					0,
				);
			};
			let stroke: unknown[] | undefined;
			let last: [number, number] | undefined;
			let anchor: [number, number] | undefined;
			const paint = (to: [number, number]): void => {
				const from = last ?? to;
				const op = {
					type: "drawLine",
					from,
					to,
					color: tool === "eraser" ? "transparent" : color,
					...layerKey,
				};
				try {
					applyEditSteps(canvas as PixelCanvas, [{ operations: [op] }]);
					stroke?.push(op);
					repaint();
				} catch (error) {
					host.status(errorMessage(error), true);
				}
				last = to;
			};
			let dragging = false;
			element.addEventListener("pointerdown", (event) => {
				dragging = true;
				try {
					element.setPointerCapture(event.pointerId);
				} catch {
					// synthetic or already-released pointers cannot be captured
				}
				const point = pixelAt(event);
				if (tool === "picker") {
					const rgba = flattenCanvas(canvas);
					const offset = (point[1] * canvas.width + point[0]) * 4;
					color = `#${[0, 1, 2, 3].map((i) => hex2(rgba[offset + i] ?? 0)).join("")}`;
					host.rerender();
					return;
				}
				if (tool === "select") {
					anchor = point;
					showRect({ x: point[0], y: point[1], width: 1, height: 1 });
					return;
				}
				stroke = [];
				last = undefined;
				paint(point);
			});
			element.addEventListener("pointermove", (event) => {
				if (!dragging) return;
				const point = pixelAt(event);
				if (tool === "select" && anchor !== undefined) {
					showRect(rectOf(anchor, point));
					return;
				}
				if (
					stroke !== undefined &&
					(last === undefined || last[0] !== point[0] || last[1] !== point[1])
				) {
					paint(point);
				}
			});
			element.addEventListener("pointerup", (event) => {
				if (!dragging) return;
				dragging = false;
				if (tool === "select" && anchor !== undefined) {
					st.selection = rectOf(anchor, pixelAt(event));
					anchor = undefined;
					host.rerender();
					return;
				}
				if (stroke !== undefined && stroke.length > 0) {
					const ops = stroke;
					stroke = undefined;
					push(host, { operations: ops });
				}
			});

			if (keyHandler !== undefined)
				document.removeEventListener("keydown", keyHandler);
			keyHandler = (event: KeyboardEvent) => {
				const target = event.target as HTMLElement | null;
				if (target !== null && /^(INPUT|SELECT|TEXTAREA)$/.test(target.tagName))
					return;
				const mod = event.metaKey || event.ctrlKey;
				if (mod && event.key.toLowerCase() === "z") {
					event.preventDefault();
					if (event.shiftKey) redo(host);
					else undo(host);
					return;
				}
				if (mod && event.key.toLowerCase() === "y") {
					event.preventDefault();
					redo(host);
					return;
				}
				if (mod && event.key.toLowerCase() === "s") {
					event.preventDefault();
					write(host);
					return;
				}
				const match = TOOLS.find(
					(entry) => entry.key === event.key.toLowerCase(),
				);
				if (!mod && match !== undefined) {
					tool = match.tool;
					host.rerender();
				}
			};
			document.addEventListener("keydown", keyHandler);
			host.onDispose(() => {
				if (keyHandler !== undefined)
					document.removeEventListener("keydown", keyHandler);
				keyHandler = undefined;
			});
		},
	};
}

function rectOf(a: [number, number], b: [number, number]): Rect {
	const x = Math.min(a[0], b[0]);
	const y = Math.min(a[1], b[1]);
	return {
		x,
		y,
		width: Math.abs(a[0] - b[0]) + 1,
		height: Math.abs(a[1] - b[1]) + 1,
	};
}

/** Plain-text hand-off for an agent: where, and a ready-to-edit batch. */
export function selectionSummary(
	path: string,
	rect: Rect,
	color: string,
	layerId: string | undefined,
): string {
	const layer = layerId === undefined ? {} : { layerId };
	const operations = [{ type: "fillRect", rect: { ...rect }, color, ...layer }];
	return [
		`file: ${path}`,
		`selection: rect:${rect.x},${rect.y},${rect.width},${rect.height} (x ${rect.x}..${rect.x + rect.width - 1}, y ${rect.y}..${rect.y + rect.height - 1})`,
		"suggested operations (mc-asset batch JSON, apply_asset_operations / --operations):",
		JSON.stringify(operations, null, 2),
	].join("\n");
}
