/// <reference lib="dom" />
import {
	ancestorFolders,
	assetStats,
	buildAssetTree,
	type FolderNode,
	hasThumbnail,
	visibleRows,
} from "./assets.ts";
import { byId, errorMessage, getJson, h } from "./dom.ts";
import {
	type HomeContext,
	kindIcon,
	renderHome,
	shortcutTable,
	type ValidateResponse,
	type ValidationState,
} from "./home.ts";
import { icon } from "./icons.ts";
import { createPrefsStore, pushRecent, type StorageLike } from "./prefs.ts";
import { withShortcut } from "./shortcuts.ts";
import { createThumbnailLoader } from "./thumbs.ts";
import {
	fitZoom,
	GRID_MIN_ZOOM,
	MAX_ZOOM,
	MIN_ZOOM,
	pixelAt,
	rgbaHex,
	stepZoom,
	zoomLabel,
} from "./view-math.ts";
import {
	type RasterExtras,
	type Rgba,
	type Surface,
	type SurfacePicture,
	type ViewerHost,
	viewerKind,
	viewMarkdown,
	viewModel,
	viewPng,
	viewRasterSource,
	viewText,
	viewUnsupported,
} from "./viewers.ts";

export interface StudioInfo {
	readonly name: string;
	readonly version: string;
	readonly pack: boolean;
	readonly focus: string | null;
	readonly writable: boolean;
}

interface TreeResponse {
	readonly files: readonly { path: string; size: number }[];
	readonly truncated: boolean;
}

type Background = "checker" | "dark" | "light";

/** Tree rows rendered at once; the filter narrows larger packs. */
const TREE_RENDER_LIMIT = 3000;
/** Stage padding kept free around a fitted picture (CSS px, both sides). */
const STAGE_PADDING = 48;
/** Minimum gap between two wheel-zoom steps, so one flick is one step. */
const WHEEL_STEP_MS = 70;

export interface StudioAppOptions {
	/** Build raster extras once the server info is known (editor mode). */
	readonly extras?:
		| ((info: StudioInfo, host: () => ViewerHost) => RasterExtras | undefined)
		| undefined;
}

function browserStorage(): StorageLike | undefined {
	// Reading `window.localStorage` itself throws when site data is blocked.
	return typeof localStorage === "undefined" ? undefined : localStorage;
}

function isTypingTarget(target: EventTarget | null): boolean {
	const el = target as HTMLElement | null;
	return (
		el !== null &&
		(/^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName) || el.isContentEditable)
	);
}

