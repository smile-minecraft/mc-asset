/// <reference lib="dom" />
/**
 * Opt-in pixel touch-ups for `.mcpx` / `.grid` sources (`--allow-write`).
 * Every edit is staged locally as a batch-operation step, previewed through
 * the same core engine, and written in one request: the server re-runs the
 * steps on the exact bytes the edit started from (sha256) and refuses the
 * write if anything else changed the file meanwhile. The tool logic itself
 * (operations, mirroring, history) lives in `tools.ts`.
 */
import { flattenCanvas, type PixelCanvas } from "../../sdk/browser.ts";
import { applyEditSteps, cloneCanvas } from "../steps.ts";
import { errorMessage, h, postJson } from "./dom.ts";
import { icon } from "./icons.ts";
import { withShortcut } from "./shortcuts.ts";
import {
	agentSummary,
	canRedo,
	canUndo,
	colorHex,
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
	NO_MIRROR,
	type Point,
	paletteMatch,
	parseRecentColors,
	pushRecentColor,
	type Rect,
	rectOf,
	rectOperations,
	type StagedEntry,
	stagedBatch,
	stagedSteps,
	type Tool,
	type ToolTarget,
} from "./tools.ts";
import type { RasterContext, RasterExtras, ViewerHost } from "./viewers.ts";

interface FileState {
	baseHash: string | undefined;
	/** The file canvas as loaded (before staged steps), for the agent batch. */
	base: PixelCanvas | undefined;
	history: History;
	conflictHash: string | undefined;
	selection: Rect | undefined;
}

const RECENT_KEY = "mc-asset-studio:recent-colors";

function loadRecent(): string[] {
	try {
		return parseRecentColors(window.localStorage.getItem(RECENT_KEY));
	} catch {
		return [];
	}
}

function saveRecent(recent: readonly string[]): void {
	try {
		window.localStorage.setItem(RECENT_KEY, JSON.stringify(recent));
	} catch {
		// blocked or full storage: the list still lives for this tab
	}
}

function swatchButton(
	color: string,
	label: string,
	onclick: () => void,
): HTMLButtonElement {
	const inner = h("i");
	inner.style.background = `#${color.slice(1)}`;
	return h(
		"button",
		{
			type: "button",
			className: "swatch-button",
			title: label,
			"aria-label": label,
			onclick,
		},
		[h("span", { className: "swatch" }, [inner])],
	);
}

