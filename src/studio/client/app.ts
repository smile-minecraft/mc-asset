/// <reference lib="dom" />
import { byId, errorMessage, getJson, h } from "./dom.ts";
import {
	type RasterExtras,
	type ViewerHost,
	viewerKind,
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

interface Finding {
	readonly code: string;
	readonly level: "error" | "warning";
	readonly message: string;
	readonly path?: string;
}

interface ValidateResponse {
	readonly available: boolean;
	readonly error?: string;
	readonly report?: {
		readonly verdict: "pass" | "fail";
		readonly target: string;
		readonly findings: readonly Finding[];
	};
}

type Background = "checker" | "dark" | "light";

/** Tree rows rendered at once; the filter narrows larger packs. */
const TREE_RENDER_LIMIT = 3000;
const ZOOM_STEPS = [1, 2, 3, 4, 6, 8, 12, 16, 24, 32] as const;

export interface StudioAppOptions {
	/** Build raster extras once the server info is known (editor mode). */
	readonly extras?:
		| ((info: StudioInfo, host: () => ViewerHost) => RasterExtras | undefined)
		| undefined;
}

export async function startStudioApp(
	options: StudioAppOptions = {},
): Promise<void> {
	const info = await getJson<StudioInfo>("/api/info");
	const treeEl = byId<HTMLUListElement>("tree");
	const filterEl = byId<HTMLInputElement>("filter");
	const toolbar = byId("toolbar");
	const stage = byId("stage");
	const inspect = byId("inspect");
	const statusEl = byId("status");
	const liveBadge = byId("live-badge");
	const modeBadge = byId("mode-badge");
	modeBadge.textContent = info.writable ? "editing enabled" : "read-only";

	let files: { path: string; size: number }[] = [];
	let fileSet = new Set<string>();
	let selected: string | undefined;
	let background: Background = "checker";
	let zoomIndex: number | "fit" = "fit";
	const memory = new Map<string, unknown>();
	let disposers: (() => void)[] = [];
	let renderToken = 0;
	let currentHost: ViewerHost | undefined;

	const status = (message: string, isError = false): void => {
		statusEl.textContent = message;
		statusEl.classList.toggle("error", isError);
	};

	const zoomFor = (width: number, height: number): number => {
		if (zoomIndex !== "fit") return ZOOM_STEPS[zoomIndex] ?? 1;
		const room = Math.max(
			64,
			Math.min(stage.clientWidth, stage.clientHeight) - 48,
		);
		const largest = Math.max(width, height, 1);
		return Math.max(1, Math.min(32, Math.floor(room / largest)));
	};

	const extras = options.extras?.(info, () => {
		if (currentHost === undefined) throw new Error("no active view");
		return currentHost;
	});

	const commonToolbar = (): HTMLElement[] => {
		const bg = (value: Background, label: string) =>
			h(
				"button",
				{
					type: "button",
					"aria-pressed": String(background === value),
					onclick: () => {
						background = value;
						render();
					},
				},
				[label],
			);
		const zoomLabel =
			zoomIndex === "fit" ? "fit" : `${ZOOM_STEPS[zoomIndex] ?? 1}×`;
		const setZoom = (next: number | "fit") => () => {
			zoomIndex = next;
			render();
		};
		const current = zoomIndex === "fit" ? 3 : zoomIndex;
		return [
			h(
				"div",
				{ className: "group", role: "group", "aria-label": "Background" },
				[bg("checker", "Checker"), bg("dark", "Dark"), bg("light", "Light")],
			),
			h("div", { className: "group", role: "group", "aria-label": "Zoom" }, [
				h(
					"button",
					{
						type: "button",
						"aria-label": "Zoom out",
						onclick: setZoom(Math.max(0, current - 1)),
					},
					["−"],
				),
				h("span", { className: "badge" }, [zoomLabel]),
				h(
					"button",
					{
						type: "button",
						"aria-label": "Zoom in",
						onclick: setZoom(Math.min(ZOOM_STEPS.length - 1, current + 1)),
					},
					["+"],
				),
				h(
					"button",
					{
						type: "button",
						"aria-pressed": String(zoomIndex === "fit"),
						onclick: setZoom("fit"),
					},
					["Fit"],
				),
			]),
		];
	};

	async function render(): Promise<void> {
		const token = ++renderToken;
		for (const dispose of disposers) dispose();
		disposers = [];
		stage.className = `bg-${background}`;
		toolbar.replaceChildren(...commonToolbar());
		inspect.replaceChildren();
		for (const item of Array.from(treeEl.children)) {
			const path = (item as HTMLElement).dataset.path;
			item.setAttribute("aria-selected", String(path === selected));
		}
		if (selected === undefined) {
			stage.replaceChildren(
				h("p", { className: "empty" }, ["Pick an asset on the left."]),
			);
			return;
		}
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
			status,
			memory,
			rerender: () => {
				render();
			},
			onDispose: (callback) => {
				disposers.push(callback);
			},
			rasterExtras: extras,
		};
		currentHost = host;
		status(`${path}`);
		try {
			if (kind === "raster") await viewRasterSource(host);
			else if (kind === "png") await viewPng(host);
			else if (kind === "model") await viewModel(host);
			else if (kind === "text") await viewText(host, entry.size);
			else viewUnsupported(host);
		} catch (error) {
			if (token !== renderToken) return;
			stage.replaceChildren(h("pre", {}, [errorMessage(error)]));
			status(`${path}: ${errorMessage(error)}`, true);
		}
	}

	const select = (path: string): void => {
		selected = path;
		const url = new URL(location.href);
		url.hash = encodeURIComponent(path);
		history.replaceState(null, "", url);
		render();
	};

	const renderTree = (): void => {
		const query = filterEl.value.trim().toLowerCase();
		const matches = files.filter(
			(file) => query === "" || file.path.toLowerCase().includes(query),
		);
		const rows = matches.slice(0, TREE_RENDER_LIMIT).map((file) => {
			const slash = file.path.lastIndexOf("/");
			return h(
				"li",
				{
					role: "option",
					tabindex: "0",
					"data-path": file.path,
					"aria-selected": String(file.path === selected),
					title: file.path,
					onclick: () => select(file.path),
					onkeydown: (event: KeyboardEvent) => {
						const item = event.currentTarget as HTMLElement;
						if (event.key === "Enter") select(file.path);
						if (event.key === "ArrowDown") {
							event.preventDefault();
							(item.nextElementSibling as HTMLElement | null)?.focus();
						}
						if (event.key === "ArrowUp") {
							event.preventDefault();
							(item.previousElementSibling as HTMLElement | null)?.focus();
						}
					},
				},
				[
					slash < 0
						? ""
						: h("span", { className: "dir" }, [file.path.slice(0, slash + 1)]),
					file.path.slice(slash + 1),
				],
			);
		});
		if (matches.length > TREE_RENDER_LIMIT) {
			rows.push(
				h("li", { className: "note" }, [
					`${matches.length - TREE_RENDER_LIMIT} more — refine the filter`,
				]),
			);
		}
		treeEl.replaceChildren(...rows);
	};

	const loadTree = async (): Promise<void> => {
		const tree = await getJson<TreeResponse>("/api/tree");
		files = [...tree.files];
		fileSet = new Set(files.map((file) => file.path));
		renderTree();
		if (tree.truncated)
			status("Asset list truncated; narrow the studio root.", true);
	};

	const diagnostics = byId("diagnostics");
	const verdict = byId("verdict");
	const findings = byId<HTMLUListElement>("findings");
	const loadValidation = async (): Promise<void> => {
		if (!info.pack) return;
		diagnostics.hidden = false;
		const result = await getJson<ValidateResponse>("/api/validate");
		if (result.error !== undefined) {
			verdict.textContent = `error: ${result.error}`;
			findings.replaceChildren();
			return;
		}
		const report = result.report;
		if (report === undefined) return;
		const errors = report.findings.filter(
			(finding) => finding.level === "error",
		).length;
		verdict.textContent = `${report.verdict} · ${errors} error(s) · ${report.findings.length - errors} warning(s)`;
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
							: h("div", { className: "code" }, [target]),
						h("div", { className: "msg" }, [finding.message]),
					],
				);
			}),
		);
	};

	filterEl.addEventListener("input", renderTree);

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
								(viewerKind(current) === "model" && /\.(json|png)$/.test(path)),
						));
				if (relevant) {
					await render();
					status(`${current} reloaded ${new Date().toLocaleTimeString()}`);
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
		if (target !== selected && fileSet.has(target)) {
			selected = target;
			render();
		}
	});

	window.addEventListener("resize", () => {
		if (zoomIndex === "fit") render();
	});

	await loadTree();
	const fromHash = hashPath();
	if (fromHash !== "" && fileSet.has(fromHash)) selected = fromHash;
	else if (info.focus !== null && fileSet.has(info.focus))
		selected = info.focus;
	renderTree();
	await render();
	connect();
	loadValidation().catch((error) => status(errorMessage(error), true));
}