export async function startStudioApp(
	options: StudioAppOptions = {},
): Promise<void> {
	const info = await getJson<StudioInfo>("/api/info");
	const treeEl = byId<HTMLUListElement>("tree");
	const treeNote = byId("tree-note");
	const filterEl = byId<HTMLInputElement>("filter");
	const toolbar = byId("toolbar");
	const stage = byId("stage");
	const inspect = byId("inspect");
	const statusEl = byId("status");
	const readoutEl = byId("readout");
	const liveBadge = byId("live-badge");
	const modeBadge = byId("mode-badge");
	const helpDialog = byId<HTMLDialogElement>("shortcuts");
	byId("brand").prepend(icon("grid"));
	byId("home-button").append(icon("home"));
	byId("help-button").append(icon("help"));
	modeBadge.textContent = info.writable ? "editing enabled" : "read-only";
	modeBadge.classList.toggle("edit", info.writable);

	const prefs = createPrefsStore(
		browserStorage,
		`mc-asset-studio:${info.pack ? "pack" : "dir"}:${info.name}`,
	);
	const thumbs = createThumbnailLoader(treeEl);

	let files: { path: string; size: number }[] = [];
	let fileSet = new Set<string>();
	let tree: FolderNode = buildAssetTree([]);
	const expanded = new Set(prefs.get().expanded);
	let selected: string | undefined;
	let background: Background = "checker";
	let zoomSetting: number | "fit" = "fit";
	let gridOn = prefs.get().grid;
	let validation: ValidationState = info.pack
		? { state: "loading" }
		: { state: "idle" };
	const memory = new Map<string, unknown>();
	let disposers: (() => void)[] = [];
	/** Extra paths the open view depends on (see `ViewerHost.watch`). */
	let watchers: ((path: string) => boolean)[] = [];
	let renderToken = 0;
	let currentHost: ViewerHost | undefined;
	/** Zoom of the picture on screen (fit resolves to a number here). */
	let shownZoom: number | undefined;
	let zoomBadge: HTMLElement | undefined;
	let gridButton: HTMLButtonElement | undefined;
	const surfaces: (() => void)[] = [];

	const status = (message: string, isError = false): void => {
		statusEl.textContent = message;
		statusEl.classList.toggle("error", isError);
	};

	// ---- Canvas: zoom, grid, pointer read-out -------------------------------

	const zoomFor = (width: number, height: number, reserve = 0): number => {
		if (zoomSetting !== "fit") return zoomSetting;
		return fitZoom(
			width,
			height,
			stage.clientWidth - STAGE_PADDING,
			stage.clientHeight - STAGE_PADDING - reserve,
		);
	};

	const showZoom = (): void => {
		if (zoomBadge === undefined) return;
		const value = shownZoom === undefined ? "—" : zoomLabel(shownZoom);
		zoomBadge.textContent = zoomSetting === "fit" ? `Fit ${value}` : value;
		zoomBadge.title =
			shownZoom === undefined
				? "No picture on the canvas"
				: `Each source pixel is drawn ${zoomLabel(shownZoom)}`;
		gridButton?.toggleAttribute(
			"data-inactive",
			shownZoom === undefined || shownZoom < GRID_MIN_ZOOM,
		);
	};

	const showReadout = (
		point: { x: number; y: number; rgba: Rgba | undefined } | undefined,
	): void => {
		if (point === undefined) {
			readoutEl.replaceChildren();
			return;
		}
		const parts: (Node | string)[] = [
			h("span", { className: "xy" }, [`x ${point.x}  y ${point.y}`]),
		];
		if (point.rgba !== undefined) {
			const [r, g, b, a] = point.rgba;
			const chip = h("span", { className: "chip" });
			chip.style.setProperty("--chip", `rgba(${r},${g},${b},${a / 255})`);
			parts.push(
				chip,
				h("span", { className: "hex" }, [rgbaHex(r, g, b, a)]),
				h("span", { className: "rgba" }, [`rgba ${r} ${g} ${b} ${a}`]),
			);
		}
		readoutEl.replaceChildren(...parts);
	};

	const makeSurface = (
		target: HTMLCanvasElement | HTMLImageElement,
		first: SurfacePicture,
	): Surface => {
		const grid = h("div", { className: "pixel-grid", "aria-hidden": "true" });
		const element = h("div", { className: "surface" }, [target, grid]);
		let picture = first;
		const sampleCanvas =
			target instanceof HTMLCanvasElement
				? (x: number, y: number): Rgba | undefined => {
						const data = target.getContext("2d")?.getImageData(x, y, 1, 1).data;
						return data === undefined
							? undefined
							: [data[0] ?? 0, data[1] ?? 0, data[2] ?? 0, data[3] ?? 0];
					}
				: undefined;
		const apply = (): void => {
			const on = gridOn && picture.zoom >= GRID_MIN_ZOOM;
			grid.hidden = !on;
			grid.style.backgroundSize = `${picture.zoom}px ${picture.zoom}px`;
			shownZoom = picture.zoom;
			showZoom();
		};
		surfaces.push(apply);
		element.addEventListener("pointermove", (event) => {
			const rect = target.getBoundingClientRect();
			const point = pixelAt(
				event.clientX - rect.left,
				event.clientY - rect.top,
				picture.zoom,
				picture.width,
				picture.height,
			);
			if (!point.inside) {
				showReadout(undefined);
				return;
			}
			const sample = picture.sample ?? sampleCanvas;
			showReadout({ x: point.x, y: point.y, rgba: sample?.(point.x, point.y) });
		});
		element.addEventListener("pointerleave", () => showReadout(undefined));
		apply();
		return {
			element,
			update(next) {
				picture = { ...next, sample: next.sample ?? picture.sample };
				apply();
			},
		};
	};

	const setGrid = (on: boolean): void => {
		gridOn = on;
		prefs.update({ grid: on });
		gridButton?.setAttribute("aria-pressed", String(on));
		for (const apply of surfaces) apply();
		if (
			selected !== undefined &&
			shownZoom !== undefined &&
			shownZoom < GRID_MIN_ZOOM
		) {
			status(`Grid ${on ? "on" : "off"}; it shows from ${GRID_MIN_ZOOM}× zoom`);
		}
	};

	/** Change zoom, keeping the stage point under (clientX, clientY) in place. */
	const setZoom = async (
		next: number | "fit",
		anchor?: { clientX: number; clientY: number },
	): Promise<void> => {
		if (next === zoomSetting) return;
		const rect = stage.getBoundingClientRect();
		const ax =
			anchor === undefined ? rect.width / 2 : anchor.clientX - rect.left;
		const ay =
			anchor === undefined ? rect.height / 2 : anchor.clientY - rect.top;
		const rx =
			stage.scrollWidth > 0 ? (stage.scrollLeft + ax) / stage.scrollWidth : 0.5;
		const ry =
			stage.scrollHeight > 0
				? (stage.scrollTop + ay) / stage.scrollHeight
				: 0.5;
		zoomSetting = next;
		await render();
		stage.scrollLeft = rx * stage.scrollWidth - ax;
		stage.scrollTop = ry * stage.scrollHeight - ay;
	};

	const zoomStep = (
		direction: 1 | -1,
		anchor?: { clientX: number; clientY: number },
	): void => {
		const base = zoomSetting === "fit" ? (shownZoom ?? 1) : zoomSetting;
		const next = stepZoom(base, direction);
		if (next === base && zoomSetting !== "fit") return;
		setZoom(next, anchor);
	};

	const toolButton = (
		iconName: Parameters<typeof icon>[0],
		label: string,
		action: string,
		attrs: Record<string, unknown>,
	): HTMLButtonElement =>
		h(
			"button",
			{
				type: "button",
				className: "tool",
				"aria-label": label,
				title: withShortcut(label, action),
				...attrs,
			},
			[icon(iconName)],
		);

	const commonToolbar = (): HTMLElement[] => {
		const bg = (
			value: Background,
			iconName: Parameters<typeof icon>[0],
			label: string,
		) =>
			toolButton(iconName, label, "", {
				"aria-pressed": String(background === value),
				onclick: () => {
					background = value;
					stage.dataset.bg = value;
					for (const button of Array.from(
						toolbar.querySelectorAll<HTMLButtonElement>("[data-bg]"),
					)) {
						button.setAttribute(
							"aria-pressed",
							String(button.dataset.bg === value),
						);
					}
				},
				"data-bg": value,
			});
		zoomBadge = h("span", { className: "badge zoom", "aria-live": "polite" });
		gridButton = toolButton(
			"pixel-grid",
			"Pixel grid",
			"Toggle the pixel grid",
			{
				"aria-pressed": String(gridOn),
				onclick: () => setGrid(!gridOn),
			},
		);
		const groups = [
			h("div", { className: "group", role: "group", "aria-label": "Zoom" }, [
				toolButton("minus", "Zoom out", "Zoom out", {
					onclick: () => zoomStep(-1),
				}),
				zoomBadge,
				toolButton("plus", "Zoom in", "Zoom in", {
					onclick: () => zoomStep(1),
				}),
				toolButton("fit", "Fit to view", "Fit to view", {
					"aria-pressed": String(zoomSetting === "fit"),
					onclick: () => setZoom("fit"),
				}),
			]),
			h("div", { className: "group", role: "group", "aria-label": "Canvas" }, [
				gridButton,
				bg("checker", "checker", "Checker background"),
				bg("dark", "bg-dark", "Dark background"),
				bg("light", "bg-light", "Light background"),
			]),
		];
		showZoom();
		return groups;
	};

	const extras = options.extras?.(info, () => {
		if (currentHost === undefined) throw new Error("no active view");
		return currentHost;
	});

	// ---- Views ----------------------------------------------------------------

	const homeContext = (): HomeContext => {
		const recent = prefs
			.get()
			.recent.filter((path) => fileSet.has(path))
			.map(
				(path) => files.find((file) => file.path === path) ?? { path, size: 0 },
			);
		return {
			name: info.name,
			pack: info.pack,
			writable: info.writable,
			stats: assetStats(files),
			validation,
			recent,
			persistent: prefs.persistent,
			open: (path) => select(path),
			thumbnail: (slot, path, kind, size) =>
				thumbs.observe(slot, path, kind, size),
		};
	};

	async function render(): Promise<void> {
		const token = ++renderToken;
		for (const dispose of disposers) dispose();
		disposers = [];
		watchers = [];
		surfaces.length = 0;
		shownZoom = undefined;
		showReadout(undefined);
		stage.dataset.bg = background;
		stage.classList.toggle("is-home", selected === undefined);
		inspect.replaceChildren();
		for (const item of Array.from(treeEl.children)) {
			const path = (item as HTMLElement).dataset.file;
			if (path !== undefined)
				item.setAttribute("aria-selected", String(path === selected));
		}
		if (selected === undefined) {
			toolbar.replaceChildren(
				h("span", { className: "toolbar-title" }, ["Overview"]),
			);
			stage.replaceChildren(renderHome(homeContext()));
			inspect.append(
				h("section", { className: "card" }, [
					h("h2", {}, ["Inspector"]),
					h("p", { className: "note" }, [
						"Details for the open file show here: size, layers, palette roles, animation timing, and model warnings.",
					]),
				]),
			);
			status(`${files.length} files under ${info.name}`);
			return;
		}
		toolbar.replaceChildren(...commonToolbar());
		const entry = files.find((file) => file.path === selected);
		if (entry === undefined) {
			stage.replaceChildren(
				h("p", { className: "empty" }, [`${selected} was removed.`]),
			);
			return;
		}
		let path = selected;
		let kind = viewerKind(path);
		if (kind === "mcmeta") {
			const png = path.slice(0, -".mcmeta".length);
			if (fileSet.has(png)) {
				path = png;
				kind = "png";
			} else {
				kind = "text";
			}
		}
		const host: ViewerHost = {
			path,
			pack: info.pack,
			writable: info.writable,
			files: fileSet,
			toolbar,
			stage,
			inspect,
			zoomFor,
			surface: makeSurface,
			status,
			memory,
			rerender: () => {
				render();
			},
			onDispose: (callback) => {
				disposers.push(callback);
			},
			watch: (match) => {
				watchers.push(match);
			},
			rasterExtras: extras,
		};
		currentHost = host;
		status(`${path}`);
		try {
			if (kind === "raster") await viewRasterSource(host);
			else if (kind === "png") await viewPng(host);
			else if (kind === "model") await viewModel(host);
			else if (kind === "markdown") await viewMarkdown(host, entry.size);
			else if (kind === "text") await viewText(host, entry.size);
			else viewUnsupported(host);
		} catch (error) {
			if (token !== renderToken) return;
			stage.replaceChildren(h("pre", {}, [errorMessage(error)]));
			status(`${path}: ${errorMessage(error)}`, true);
		}
	}

	// ---- Tree -------------------------------------------------------------------

	const persistExpanded = (): void => {
		prefs.update({ expanded });
	};

	const reveal = (path: string): boolean => {
		let changed = false;
		for (const folder of ancestorFolders(path)) {
			if (!expanded.has(folder)) {
				expanded.add(folder);
				changed = true;
			}
		}
		if (changed) persistExpanded();
		return changed;
	};

	const focusRow = (path: string | undefined): void => {
		if (path === undefined) return;
		const row = treeEl.querySelector<HTMLElement>(
			`li[data-path="${CSS.escape(path)}"]`,
		);
		row?.focus();
	};

	const toggleFolder = (path: string, open?: boolean): void => {
		const next = open ?? !expanded.has(path);
		if (next === expanded.has(path)) return;
		if (next) expanded.add(path);
		else expanded.delete(path);
		persistExpanded();
		renderTree();
		focusRow(path);
	};

	const rowKeydown = (event: KeyboardEvent): void => {
		const item = event.currentTarget as HTMLElement;
		const path = item.dataset.path ?? "";
		const isFolder = item.dataset.folder !== undefined;
		const move = (to: Element | null): void => {
			event.preventDefault();
			(to as HTMLElement | null)?.focus();
		};
		switch (event.key) {
			case "ArrowDown":
				move(item.nextElementSibling);
				break;
			case "ArrowUp":
				move(item.previousElementSibling);
				break;
			case "Home":
				move(treeEl.firstElementChild);
				break;
			case "End":
				move(treeEl.lastElementChild);
				break;
			case "ArrowRight":
				event.preventDefault();
				if (isFolder && !expanded.has(path)) toggleFolder(path, true);
				else if (isFolder) move(item.nextElementSibling);
				break;
			case "ArrowLeft": {
				event.preventDefault();
				if (isFolder && expanded.has(path) && filterEl.value.trim() === "") {
					toggleFolder(path, false);
					break;
				}
				const slash = path.lastIndexOf("/");
				if (slash > 0) focusRow(path.slice(0, slash));
				break;
			}
			case "Enter":
				event.preventDefault();
				if (isFolder) {
					if (filterEl.value.trim() === "") toggleFolder(path);
				} else select(path);
				break;
		}
	};

	function renderTree(): void {
		// Rows are rebuilt, so keyboard focus inside the tree is carried over.
		const active = document.activeElement as HTMLElement | null;
		const focusedPath =
			active !== null && treeEl.contains(active)
				? active.dataset.path
				: undefined;
		const query = filterEl.value;
		const result = visibleRows(tree, expanded, query, TREE_RENDER_LIMIT);
		const filtering = query.trim() !== "";
		const rows = result.rows.map((row) => {
			const indent = `${row.depth * 14 + 8}px`;
			if (row.type === "folder") {
				const li = h(
					"li",
					{
						role: "treeitem",
						tabindex: "-1",
						className: "folder",
						"data-path": row.path,
						"data-folder": "",
						"aria-level": String(row.depth + 1),
						"aria-expanded": String(row.expanded),
						title: row.path,
						onclick: () => {
							if (!filtering) toggleFolder(row.path);
						},
						onkeydown: rowKeydown,
					},
					[
						h("span", { className: "twisty" }, [icon("chevron")]),
						h("span", { className: "glyph folder-glyph" }, [
							icon(row.expanded ? "folder-open" : "folder"),
						]),
						h("span", { className: "name" }, [row.name]),
						h("span", { className: "count" }, [String(row.count)]),
					],
				);
				li.style.paddingLeft = indent;
				return li;
			}
			const glyph = h("span", { className: `glyph kind-${row.kind}` }, [
				icon(kindIcon(row.kind)),
			]);
			if (hasThumbnail(row.kind))
				thumbs.observe(glyph, row.path, row.kind, row.size);
			const li = h(
				"li",
				{
					role: "treeitem",
					tabindex: "-1",
					className: "file",
					"data-path": row.path,
					"data-file": row.path,
					"aria-level": String(row.depth + 1),
					"aria-selected": String(row.path === selected),
					title: row.path,
					onclick: () => select(row.path),
					onkeydown: rowKeydown,
				},
				[
					h("span", { className: "twisty" }),
					glyph,
					h("span", { className: "name" }, [row.name]),
				],
			);
			li.style.paddingLeft = indent;
			return li;
		});
		treeEl.replaceChildren(...rows);
		thumbs.prune();
		focusRow(focusedPath);
		// One row is in the tab order: the open file, else the first row.
		const current =
			(selected === undefined
				? undefined
				: treeEl.querySelector<HTMLElement>(
						`li[data-file="${CSS.escape(selected)}"]`,
					)) ?? (treeEl.firstElementChild as HTMLElement | null);
		current?.setAttribute("tabindex", "0");
		treeNote.textContent = result.truncated
			? `Showing ${TREE_RENDER_LIMIT} rows; refine the filter to see the rest.`
			: filtering
				? result.matches === 0
					? "No file matches this filter."
					: `${result.matches} matching file${result.matches === 1 ? "" : "s"}`
				: "";
	}

	const select = (path: string | undefined): void => {
		selected = path;
		const url = new URL(location.href);
		url.hash = path === undefined ? "" : encodeURIComponent(path);
		history.replaceState(null, "", url);
		if (path !== undefined) {
			const current = prefs.get();
			prefs.update({
				recent: pushRecent(current.recent, path),
				lastOpened: path,
			});
			reveal(path);
		}
		renderTree();
		if (path !== undefined) {
			treeEl
				.querySelector<HTMLElement>(`li[data-file="${CSS.escape(path)}"]`)
				?.scrollIntoView({ block: "nearest" });
		}
		render();
	};

	const loadTree = async (): Promise<void> => {
		const response = await getJson<TreeResponse>("/api/tree");
		files = [...response.files];
		fileSet = new Set(files.map((file) => file.path));
		tree = buildAssetTree(files);
		renderTree();
		if (response.truncated)
			status("Asset list truncated; narrow the studio root.", true);
	};

	// ---- Pack diagnostics -----------------------------------------------------------

	const diagnostics = byId("diagnostics");
	const verdict = byId("verdict");
	const findings = byId<HTMLUListElement>("findings");
	const loadValidation = async (): Promise<void> => {
		if (!info.pack) return;
		diagnostics.hidden = false;
		let result: ValidateResponse;
		try {
			result = await getJson<ValidateResponse>("/api/validate");
		} catch (error) {
			validation = { state: "failed", message: errorMessage(error) };
			if (selected === undefined) render();
			throw error;
		}
		validation = { state: "done", result };
		if (selected === undefined) render();
		if (result.error !== undefined) {
			verdict.textContent = `error: ${result.error}`;
			verdict.className = "verdict fail";
			findings.replaceChildren();
			return;
		}
		const report = result.report;
		if (report === undefined) return;
		const errors = report.findings.filter(
			(finding) => finding.level === "error",
		).length;
		verdict.className = `verdict ${report.verdict}`;
		verdict.textContent = `${report.verdict === "pass" ? "Passes" : "Fails"}: ${errors} error(s), ${report.findings.length - errors} warning(s)`;
		findings.replaceChildren(
			...report.findings.map((finding) => {
				const target = finding.path;
				const clickable = target !== undefined && fileSet.has(target);
				return h(
					"li",
					{
						className: `${finding.level}${clickable ? " clickable" : ""}`,
						tabindex: clickable ? "0" : undefined,
						role: clickable ? "button" : undefined,
						onclick: clickable ? () => select(target) : undefined,
						onkeydown: clickable
							? (event: KeyboardEvent) => {
									if (event.key === "Enter") select(target);
								}
							: undefined,
					},
					[
						h("div", { className: "code" }, [
							`${finding.level} ${finding.code}`,
						]),
						target === undefined
							? ""
							: h("div", { className: "code path" }, [target]),
						h("div", { className: "msg" }, [finding.message]),
					],
				);
			}),
		);
	};

	// ---- Live reload ------------------------------------------------------------------

	filterEl.addEventListener("input", renderTree);
	filterEl.addEventListener("keydown", (event) => {
		if (event.key === "ArrowDown") {
			event.preventDefault();
			(treeEl.firstElementChild as HTMLElement | null)?.focus();
		}
		if (event.key === "Escape" && filterEl.value !== "") {
			filterEl.value = "";
			renderTree();
		}
	});

	let refreshTimer: ReturnType<typeof setTimeout> | undefined;
	const pendingPaths = new Set<string>();
	let refreshAll = false;
	const onChange = (paths: readonly string[]): void => {
		if (paths.length === 0) refreshAll = true;
		for (const path of paths) pendingPaths.add(path);
		if (refreshTimer !== undefined) return;
		refreshTimer = setTimeout(async () => {
			refreshTimer = undefined;
			const changed = [...pendingPaths];
			const all = refreshAll;
			pendingPaths.clear();
			refreshAll = false;
			thumbs.invalidate(all ? [] : changed);
			try {
				await loadTree();
				loadValidation().catch((error) => status(errorMessage(error), true));
				const current = selected;
				const relevant =
					current !== undefined &&
					(all ||
						changed.some(
							(path) =>
								path === current ||
								path === `${current}.mcmeta` ||
								`${path}.mcmeta` === current ||
								watchers.some((match) => match(path)),
						));
				if (relevant) {
					await render();
					status(`${current} reloaded ${new Date().toLocaleTimeString()}`);
				} else if (current === undefined) {
					await render();
				}
			} catch (error) {
				status(errorMessage(error), true);
			}
		}, 120);
	};

	const connect = (): void => {
		const events = new EventSource("/api/events");
		events.addEventListener("hello", () => {
			liveBadge.textContent = "live";
			liveBadge.className = "badge live";
			liveBadge.title = "File changes under the root re-render the view";
		});
		events.addEventListener("change", (event) => {
			try {
				const data = JSON.parse((event as MessageEvent<string>).data) as {
					paths?: string[];
				};
				onChange(data.paths ?? []);
			} catch {
				onChange([]);
			}
		});
		events.onerror = () => {
			liveBadge.textContent = "reconnecting";
			liveBadge.className = "badge off";
		};
	};

	// ---- Shortcuts, wheel zoom, space panning ---------------------------------------

	helpDialog.replaceChildren(
		h("div", { className: "dialog-head" }, [
			h("h2", { id: "shortcuts-title" }, ["Keyboard shortcuts"]),
			h(
				"button",
				{
					type: "button",
					className: "tool",
					"aria-label": "Close",
					title: "Close (Esc)",
					onclick: () => helpDialog.close(),
				},
				["×"],
			),
		]),
		shortcutTable(info.writable),
	);
	helpDialog.addEventListener("click", (event) => {
		// A click on the backdrop lands on the dialog element itself.
		if (event.target === helpDialog) helpDialog.close();
	});
	const openHelp = (): void => {
		if (!helpDialog.open) helpDialog.showModal();
	};
	byId("help-button").addEventListener("click", openHelp);
	// A mouse click must not leave focus on a toolbar button, or Space (pan)
	// would press it again; keyboard activation (detail 0) keeps focus.
	toolbar.addEventListener("click", (event) => {
		if (event.detail > 0)
			(event.target as HTMLElement | null)?.closest("button")?.blur();
	});
	byId("home-button").addEventListener("click", () => select(undefined));

	let spaceDown = false;
	let panning: { x: number; y: number; left: number; top: number } | undefined;
	const setPanMode = (on: boolean): void => {
		spaceDown = on;
		stage.classList.toggle("pan-ready", on);
		if (!on) stage.classList.remove("panning");
	};

	document.addEventListener("keydown", (event) => {
		if (helpDialog.open || isTypingTarget(event.target)) return;
		const mod = event.metaKey || event.ctrlKey || event.altKey;
		if (event.key === " " && !mod && selected !== undefined) {
			if ((event.target as HTMLElement | null)?.tagName === "BUTTON") return;
			event.preventDefault();
			if (!spaceDown) setPanMode(true);
			return;
		}
		if (mod) return;
		switch (event.key) {
			case "?":
				event.preventDefault();
				openHelp();
				break;
			case "/":
				event.preventDefault();
				filterEl.focus();
				filterEl.select();
				break;
			case "h":
			case "H":
				if (selected !== undefined) select(undefined);
				break;
			case "+":
			case "=":
				if (selected !== undefined) zoomStep(1);
				break;
			case "-":
			case "_":
				if (selected !== undefined) zoomStep(-1);
				break;
			case "0":
				if (selected !== undefined) setZoom("fit");
				break;
			case "g":
			case "G":
				if (selected !== undefined) setGrid(!gridOn);
				break;
		}
	});
	document.addEventListener("keyup", (event) => {
		if (event.key === " ") setPanMode(false);
	});
	window.addEventListener("blur", () => setPanMode(false));

	// Capture phase: while Space is held the drag pans, so editor tools on the
	// canvas never see the pointer.
	stage.addEventListener(
		"pointerdown",
		(event) => {
			if (!spaceDown && event.button !== 1) return;
			event.preventDefault();
			event.stopPropagation();
			panning = {
				x: event.clientX,
				y: event.clientY,
				left: stage.scrollLeft,
				top: stage.scrollTop,
			};
			stage.classList.add("panning");
			try {
				stage.setPointerCapture(event.pointerId);
			} catch {
				// synthetic pointers cannot be captured
			}
		},
		{ capture: true },
	);
	stage.addEventListener("pointermove", (event) => {
		if (panning === undefined) return;
		stage.scrollLeft = panning.left - (event.clientX - panning.x);
		stage.scrollTop = panning.top - (event.clientY - panning.y);
	});
	const endPan = (): void => {
		panning = undefined;
		stage.classList.remove("panning");
	};
	stage.addEventListener("pointerup", endPan);
	stage.addEventListener("pointercancel", endPan);

	let lastWheel = 0;
	stage.addEventListener(
		"wheel",
		(event) => {
			if (!(event.ctrlKey || event.metaKey) || selected === undefined) return;
			event.preventDefault();
			if (event.timeStamp - lastWheel < WHEEL_STEP_MS || event.deltaY === 0)
				return;
			lastWheel = event.timeStamp;
			const base = zoomSetting === "fit" ? (shownZoom ?? 1) : zoomSetting;
			const direction = event.deltaY < 0 ? 1 : -1;
			if (
				(direction > 0 && base >= MAX_ZOOM) ||
				(direction < 0 && base <= MIN_ZOOM)
			)
				return;
			zoomStep(direction, { clientX: event.clientX, clientY: event.clientY });
		},
		{ passive: false },
	);

	// A hand-typed hash with a stray `%` must not abort the page.
	const hashPath = (): string => {
		try {
			return decodeURIComponent(location.hash.slice(1));
		} catch {
			return "";
		}
	};

	window.addEventListener("hashchange", () => {
		const target = hashPath();
		if (target !== selected && fileSet.has(target)) select(target);
	});

	let resizeTimer: ReturnType<typeof setTimeout> | undefined;
	window.addEventListener("resize", () => {
		if (zoomSetting !== "fit" || selected === undefined) return;
		if (resizeTimer !== undefined) clearTimeout(resizeTimer);
		resizeTimer = setTimeout(() => {
			resizeTimer = undefined;
			render();
		}, 80);
	});

	await loadTree();
	const fromHash = hashPath();
	const initial =
		fromHash !== "" && fileSet.has(fromHash)
			? fromHash
			: info.focus !== null && fileSet.has(info.focus)
				? info.focus
				: undefined;
	if (initial !== undefined) {
		select(initial);
	} else {
		// No file requested: show the overview, with the last file revealed.
		const last = prefs.get().lastOpened;
		if (last !== undefined && fileSet.has(last) && reveal(last)) renderTree();
		await render();
	}
	connect();
	loadValidation().catch((error) => status(errorMessage(error), true));
}