export function createEditor(): RasterExtras {
	const files = new Map<string, FileState>();
	let tool: Tool = "brush";
	let color = "#000000FF";
	let mirror: Mirror = NO_MIRROR;
	let recent = loadRecent();
	let layerId: string | undefined;
	let writePng = false;
	let keyHandler: ((event: KeyboardEvent) => void) | undefined;

	const state = (path: string): FileState => {
		let entry = files.get(path);
		if (entry === undefined) {
			entry = {
				baseHash: undefined,
				base: undefined,
				history: EMPTY_HISTORY,
				conflictHash: undefined,
				selection: undefined,
			};
			files.set(path, entry);
		}
		return entry;
	};

	const write = async (host: ViewerHost): Promise<void> => {
		const st = state(host.path);
		const steps = stagedSteps(st.history);
		if (steps.length === 0 || st.baseHash === undefined) return;
		const result = await postJson<{
			hash: string;
			operations: number;
			png?: string;
		}>("/api/edit", {
			path: host.path,
			baseHash: st.baseHash,
			steps,
			writePng,
		});
		if (result.ok) {
			st.history = EMPTY_HISTORY;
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

	const commit = (host: ViewerHost, entry: StagedEntry): void => {
		const st = state(host.path);
		st.history = historyPush(st.history, entry);
		const used = entry.label.color;
		if (used !== undefined && entry.label.tool !== "eraser") {
			recent = pushRecentColor(recent, used);
			saveRecent(recent);
		}
		host.rerender();
	};

	const move = (
		host: ViewerHost,
		change: (history: History) => History,
	): void => {
		const st = state(host.path);
		st.history = change(st.history);
		host.rerender();
	};

	const setColor = (host: ViewerHost, value: string): void => {
		color = value.toUpperCase();
		host.rerender();
	};

	return {
		prepare(host, canvas, hash) {
			const st = state(host.path);
			const staged = stagedSteps(st.history);
			if (st.baseHash === undefined || staged.length === 0) {
				st.baseHash = hash;
				st.conflictHash = undefined;
			} else if (hash !== st.baseHash) {
				st.conflictHash = hash;
			}
			st.base = canvas;
			// Always paint on a copy: tool previews mutate the shown canvas.
			const work = cloneCanvas(canvas);
			if (staged.length === 0) return work;
			try {
				applyEditSteps(work, staged);
				return work;
			} catch (error) {
				host.status(
					`staged edits no longer apply: ${errorMessage(error)}`,
					true,
				);
				return cloneCanvas(canvas);
			}
		},

		paletteSelect(host, entry) {
			setColor(host, colorHex(entry.color));
		},

		paletteCurrent(entry) {
			return colorHex(entry.color) === color;
		},

		paletteControl(host, entry) {
			if (entry.color.a === 0) return undefined;
			const hex = colorHex(entry.color);
			return h("input", {
				type: "color",
				value: hex.slice(0, 7).toLowerCase(),
				title: `Recolor ${entry.id} (keeps its symbol and role)`,
				"aria-label": `Recolor palette entry ${entry.id}`,
				onclick: (event: Event) => event.stopPropagation(),
				onkeydown: (event: Event) => event.stopPropagation(),
				onchange: (event: Event) => {
					const picked = (event.target as HTMLInputElement).value.toUpperCase();
					commit(host, {
						step: {
							palette: { id: entry.id, color: `${picked}${hex.slice(7)}` },
						},
						label: { tool: "recolor" },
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
			const target: ToolTarget = {
				width: canvas.width,
				height: canvas.height,
				layerId: canvas.layers.length > 1 ? layerId : undefined,
				mirror,
			};
			const entries = canvas.palette?.entries ?? [];
			const matched = paletteMatch(entries, color);
			const stagedCount = st.history.cursor;

			// Toolbar: tools, mirror, colour, layer, history, write.
			const toolButtons = EDITOR_TOOLS.map((entry) =>
				h(
					"button",
					{
						type: "button",
						className: "tool",
						"aria-pressed": String(tool === entry.tool),
						"aria-label": entry.label,
						"aria-keyshortcuts": entry.key.toUpperCase(),
						title:
							entry.tool === "rect"
								? `${withShortcut(entry.label, entry.label)}, Shift: filled`
								: withShortcut(entry.label, entry.label),
						onclick: () => {
							tool = entry.tool;
							host.rerender();
						},
					},
					[icon(entry.icon)],
				),
			);
			const mirrorButton = (
				axis: "horizontal" | "vertical",
				label: string,
			): HTMLButtonElement =>
				h(
					"button",
					{
						type: "button",
						className: "tool",
						"aria-pressed": String(mirror[axis]),
						"aria-label": label,
						title: `${label} (brush, eraser, line, rectangle)`,
						onclick: () => {
							mirror = { ...mirror, [axis]: !mirror[axis] };
							host.rerender();
						},
					},
					[icon(axis === "horizontal" ? "mirror-h" : "mirror-v")],
				);
			const colorInput = h("input", {
				type: "color",
				value: color.slice(0, 7).toLowerCase(),
				"aria-label": "Brush color",
				onchange: (event: Event) => {
					setColor(
						host,
						`${(event.target as HTMLInputElement).value.toUpperCase()}FF`,
					);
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
				h(
					"div",
					{ className: "group", role: "group", "aria-label": "Mirror" },
					[
						mirrorButton("horizontal", "Mirror horizontally"),
						mirrorButton("vertical", "Mirror vertically"),
					],
				),
				h("div", { className: "group", role: "group", "aria-label": "Color" }, [
					colorInput,
					h(
						"span",
						{
							className: "badge",
							title:
								matched === undefined
									? "Brush color"
									: `Brush color = palette entry ${matched}`,
						},
						[matched === undefined ? color : `${color} · ${matched}`],
					),
					recent.length > 0
						? h(
								"span",
								{
									className: "recent",
									role: "group",
									"aria-label": "Recent colors",
								},
								recent.map((value) =>
									swatchButton(value, `Use recent color ${value}`, () =>
										setColor(host, value),
									),
								),
							)
						: "",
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
								disabled: !canUndo(st.history),
								title: "Undo (Ctrl/Cmd+Z)",
								"aria-label": "Undo",
								"aria-keyshortcuts": "Control+Z Meta+Z",
								onclick: () => move(host, historyUndo),
							},
							[icon("undo")],
						),
						h(
							"button",
							{
								type: "button",
								className: "tool",
								disabled: !canRedo(st.history),
								title: "Redo (Ctrl/Cmd+Shift+Z)",
								"aria-label": "Redo",
								"aria-keyshortcuts": "Control+Shift+Z Meta+Shift+Z",
								onclick: () => move(host, historyRedo),
							},
							[icon("redo")],
						),
						h("span", { className: "badge" }, [`${stagedCount} staged`]),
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
							disabled: stagedCount === 0 || st.conflictHash !== undefined,
							onclick: () => {
								write(host);
							},
						},
						[icon("write"), "Write"],
					),
				]),
			);

			// Edit panel: conflict, staged steps, selection, agent hand-off.
			const panel: (Node | string)[] = [];
			if (st.conflictHash !== undefined) {
				panel.push(
					h("div", { className: "conflict", role: "alert" }, [
						h("strong", {}, ["Changed on disk"]),
						h("p", {}, [
							`Another writer changed ${host.path} after your edits started. Your ${stagedCount} staged step(s) were not written.`,
						]),
						h(
							"button",
							{
								type: "button",
								onclick: () => {
									st.history = EMPTY_HISTORY;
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
			if (st.history.entries.length > 0) {
				const stepButton = (count: number, text: string): HTMLLIElement =>
					h(
						"li",
						{
							className: count > st.history.cursor ? "undone" : "",
						},
						[
							h(
								"button",
								{
									type: "button",
									"aria-current":
										count === st.history.cursor ? "step" : undefined,
									title:
										count === 0
											? "Undo every staged step"
											: `Go back to the state after step ${count}`,
									onclick: () =>
										move(host, (history) => historyJump(history, count)),
								},
								[text],
							),
						],
					);
				panel.push(
					h("h3", {}, ["Staged steps"]),
					h("ol", { className: "steps", start: "0" }, [
						stepButton(0, "File as loaded"),
						...st.history.entries.map((entry, index) =>
							stepButton(index + 1, describeStep(entry)),
						),
					]),
				);
			}
			const sel = st.selection;
			if (sel !== undefined) {
				panel.push(
					h("dl", { className: "kv" }, [
						h("dt", {}, ["selection"]),
						h("dd", {}, [`rect:${sel.x},${sel.y},${sel.width},${sel.height}`]),
					]),
				);
			}
			if (sel !== undefined || stagedCount > 0) {
				let summary: string;
				try {
					const operations =
						stagedCount > 0 && st.base !== undefined
							? stagedBatch(st.base, stagedSteps(st.history))
							: sel !== undefined
								? rectOperations(
										[sel.x, sel.y],
										[sel.x + sel.width - 1, sel.y + sel.height - 1],
										color,
										true,
										{ ...target, mirror: NO_MIRROR },
									)
								: [];
					summary = agentSummary({
						path: host.path,
						selection: sel,
						operations,
					});
				} catch (error) {
					summary = `staged edits no longer apply: ${errorMessage(error)}`;
				}
				panel.push(
					h("pre", { className: "summary" }, [summary]),
					h(
						"button",
						{
							type: "button",
							title:
								"Copy the file, the selection, and the staged steps (or a fill for the selection) as one batch",
							onclick: async () => {
								try {
									await navigator.clipboard.writeText(summary);
									host.status("Batch for the agent copied");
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
			if (mirror.horizontal) {
				const axis = h("div", { className: "mirror-axis vertical" });
				axis.style.left = `${(canvas.width * zoom) / 2}px`;
				wrap.append(axis);
			}
			if (mirror.vertical) {
				const axis = h("div", { className: "mirror-axis horizontal" });
				axis.style.top = `${(canvas.height * zoom) / 2}px`;
				wrap.append(axis);
			}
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
			const pixelAt = (event: PointerEvent): Point => {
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
			const apply = (operations: readonly unknown[]): boolean => {
				try {
					applyEditSteps(canvas, [{ operations }]);
					return true;
				} catch (error) {
					host.status(errorMessage(error), true);
					return false;
				}
			};
			const paintColor = (): string =>
				tool === "eraser" ? "transparent" : color;

			// Brush / eraser: one drawLine per pointer segment, mirrored.
			let stroke: unknown[] | undefined;
			let last: Point | undefined;
			const paint = (to: Point): void => {
				const operations = lineOperations(last ?? to, to, paintColor(), target);
				if (apply(operations)) {
					stroke?.push(...operations);
					repaint();
				}
				last = to;
			};

			// Line / rectangle: preview on a snapshot until the pointer is released.
			let anchor: Point | undefined;
			let snapshot: Uint8Array[] | undefined;
			let shape: unknown[] = [];
			const shapeOperations = (to: Point, filled: boolean): unknown[] =>
				anchor === undefined
					? []
					: tool === "line"
						? lineOperations(anchor, to, color, target)
						: rectOperations(anchor, to, color, filled, target);
			const restore = (): void => {
				if (snapshot === undefined) return;
				canvas.layers.forEach((layer, index) => {
					const saved = snapshot?.[index];
					if (saved !== undefined) layer.pixels.set(saved);
				});
			};
			const previewShape = (to: Point, filled: boolean): void => {
				restore();
				const operations = shapeOperations(to, filled);
				shape = apply(operations) ? operations : [];
				repaint();
			};

			let dragging = false;
			element.addEventListener("pointerdown", (event) => {
				if (event.button !== 0) return;
				dragging = true;
				try {
					element.setPointerCapture(event.pointerId);
				} catch {
					// synthetic or already-released pointers cannot be captured
				}
				const point = pixelAt(event);
				switch (tool) {
					case "picker": {
						dragging = false;
						const rgba = flattenCanvas(canvas);
						const offset = (point[1] * canvas.width + point[0]) * 4;
						setColor(
							host,
							colorHex({
								r: rgba[offset] ?? 0,
								g: rgba[offset + 1] ?? 0,
								b: rgba[offset + 2] ?? 0,
								a: rgba[offset + 3] ?? 0,
							}),
						);
						return;
					}
					case "select":
						anchor = point;
						showRect({ x: point[0], y: point[1], width: 1, height: 1 });
						return;
					case "fill": {
						dragging = false;
						const operations = fillOperations(point, color, target);
						if (apply(operations)) {
							commit(host, {
								step: { operations },
								label: { tool: "fill", color },
							});
						}
						return;
					}
					case "line":
					case "rect":
						anchor = point;
						snapshot = canvas.layers.map(
							(layer) => new Uint8Array(layer.pixels),
						);
						previewShape(point, event.shiftKey);
						return;
					default:
						stroke = [];
						last = undefined;
						paint(point);
				}
			});
			element.addEventListener("pointermove", (event) => {
				if (!dragging) return;
				const point = pixelAt(event);
				if (tool === "select" && anchor !== undefined) {
					showRect(rectOf(anchor, point));
					return;
				}
				if ((tool === "line" || tool === "rect") && anchor !== undefined) {
					previewShape(point, event.shiftKey);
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
				const point = pixelAt(event);
				if (tool === "select" && anchor !== undefined) {
					st.selection = rectOf(anchor, point);
					anchor = undefined;
					host.rerender();
					return;
				}
				if ((tool === "line" || tool === "rect") && anchor !== undefined) {
					const filled = tool === "rect" && event.shiftKey;
					previewShape(point, filled);
					anchor = undefined;
					snapshot = undefined;
					if (shape.length > 0) {
						commit(host, {
							step: { operations: shape },
							label: { tool, color, mirror },
						});
					}
					return;
				}
				if (stroke !== undefined && stroke.length > 0) {
					const operations = stroke;
					stroke = undefined;
					commit(host, {
						step: { operations },
						label: {
							tool,
							color: tool === "eraser" ? undefined : color,
							mirror,
						},
					});
				}
			});
			element.addEventListener("pointercancel", () => {
				if (!dragging) return;
				dragging = false;
				restore();
				anchor = undefined;
				snapshot = undefined;
				stroke = undefined;
				host.rerender();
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
					move(host, event.shiftKey ? historyRedo : historyUndo);
					return;
				}
				if (mod && event.key.toLowerCase() === "y") {
					event.preventDefault();
					move(host, historyRedo);
					return;
				}
				if (mod && event.key.toLowerCase() === "s") {
					event.preventDefault();
					write(host);
					return;
				}
				const match = EDITOR_TOOLS.find(
					(entry) => entry.key === event.key.toLowerCase(),
				);
				if (!mod && !event.altKey && match !== undefined) {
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
