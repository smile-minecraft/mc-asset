/// <reference lib="dom" />
import {
	decodePng,
	deriveAnimationGeometry,
	extractAnimationSection,
	flattenCanvas,
	ISOMETRIC_DIRECTIONS,
	type McmetaAnimationFrame,
	type ModelPreviewReport,
	type PixelCanvas,
	PREVIEW_DISPLAY_SLOTS,
	parseGridFile,
	parseMcpx,
	renderTile,
	scaleGuiSprite,
} from "../../sdk/browser.ts";
import { hasNineBorderChanged } from "../steps.ts";
import { isModelDocument } from "./assets.ts";
import {
	compareAssets,
	compareCandidates,
	comparePartner,
	compareRows,
} from "./compare-view.ts";
import {
	errorMessage,
	getBytes,
	getJson,
	getText,
	getTextWithHash,
	h,
	hexColor,
	pixelCanvas,
	postJson,
} from "./dom.ts";
import { type IconName, icon } from "./icons.ts";
import {
	type MarkdownDocument,
	parseMarkdown,
	renderMarkdown,
} from "./markdown.ts";
import {
	DEFAULT_SEQUENCE_FPS,
	type FrameSequence,
	frameIntervalMs,
	frameSequence,
	onionComposite,
	padFrame,
	SEQUENCE_SPEEDS,
	stepFrame,
} from "./sequence.ts";

/** Everything a viewer may touch; owned by the app shell. */
export interface ViewerHost {
	readonly path: string;
	readonly pack: boolean;
	readonly files: ReadonlySet<string>;
	readonly toolbar: HTMLElement;
	readonly stage: HTMLElement;
	readonly inspect: HTMLElement;
	/**
	 * Zoom for a picture of the given size (honours fit/explicit zoom). In fit
	 * mode `reserveHeight` CSS pixels of the stage stay free for other content.
	 */
	zoomFor(width: number, height: number, reserveHeight?: number): number;
	/**
	 * Register the main picture of the view: adds the pixel grid overlay,
	 * the pointer read-out (pixel and RGBA), and the toolbar zoom label.
	 */
	surface(
		target: HTMLCanvasElement | HTMLImageElement,
		picture: SurfacePicture,
	): Surface;
	status(message: string, isError?: boolean): void;
	/** Per-file view options that survive live reloads. */
	memory: Map<string, unknown>;
	/** Re-run the current viewer (after an option changed). */
	rerender(): void;
	/** Register a cleanup run before the next render (timers). */
	onDispose(callback: () => void): void;
	/**
	 * Also re-render when a changed path matches (frames of a sequence, the
	 * second asset of a comparison, textures a model reads).
	 */
	watch(match: (path: string) => boolean): void;
	/** True when the server accepts writes (`--allow-write`). */
	readonly writable: boolean;
	/** Extension hook: editors may add tools to raster sources. */
	readonly rasterExtras?: RasterExtras | undefined;
}

export type Rgba = readonly [number, number, number, number];

export interface SurfacePicture {
	readonly width: number;
	readonly height: number;
	readonly zoom: number;
	/** Pixel colour at (x, y); a canvas target reads its own pixels by default. */
	readonly sample?: ((x: number, y: number) => Rgba | undefined) | undefined;
}

export interface Surface {
	/** The wrapper to place on the stage (holds the target and the grid). */
	readonly element: HTMLElement;
	/** The picture changed size or zoom without a re-render. */
	update(picture: SurfacePicture): void;
}

/** Lazy RGBA sampler over PNG bytes the engine produced. */
export function pngSampler(
	png: Uint8Array,
): (x: number, y: number) => Rgba | undefined {
	let decoded: { width: number; height: number; rgba: Uint8Array } | undefined;
	return (x, y) => {
		if (decoded === undefined) {
			const canvas = decodePng(png).canvas;
			decoded = {
				width: canvas.width,
				height: canvas.height,
				rgba: flattenCanvas(canvas),
			};
		}
		if (x < 0 || y < 0 || x >= decoded.width || y >= decoded.height)
			return undefined;
		const offset = (y * decoded.width + x) * 4;
		const rgba = decoded.rgba;
		return [
			rgba[offset] ?? 0,
			rgba[offset + 1] ?? 0,
			rgba[offset + 2] ?? 0,
			rgba[offset + 3] ?? 0,
		];
	};
}

export interface RasterExtras {
	/** Staged edits on top of the file canvas (returns the canvas to show). */
	prepare(host: ViewerHost, canvas: PixelCanvas, hash: string): PixelCanvas;
	/** Called after a raster source is painted; may wire pointer tools. */
	attach(context: RasterContext): void;
	/**
	 * Optional palette click handler: picks the entry as the brush colour.
	 * When present, highlighting moves to a per-entry toggle and Alt+click.
	 */
	paletteSelect?(host: ViewerHost, entry: PaletteEntryView): void;
	/** Optional: true marks the entry whose colour is the brush colour. */
	paletteCurrent?(entry: PaletteEntryView): boolean;
	/** Optional per-entry control in the palette list (recolor). */
	paletteControl?(
		host: ViewerHost,
		entry: {
			id: string;
			color: { r: number; g: number; b: number; a: number };
		},
	): HTMLElement | undefined;
}

export interface PaletteEntryView {
	readonly id: string;
	readonly color: { r: number; g: number; b: number; a: number };
}

export interface RasterContext {
	readonly host: ViewerHost;
	readonly canvas: PixelCanvas;
	readonly text: string;
	readonly element: HTMLCanvasElement;
	readonly zoom: number;
}

function remember<T>(host: ViewerHost, key: string, fallback: T): T {
	const stored = host.memory.get(`${host.path}::${key}`);
	return stored === undefined ? fallback : (stored as T);
}

function store(host: ViewerHost, key: string, value: unknown): void {
	host.memory.set(`${host.path}::${key}`, value);
}

interface SegmentOption<T extends string> {
	readonly value: T;
	readonly label: string;
	readonly icon?: IconName;
	readonly hint?: string;
}

function segmented<T extends string>(
	label: string,
	options: readonly SegmentOption<T>[],
	current: T,
	onPick: (value: T) => void,
): HTMLElement {
	return h(
		"div",
		{ className: "group segmented", role: "group", "aria-label": label },
		[
			...options.map((option) =>
				h(
					"button",
					{
						type: "button",
						className: "tool labelled",
						title: option.hint ?? option.label,
						"aria-pressed": String(option.value === current),
						onclick: () => onPick(option.value),
					},
					[option.icon === undefined ? "" : icon(option.icon), option.label],
				),
			),
		],
	);
}

const IMAGE_OPTION = {
	value: "image",
	label: "Image",
	icon: "png",
	hint: "Show the picture",
} as const;
const TILE_OPTION = {
	value: "tile",
	label: "Tile 4×4",
	icon: "tile",
	hint: "Repeat 4×4 with seam scores",
} as const;
const COMPARE_OPTION = {
	value: "compare",
	label: "Compare",
	icon: "compare",
	hint: "Compare with a second asset: side by side or a diff overlay",
} as const;

/** Sequence (when numbered siblings exist) and Compare view options. */
function pictureModes(
	sequence: FrameSequence | undefined,
): SegmentOption<"sequence" | "compare">[] {
	const out: SegmentOption<"sequence" | "compare">[] = [];
	if (sequence !== undefined)
		out.push({
			value: "sequence",
			label: `Sequence ${sequence.frames.length}`,
			icon: "play",
			hint: `Play the ${sequence.frames.length} numbered frames in this folder`,
		});
	out.push(COMPARE_OPTION);
	return out;
}

function kv(rows: readonly [string, string][]): HTMLElement {
	return h(
		"dl",
		{ className: "kv" },
		rows.flatMap(([key, value]) => [h("dt", {}, [key]), h("dd", {}, [value])]),
	);
}

function section(title: string, children: (Node | string)[]): HTMLElement {
	return h("section", {}, [h("h2", {}, [title]), ...children]);
}

function swatch(color: { r: number; g: number; b: number; a: number }) {
	const inner = h("i");
	inner.style.background = `rgba(${color.r},${color.g},${color.b},${color.a / 255})`;
	return h("span", { className: "swatch", title: hexColor(color) }, [inner]);
}

/** Flatten a canvas with per-layer visibility overrides (the source is untouched). */
function flattenVisible(
	canvas: PixelCanvas,
	hidden: ReadonlySet<string>,
): Uint8Array {
	const view: PixelCanvas = {
		...canvas,
		layers: canvas.layers.map((layer) => ({
			...layer,
			visible: layer.visible && !hidden.has(layer.id),
		})),
	};
	return flattenCanvas(view);
}

/** Dim every pixel whose colour is not in `keep` (integer-only alpha quarter). */
function dimExcept(rgba: Uint8Array, keep: readonly number[]): Uint8Array {
	const out = new Uint8Array(rgba);
	for (let index = 0; index < out.length; index += 4) {
		const key =
			(((out[index] ?? 0) << 24) |
				((out[index + 1] ?? 0) << 16) |
				((out[index + 2] ?? 0) << 8) |
				(out[index + 3] ?? 0)) >>>
			0;
		if (!keep.includes(key)) {
			out[index + 3] = (out[index + 3] ?? 0) >> 2;
		}
	}
	return out;
}

function colorKey(color: { r: number; g: number; b: number; a: number }) {
	return ((color.r << 24) | (color.g << 16) | (color.b << 8) | color.a) >>> 0;
}

/**
 * Show engine-produced PNG bytes as-is. The browser decodes them for display
 * only; pixel data the client computes with comes from `decodePng` over `/api/file`.
 */
function showPng(
	host: ViewerHost,
	png: Uint8Array,
	width: number,
	height: number,
): HTMLImageElement {
	const url = URL.createObjectURL(
		new Blob([png as Uint8Array<ArrayBuffer>], { type: "image/png" }),
	);
	host.onDispose(() => URL.revokeObjectURL(url));
	const zoom = host.zoomFor(width, height);
	const img = h("img", { src: url, alt: host.path, width, height });
	img.style.width = `${width * zoom}px`;
	img.style.height = `${height * zoom}px`;
	img.style.imageRendering = "pixelated";
	const surface = host.surface(img, {
		width,
		height,
		zoom,
		sample: pngSampler(png),
	});
	host.stage.replaceChildren(surface.element);
	return img;
}

/** Decoded texture pixels (decoded client-side by the browser-safe PNG codec). */
async function loadTexture(path: string): Promise<PixelCanvas> {
	return decodePng(await getBytes(path)).canvas;
}

function tileReport(
	host: ViewerHost,
	canvas: PixelCanvas,
	hidden: ReadonlySet<string>,
): void {
	const view: PixelCanvas = {
		...canvas,
		layers: canvas.layers.map((layer) => ({
			...layer,
			visible: layer.visible && !hidden.has(layer.id),
		})),
	};
	const result = renderTile(view, { preview: "4x4" });
	showPng(host, result.png, canvas.width * 4, canvas.height * 4);
	host.inspect.append(
		section("Tile seams", [
			kv([
				["horizontal", result.seam.horizontal.score],
				["vertical", result.seam.vertical.score],
				["corner", result.seam.corner.score],
				["repetition", result.repeat.score],
			]),
		]),
	);
}

function parseSource(path: string, text: string): PixelCanvas {
	return path.toLowerCase().endsWith(".grid")
		? parseGridFile(text)
		: parseMcpx(text);
}

/** Pixels of a PNG, `.grid`, or `.mcpx` file, decoded in the browser. */
async function loadCanvas(path: string): Promise<PixelCanvas> {
	return path.toLowerCase().endsWith(".png")
		? await loadTexture(path)
		: parseSource(path, await getText(path));
}

type RasterMode = "image" | "tile" | "sequence" | "compare";

/** `.mcpx` / `.grid`: layers, palette roles, image or 4x4 tile. */
export async function viewRasterSource(host: ViewerHost): Promise<void> {
	const { text, hash } = await getTextWithHash(host.path);
	const parsed = parseSource(host.path, text);
	const canvas = host.rasterExtras?.prepare(host, parsed, hash) ?? parsed;
	const hidden = new Set(remember<string[]>(host, "hidden", []));
	const highlight = remember<string | null>(host, "highlight", null);
	const sequence = frameSequence(host.path, host.files);
	const options: SegmentOption<RasterMode>[] = [
		IMAGE_OPTION,
		TILE_OPTION,
		...pictureModes(sequence),
	];
	let mode = remember<RasterMode>(host, "mode", "image");
	if (!options.some((option) => option.value === mode)) mode = "image";
	host.toolbar.append(
		segmented("View", options, mode, (value) => {
			store(host, "mode", value);
			host.rerender();
		}),
	);
	if (mode === "sequence" && sequence !== undefined) {
		await playSequence(host, sequence);
		return;
	}
	if (mode === "compare") {
		await viewCompare(host, parsed);
		return;
	}
	const entries = canvas.palette?.entries ?? [];
	host.inspect.append(
		section("Source", [
			kv([
				["size", `${canvas.width}×${canvas.height}`],
				["layers", String(canvas.layers.length)],
				["palette", String(entries.length)],
			]),
		]),
		section("Layers", [
			h(
				"ul",
				{ className: "layers" },
				canvas.layers.map((layer) =>
					h("li", {}, [
						h("input", {
							type: "checkbox",
							id: `layer-${layer.id}`,
							checked: layer.visible && !hidden.has(layer.id),
							disabled: !layer.visible,
							onchange: (event: Event) => {
								const box = event.target as HTMLInputElement;
								if (box.checked) hidden.delete(layer.id);
								else hidden.add(layer.id);
								store(host, "hidden", [...hidden]);
								host.rerender();
							},
						}),
						h("label", { for: `layer-${layer.id}` }, [
							layer.name ?? layer.id,
							layer.visible ? "" : " (hidden in source)",
						]),
					]),
				),
			),
		]),
	);
	if (entries.length > 0) {
		const extras = host.rasterExtras;
		const picks = extras?.paletteSelect !== undefined;
		const toggleHighlight = (id: string): void => {
			store(host, "highlight", highlight === id ? null : id);
			host.rerender();
		};
		host.inspect.append(
			section("Palette", [
				h(
					"ul",
					{ className: "palette" },
					entries.map((entry) =>
						h(
							"li",
							{
								tabindex: "0",
								role: "button",
								"aria-pressed": String(
									picks
										? extras?.paletteCurrent?.(entry) === true
										: highlight === entry.id,
								),
								title: picks
									? "Use as brush color (Alt+click: highlight its pixels)"
									: "Highlight pixels with this colour",
								onclick: (event: MouseEvent) => {
									if (picks && !event.altKey) {
										extras?.paletteSelect?.(host, entry);
										return;
									}
									toggleHighlight(entry.id);
								},
								onkeydown: (event: KeyboardEvent) => {
									if (event.key === "Enter" || event.key === " ") {
										event.preventDefault();
										(event.currentTarget as HTMLElement).click();
									}
								},
							},
							[
								swatch(entry.color),
								h("span", {}, [entry.id]),
								h("span", {}, [hexColor(entry.color)]),
								h("span", { className: "role" }, [entry.role ?? ""]),
								picks
									? h(
											"button",
											{
												type: "button",
												className: "tool mini",
												"aria-pressed": String(highlight === entry.id),
												"aria-label": `Highlight pixels of ${entry.id}`,
												title: "Highlight pixels with this colour (Alt+click)",
												onclick: (event: Event) => {
													event.stopPropagation();
													toggleHighlight(entry.id);
												},
												onkeydown: (event: Event) => event.stopPropagation(),
											},
											[icon("highlight")],
										)
									: "",
								extras?.paletteControl?.(host, entry),
							],
						),
					),
				),
				h("p", { className: "note" }, [
					picks
						? "Click an entry to paint with its colour; the eye button or Alt+click highlights its pixels. Roles come from the source."
						: "Click an entry to highlight its pixels; roles come from the source.",
				]),
			]),
		);
	}
	if (mode === "tile") {
		tileReport(host, canvas, hidden);
		return;
	}
	let rgba = flattenVisible(canvas, hidden);
	if (highlight !== null) {
		const entry = entries.find((candidate) => candidate.id === highlight);
		if (entry !== undefined) {
			const role = entry.role;
			const keep = entries
				.filter((candidate) =>
					role === undefined || role === "custom"
						? candidate.id === entry.id
						: candidate.role === role,
				)
				.map((candidate) => colorKey(candidate.color));
			rgba = dimExcept(rgba, keep);
		}
	}
	const zoom = host.zoomFor(canvas.width, canvas.height);
	const element = pixelCanvas(canvas.width, canvas.height, rgba, zoom);
	host.stage.replaceChildren(
		host.surface(element, {
			width: canvas.width,
			height: canvas.height,
			zoom,
		}).element,
	);
	host.rasterExtras?.attach({ host, canvas, text, element, zoom });
}

interface McmetaInfo {
	readonly path: string;
	readonly hash: string;
	readonly text: string;
	readonly document: unknown;
	readonly animated: boolean;
	readonly guiScaling: boolean;
}

async function loadMcmeta(host: ViewerHost): Promise<McmetaInfo | undefined> {
	const metaPath = `${host.path}.mcmeta`;
	if (!host.files.has(metaPath)) return undefined;
	const { text, hash } = await getTextWithHash(metaPath);
	let document: unknown;
	try {
		document = JSON.parse(text);
	} catch {
		host.status(`${metaPath}: not valid JSON`, true);
		return undefined;
	}
	const record =
		typeof document === "object" && document !== null
			? (document as Record<string, unknown>)
			: {};
	const gui = record.gui as Record<string, unknown> | undefined;
	return {
		path: metaPath,
		hash,
		text,
		document,
		animated: record.animation !== undefined,
		guiScaling:
			typeof gui === "object" && gui !== null && gui.scaling !== undefined,
	};
}

type PngMode =
	| "image"
	| "tile"
	| "animation"
	| "nine-slice"
	| "sequence"
	| "compare";

/** PNG textures: image, 4x4 tile, `.mcmeta` animation, GUI nine-slice. */
export async function viewPng(host: ViewerHost): Promise<void> {
	const canvas = await loadTexture(host.path);
	const meta = await loadMcmeta(host);
	const options: SegmentOption<PngMode>[] = [IMAGE_OPTION, TILE_OPTION];
	if (meta?.animated === true)
		options.push({
			value: "animation",
			label: "Animation",
			icon: "play",
			hint: "Play the .mcmeta animation",
		});
	if (meta?.guiScaling === true)
		options.push({
			value: "nine-slice",
			label: "GUI scaling",
			icon: "nine-slice",
			hint: "Resize with the .mcmeta gui.scaling",
		});
	const sequence = frameSequence(host.path, host.files);
	options.push(...pictureModes(sequence));
	const preferred: PngMode =
		meta?.animated === true
			? "animation"
			: meta?.guiScaling === true
				? "nine-slice"
				: "image";
	let mode = remember<PngMode>(host, "mode", preferred);
	if (!options.some((option) => option.value === mode)) mode = preferred;
	host.toolbar.append(
		segmented("View", options, mode, (value) => {
			store(host, "mode", value);
			host.rerender();
		}),
	);
	host.inspect.append(
		section("Texture", [
			kv([
				["size", `${canvas.width}×${canvas.height}`],
				["mcmeta", meta === undefined ? "none" : `${host.path}.mcmeta`],
			]),
		]),
	);
	if (mode === "tile") {
		tileReport(host, canvas, new Set());
		return;
	}
	if (mode === "sequence" && sequence !== undefined) {
		await playSequence(host, sequence);
		return;
	}
	if (mode === "compare") {
		await viewCompare(host, canvas);
		return;
	}
	if (mode === "animation" && meta !== undefined) {
		playAnimation(host, canvas, meta);
		return;
	}
	if (mode === "nine-slice" && meta !== undefined) {
		nineSlice(host, canvas, meta);
		return;
	}
	const rgba = flattenCanvas(canvas);
	const zoom = host.zoomFor(canvas.width, canvas.height);
	host.stage.replaceChildren(
		host.surface(pixelCanvas(canvas.width, canvas.height, rgba, zoom), {
			width: canvas.width,
			height: canvas.height,
			zoom,
		}).element,
	);
}

function baseName(path: string): string {
	return path.slice(path.lastIndexOf("/") + 1);
}

/**
 * Numbered `.grid` / `.mcpx` / `.png` siblings played as one animation, with
 * an adjustable speed, frame stepping, and an onion skin of the previous
 * frame. Read-only: exporting stays with the `animate` command.
 */
async function playSequence(
	host: ViewerHost,
	sequence: FrameSequence,
): Promise<void> {
	const members = new Set(sequence.frames);
	host.watch((path) => members.has(path));
	// Registered before the frames load, so a view replaced meanwhile never
	// starts a timer.
	let disposed = false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const stop = (): void => {
		if (timer !== undefined) clearTimeout(timer);
		timer = undefined;
	};
	host.onDispose(() => {
		disposed = true;
		stop();
	});
	const canvases = await Promise.all(
		sequence.frames.map((path) => loadCanvas(path)),
	);
	const width = Math.max(...canvases.map((canvas) => canvas.width));
	const height = Math.max(...canvases.map((canvas) => canvas.height));
	const mixed = canvases.some(
		(canvas) => canvas.width !== width || canvas.height !== height,
	);
	const frames = canvases.map((canvas) =>
		padFrame(flattenCanvas(canvas), canvas.width, canvas.height, width, height),
	);
	const count = frames.length;
	let position = sequence.index;
	let playing = remember<boolean>(host, "seqPlaying", true);
	let fps = remember<number>(host, "seqFps", DEFAULT_SEQUENCE_FPS);
	let onion = remember<boolean>(host, "seqOnion", false);

	const zoom = host.zoomFor(width, height);
	const element = pixelCanvas(
		width,
		height,
		frames[position] ?? new Uint8Array(),
		zoom,
	);
	host.stage.replaceChildren(
		host.surface(element, { width, height, zoom }).element,
	);
	const ctx = element.getContext("2d");
	const label = h("span", { className: "badge" });
	const frameList = h("ol", { className: "frames" });
	const draw = (): void => {
		const current = frames[position] ?? new Uint8Array(width * height * 4);
		const shown =
			onion && count > 1
				? onionComposite(
						current,
						frames[stepFrame(position, -1, count)] ?? new Uint8Array(),
					)
				: current;
		if (width > 0 && height > 0) {
			const clamped = new Uint8ClampedArray(width * height * 4);
			clamped.set(shown.subarray(0, width * height * 4));
			ctx?.putImageData(new ImageData(clamped, width, height), 0, 0);
		}
		label.textContent = `frame ${position + 1}/${count} · ${baseName(sequence.frames[position] ?? "")}`;
		for (const [index, item] of Array.from(frameList.children).entries()) {
			const button = item.firstElementChild;
			if (index === position) button?.setAttribute("aria-current", "step");
			else button?.removeAttribute("aria-current");
		}
	};
	const schedule = (): void => {
		stop();
		if (!playing || disposed) return;
		timer = setTimeout(() => {
			position = stepFrame(position, 1, count);
			draw();
			schedule();
		}, frameIntervalMs(fps));
	};
	const playFace = (): (Node | string)[] =>
		playing ? [icon("pause"), "Pause"] : [icon("play"), "Play"];
	const playButton = h(
		"button",
		{
			type: "button",
			className: "tool labelled",
			title: "Play or pause the sequence",
			"aria-pressed": String(playing),
			onclick: () => {
				playing = !playing;
				store(host, "seqPlaying", playing);
				playButton.setAttribute("aria-pressed", String(playing));
				playButton.replaceChildren(...playFace());
				schedule();
			},
		},
		playFace(),
	);
	const goTo = (next: number): void => {
		position = next;
		draw();
		schedule();
	};
	const step = (delta: number) => () => goTo(stepFrame(position, delta, count));
	const speed = h(
		"select",
		{
			"aria-label": "Playback speed",
			onchange: (event: Event) => {
				fps = Number((event.target as HTMLSelectElement).value);
				store(host, "seqFps", fps);
				schedule();
			},
		},
		SEQUENCE_SPEEDS.map((value) =>
			h("option", { value: String(value), selected: value === fps }, [
				`${value} fps`,
			]),
		),
	);
	const onionBox = h("input", {
		type: "checkbox",
		checked: onion,
		onchange: (event: Event) => {
			onion = (event.target as HTMLInputElement).checked;
			store(host, "seqOnion", onion);
			draw();
		},
	});
	host.toolbar.append(
		h("div", { className: "group", role: "group", "aria-label": "Sequence" }, [
			playButton,
			h(
				"button",
				{
					type: "button",
					className: "tool",
					title: "Previous frame",
					"aria-label": "Previous frame",
					onclick: step(-1),
				},
				[icon("prev")],
			),
			h(
				"button",
				{
					type: "button",
					className: "tool",
					title: "Next frame",
					"aria-label": "Next frame",
					onclick: step(1),
				},
				[icon("next")],
			),
			label,
		]),
		h("div", { className: "group" }, [
			h("label", {}, ["Speed", speed]),
			h("label", { title: "Show the previous frame as a faint ghost" }, [
				onionBox,
				"Onion skin",
			]),
		]),
	);
	frameList.replaceChildren(
		...sequence.frames.map((path, index) =>
			h("li", {}, [
				h(
					"button",
					{
						type: "button",
						title: path,
						onclick: () => goTo(index),
					},
					[`${index + 1}. ${baseName(path)}`],
				),
			]),
		),
	);
	host.inspect.append(
		section("Sequence", [
			kv([
				["frames", String(count)],
				["frame", `${width}×${height}`],
				["speed", `${fps} fps (${frameIntervalMs(fps)} ms)`],
			]),
			frameList,
			mixed
				? h("p", { className: "note" }, [
						"Frames differ in size; smaller frames are drawn at the top-left.",
					])
				: "",
			h("p", { className: "note" }, [
				"Preview only. Use the animate command to build a sprite sheet or APNG.",
			]),
		]),
	);
	draw();
	schedule();
}

/**
 * Compare the open asset with a second one: side by side, or the second
 * asset dimmed with the engine's diff colours on top. The numbers are the
 * `compare` report for the two files on disk.
 */
async function viewCompare(
	host: ViewerHost,
	before: PixelCanvas,
): Promise<void> {
	const candidates = compareCandidates(host.path, host.files);
	const stored = remember<string | null>(host, "comparePartner", null);
	const partner =
		stored !== null && host.files.has(stored)
			? stored
			: comparePartner(host.path, host.files);
	const layout = remember<"side" | "overlay">(host, "compareLayout", "side");
	const picker = h(
		"select",
		{
			"aria-label": "Asset to compare with",
			onchange: (event: Event) => {
				const value = (event.target as HTMLSelectElement).value;
				store(host, "comparePartner", value === "" ? null : value);
				host.rerender();
			},
		},
		[
			h("option", { value: "", selected: partner === undefined }, [
				"Choose an asset…",
			]),
			...candidates.map((path) =>
				h("option", { value: path, selected: path === partner }, [path]),
			),
		],
	);
	host.toolbar.append(
		h("div", { className: "group" }, [h("label", {}, ["With", picker])]),
		segmented(
			"Compare layout",
			[
				{
					value: "side",
					label: "Side by side",
					hint: "Both assets next to each other",
				},
				{
					value: "overlay",
					label: "Diff overlay",
					hint: "Changed pixels over the second asset",
				},
			],
			layout,
			(value) => {
				store(host, "compareLayout", value);
				host.rerender();
			},
		),
	);
	if (partner === undefined) {
		host.stage.replaceChildren(
			h("p", { className: "empty" }, [
				"Pick a second PNG, .grid, or .mcpx file to compare with.",
			]),
		);
		return;
	}
	host.watch((path) => path === partner);
	const after = await loadCanvas(partner);
	let comparison: ReturnType<typeof compareAssets> | undefined;
	let failure: string | undefined;
	try {
		comparison = compareAssets(before, after);
	} catch (error) {
		failure = errorMessage(error);
	}
	const figure = (
		path: string,
		width: number,
		height: number,
		rgba: Uint8Array,
		zoom: number,
	): HTMLElement =>
		h("figure", { className: "compare-figure" }, [
			host.surface(pixelCanvas(width, height, rgba, zoom), {
				width,
				height,
				zoom,
			}).element,
			h("figcaption", { title: path }, [baseName(path)]),
		]);
	if (layout === "overlay" && comparison?.overlay !== undefined) {
		const zoom = host.zoomFor(after.width, after.height);
		host.stage.replaceChildren(
			figure(
				`${host.path} → ${partner}`,
				after.width,
				after.height,
				comparison.overlay,
				zoom,
			),
		);
	} else {
		const zoom = host.zoomFor(
			before.width + after.width + 2,
			Math.max(before.height, after.height),
			COMPARE_CAPTION_PX,
		);
		host.stage.replaceChildren(
			h("div", { className: "compare-pair" }, [
				figure(
					host.path,
					before.width,
					before.height,
					flattenCanvas(before),
					zoom,
				),
				figure(partner, after.width, after.height, flattenCanvas(after), zoom),
			]),
		);
	}
	const legend = (color: string, text: string): HTMLElement => {
		const chip = h("i");
		chip.style.background = color;
		return h("li", {}, [h("span", { className: "swatch" }, [chip]), text]);
	};
	host.inspect.append(
		section("Compare", [
			kv([
				["before", host.path],
				["after", partner],
			]),
			failure === undefined
				? kv(comparison === undefined ? [] : compareRows(comparison.report))
				: h("p", { className: "note error-text" }, [failure]),
			comparison !== undefined && comparison.diff === undefined
				? h("p", { className: "note" }, [
						"The diff overlay is limited to pictures up to 1024 pixels on the longest edge.",
					])
				: "",
			h("ul", { className: "legend" }, [
				legend("#ff00ff", "visible change"),
				legend("#00ffff", "raw-only change (hidden by alpha)"),
			]),
			h("p", { className: "note" }, [
				"Same report as mc-asset compare on the two files.",
			]),
		]),
	);
}

/** Room kept under compared pictures for their captions (CSS px). */
const COMPARE_CAPTION_PX = 28;

/** Ticks are 1/20 s, as in the game. */
const TICK_MS = 50;

function playAnimation(
	host: ViewerHost,
	canvas: PixelCanvas,
	meta: McmetaInfo,
): void {
	const animation = extractAnimationSection(meta.document);
	const geometry = deriveAnimationGeometry(
		canvas.width,
		canvas.height,
		animation,
	);
	const frames: McmetaAnimationFrame[] = animation.hasExplicitFrames
		? animation.frames
		: Array.from({ length: geometry.frameCount }, (_, index) => ({ index }));
	const frametime = animation.frametime ?? 1;
	const sheet = flattenCanvas(canvas);
	const { frameWidth, frameHeight, layout } = geometry;
	const frameRgba = (index: number): Uint8Array => {
		const out = new Uint8Array(frameWidth * frameHeight * 4);
		const originX = layout === "horizontal" ? index * frameWidth : 0;
		const originY = layout === "horizontal" ? 0 : index * frameHeight;
		for (let y = 0; y < frameHeight; y += 1) {
			const start = ((originY + y) * canvas.width + originX) * 4;
			out.set(
				sheet.subarray(start, start + frameWidth * 4),
				y * frameWidth * 4,
			);
		}
		return out;
	};
	const zoom = host.zoomFor(frameWidth, frameHeight);
	const element = pixelCanvas(frameWidth, frameHeight, frameRgba(0), zoom);
	host.stage.replaceChildren(
		host.surface(element, { width: frameWidth, height: frameHeight, zoom })
			.element,
	);
	const ctx = element.getContext("2d");
	let position = 0;
	let playing = remember<boolean>(host, "playing", true);
	let timer: ReturnType<typeof setTimeout> | undefined;
	const label = h("span", { className: "badge" });
	const draw = (): void => {
		const frame = frames[position] ?? { index: 0 };
		const rgba = frameRgba(frame.index);
		const clamped = new Uint8ClampedArray(rgba.length);
		clamped.set(rgba);
		ctx?.putImageData(new ImageData(clamped, frameWidth, frameHeight), 0, 0);
		label.textContent = `frame ${position + 1}/${frames.length} · index ${frame.index} · ${frame.time ?? frametime}t`;
	};
	const schedule = (): void => {
		if (!playing) return;
		const frame = frames[position] ?? { index: 0 };
		timer = setTimeout(
			() => {
				position = (position + 1) % frames.length;
				draw();
				schedule();
			},
			(frame.time ?? frametime) * TICK_MS,
		);
	};
	const playFace = (): (Node | string)[] =>
		playing ? [icon("pause"), "Pause"] : [icon("play"), "Play"];
	const playButton = h(
		"button",
		{
			type: "button",
			className: "tool labelled",
			title: "Play or pause the animation",
			"aria-pressed": String(playing),
			onclick: () => {
				playing = !playing;
				store(host, "playing", playing);
				playButton.setAttribute("aria-pressed", String(playing));
				playButton.replaceChildren(...playFace());
				if (timer !== undefined) clearTimeout(timer);
				schedule();
			},
		},
		playFace(),
	);
	const step = (delta: number) => () => {
		position = (position + delta + frames.length) % frames.length;
		draw();
	};
	host.toolbar.append(
		h("div", { className: "group", role: "group", "aria-label": "Animation" }, [
			playButton,
			h(
				"button",
				{
					type: "button",
					className: "tool",
					title: "Previous frame",
					"aria-label": "Previous frame",
					onclick: step(-1),
				},
				[icon("prev")],
			),
			h(
				"button",
				{
					type: "button",
					className: "tool",
					title: "Next frame",
					"aria-label": "Next frame",
					onclick: step(1),
				},
				[icon("next")],
			),
			label,
		]),
	);
	host.inspect.append(
		section("Animation", [
			kv([
				["frame", `${frameWidth}×${frameHeight}`],
				["layout", layout],
				["frames", String(frames.length)],
				["frametime", `${frametime} tick(s)`],
				["interpolate", String(animation.interpolate === true)],
			]),
			animation.interpolate === true
				? h("p", { className: "note" }, [
						"Interpolation is shown as hard cuts in this preview.",
					])
				: "",
		]),
	);
	draw();
	schedule();
	host.onDispose(() => {
		if (timer !== undefined) clearTimeout(timer);
	});
}

function nineSlice(
	host: ViewerHost,
	canvas: PixelCanvas,
	meta: McmetaInfo,
): void {
	let size = remember<{ w: number; h: number }>(host, "size", {
		w: canvas.width * 2,
		h: canvas.height * 2,
	});
	let staged = remember<NineBorder | null>(host, "border", null);
	let previewUrl: string | undefined;
	host.onDispose(() => {
		if (previewUrl !== undefined) URL.revokeObjectURL(previewUrl);
	});
	const previewImg = h("img", { alt: host.path });
	previewImg.style.imageRendering = "pixelated";
	let sample: ((x: number, y: number) => Rgba | undefined) | undefined;
	const previewSurface = host.surface(previewImg, {
		width: 1,
		height: 1,
		zoom: 1,
		sample: (x, y) => sample?.(x, y),
	});
	let editorElement: HTMLElement | undefined;
	const actionsWrap = h("div", { className: "nine-actions" });
	const inspectDetails = h("div");
	let resetGuides: (() => void) | undefined;

	const authored = scaleGuiSprite(canvas, meta.text, `${size.w}x${size.h}`);
	const currentBorder =
		authored.scaling.kind === "nine_slice"
			? (authoredBorder(meta.document) ?? authored.scaling.border)
			: undefined;

	const updatePreview = (): void => {
		const mcmetaText =
			staged === null ? meta.text : withBorder(meta.document, staged);
		const result = scaleGuiSprite(canvas, mcmetaText, `${size.w}x${size.h}`);
		const nextUrl = URL.createObjectURL(
			new Blob([result.png as Uint8Array<ArrayBuffer>], { type: "image/png" }),
		);
		if (previewUrl !== undefined) URL.revokeObjectURL(previewUrl);
		previewUrl = nextUrl;
		// In fit mode the preview shares the stage with the border editor, so
		// the editor's height (plus the gap below it) is kept free.
		const reserve =
			editorElement === undefined ? 0 : editorElement.offsetHeight + 28;
		const zoom = host.zoomFor(result.width, result.height, reserve);
		previewImg.src = nextUrl;
		previewImg.width = result.width;
		previewImg.height = result.height;
		previewImg.style.width = `${result.width * zoom}px`;
		previewImg.style.height = `${result.height * zoom}px`;
		sample = pngSampler(result.png);
		previewSurface.update({
			width: result.width,
			height: result.height,
			zoom,
		});

		const scaling = result.scaling;
		const rows: [string, string][] = [
			["scaling", scaling.kind],
			["output", `${result.width}×${result.height}`],
		];
		if (scaling.kind === "nine_slice") {
			const border = scaling.border;
			rows.push([
				"border",
				`L${border.left} T${border.top} R${border.right} B${border.bottom}`,
			]);
			rows.push(["stretch_inner", String(scaling.stretchInner)]);
			const shown = staged ?? currentBorder ?? border;
			const changed = hasNineBorderChanged(currentBorder, staged);
			actionsWrap.replaceChildren(
				h("span", { className: "badge" }, [
					`L${shown.left} T${shown.top} R${shown.right} B${shown.bottom}${staged === null ? "" : " (staged)"}`,
				]),
				staged === null
					? ""
					: h(
							"button",
							{
								type: "button",
								onclick: () => {
									staged = null;
									store(host, "border", null);
									resetGuides?.();
									updatePreview();
								},
							},
							["Reset"],
						),
				host.writable && changed
					? h(
							"button",
							{
								type: "button",
								onclick: async () => {
									const written = await postJson<{ hash: string }>(
										"/api/mcmeta-border",
										{
											path: meta.path,
											baseHash: meta.hash,
											border: shown,
										},
									);
									if (written.ok) {
										store(host, "border", null);
										host.status(`${meta.path}: border written`);
										host.rerender();
									} else {
										host.status(`${meta.path}: ${written.error}`, true);
									}
								},
							},
							[`Write border to ${meta.path.split("/").pop() ?? meta.path}`],
						)
					: "",
			);
		}
		inspectDetails.replaceChildren(
			kv(rows),
			...result.warnings.map((warning) =>
				h("p", { className: "note" }, [`${warning.code}: ${warning.message}`]),
			),
		);
	};

	if (currentBorder !== undefined) {
		const editor = borderEditor(
			canvas,
			currentBorder,
			staged,
			actionsWrap,
			(next) => {
				staged = next;
				store(host, "border", next);
				updatePreview();
			},
		);
		resetGuides = editor.reset;
		editorElement = editor.element;
		host.stage.replaceChildren(editor.element, previewSurface.element);
	} else {
		host.stage.replaceChildren(previewSurface.element);
	}
	updatePreview();

	const slider = (axis: "w" | "h", label: string) => {
		const value = h("span", {}, [String(size[axis])]);
		const input = h("input", {
			type: "range",
			min: "1",
			max: "256",
			value: String(size[axis]),
			"aria-label": `${label} in pixels`,
			oninput: (event: Event) => {
				value.textContent = (event.target as HTMLInputElement).value;
			},
			onchange: (event: Event) => {
				const next = Number((event.target as HTMLInputElement).value);
				size = { ...size, [axis]: next };
				store(host, "size", size);
				updatePreview();
			},
		});
		return h("div", { className: "range" }, [label, input, value]);
	};
	host.inspect.append(
		section("GUI scaling", [
			slider("w", "width"),
			slider("h", "height"),
			inspectDetails,
		]),
	);
}

interface NineBorder {
	left: number;
	top: number;
	right: number;
	bottom: number;
}

/** The border as written in the `.mcmeta` (an integer means all four sides). */
function authoredBorder(document: unknown): NineBorder | undefined {
	const border = (
		document as { gui?: { scaling?: { border?: unknown } } } | undefined
	)?.gui?.scaling?.border;
	if (typeof border === "number") {
		return { left: border, top: border, right: border, bottom: border };
	}
	if (typeof border === "object" && border !== null) {
		const value = border as Partial<NineBorder>;
		return {
			left: value.left ?? 0,
			top: value.top ?? 0,
			right: value.right ?? 0,
			bottom: value.bottom ?? 0,
		};
	}
	return undefined;
}

function withBorder(document: unknown, border: NineBorder): string {
	const copy = JSON.parse(JSON.stringify(document)) as {
		gui?: { scaling?: Record<string, unknown> };
	};
	if (copy.gui?.scaling !== undefined) copy.gui.scaling.border = { ...border };
	return JSON.stringify(copy);
}

/**
 * The source sprite with four draggable guide lines. Dragging or nudging with
 * arrow keys updates the staged border in place so focus stays on the guide.
 */
function borderEditor(
	canvas: PixelCanvas,
	current: NineBorder,
	staged: NineBorder | null,
	actions: HTMLElement,
	onBorderChange: (border: NineBorder) => void,
): { element: HTMLElement; reset: () => void } {
	const { width, height } = canvas;
	const zoom = Math.max(
		4,
		Math.min(32, Math.floor(192 / Math.max(width, height, 1))),
	);
	let border: NineBorder = { ...(staged ?? current) };
	const sprite = pixelCanvas(width, height, flattenCanvas(canvas), zoom);
	const wrap = h(
		"div",
		{ className: "nine-editor", title: "Drag a guide to move the border" },
		[sprite],
	);
	const guides: Record<keyof NineBorder, HTMLElement> = {
		left: h("div", { className: "guide v", "data-side": "left" }),
		right: h("div", { className: "guide v", "data-side": "right" }),
		top: h("div", { className: "guide h", "data-side": "top" }),
		bottom: h("div", { className: "guide h", "data-side": "bottom" }),
	};
	// A border never reaches the opposite one: nine_slice needs at least one
	// inner pixel (left + right < width, top + bottom < height).
	const borderLimit = (side: keyof NineBorder): number =>
		Math.max(
			0,
			side === "left"
				? width - border.right - 1
				: side === "right"
					? width - border.left - 1
					: side === "top"
						? height - border.bottom - 1
						: height - border.top - 1,
		);
	const place = (): void => {
		guides.left.style.left = `${border.left * zoom}px`;
		guides.right.style.left = `${(width - border.right) * zoom}px`;
		guides.top.style.top = `${border.top * zoom}px`;
		guides.bottom.style.top = `${(height - border.bottom) * zoom}px`;
		for (const side of ["left", "right", "top", "bottom"] as const) {
			guides[side].setAttribute("aria-valuemax", String(borderLimit(side)));
			guides[side].setAttribute("aria-valuenow", String(border[side]));
		}
	};
	for (const side of ["left", "right", "top", "bottom"] as const) {
		const guide = guides[side];
		guide.setAttribute("role", "slider");
		guide.setAttribute("aria-label", `${side} border`);
		guide.setAttribute("aria-valuemin", "0");
		guide.tabIndex = 0;
		let dragging = false;
		guide.addEventListener("pointerdown", (event) => {
			dragging = true;
			try {
				guide.setPointerCapture(event.pointerId);
			} catch {
				// synthetic pointers cannot be captured
			}
			event.preventDefault();
		});
		guide.addEventListener("pointermove", (event) => {
			if (!dragging) return;
			const rect = sprite.getBoundingClientRect();
			const x = Math.round((event.clientX - rect.left) / zoom);
			const y = Math.round((event.clientY - rect.top) / zoom);
			const wanted =
				side === "left"
					? x
					: side === "right"
						? width - x
						: side === "top"
							? y
							: height - y;
			border[side] = Math.max(0, Math.min(borderLimit(side), wanted));
			place();
		});
		guide.addEventListener("pointerup", () => {
			if (!dragging) return;
			dragging = false;
			onBorderChange({ ...border });
		});
		guide.addEventListener("keydown", (event) => {
			const delta =
				event.key === "ArrowLeft" || event.key === "ArrowUp"
					? -1
					: event.key === "ArrowRight" || event.key === "ArrowDown"
						? 1
						: 0;
			if (delta === 0) return;
			event.preventDefault();
			const sign = side === "right" || side === "bottom" ? -delta : delta;
			border[side] = Math.max(
				0,
				Math.min(borderLimit(side), border[side] + sign),
			);
			place();
			onBorderChange({ ...border });
		});
		wrap.append(guide);
	}
	place();
	return {
		element: h("div", { className: "nine-wrap" }, [wrap, actions]),
		reset: () => {
			border = { ...current };
			place();
		},
	};
}

type ModelViewKey = string;

function modelViewOptions(): { value: ModelViewKey; label: string }[] {
	return [
		{ value: "three-view", label: "Three-view" },
		...ISOMETRIC_DIRECTIONS.map((direction) => ({
			value: `iso:${direction}`,
			label: `Isometric ${direction}`,
		})),
		...PREVIEW_DISPLAY_SLOTS.map((slot) => ({
			value: `display:${slot}`,
			label: `Display ${slot}`,
		})),
	];
}

/**
 * Java block/item model JSON: three-view, isometric and display poses. The
 * preview is rendered by the same engine on the server, which resolves
 * parents and textures through the realpath-checked pack context.
 */
export async function viewModel(host: ViewerHost): Promise<void> {
	// Parents and textures may live anywhere under the root.
	host.watch((path) => /\.(json|png)$/i.test(path));
	const viewKey = remember<ModelViewKey>(host, "view", "three-view");
	const size = remember<64 | 128 | 256>(host, "size", 128);
	const lighting = remember<boolean>(host, "lighting", false);
	const select = h(
		"select",
		{
			"aria-label": "Model view",
			onchange: (event: Event) => {
				store(host, "view", (event.target as HTMLSelectElement).value);
				host.rerender();
			},
		},
		modelViewOptions().map((option) =>
			h("option", { value: option.value, selected: option.value === viewKey }, [
				option.label,
			]),
		),
	);
	const sizeSelect = h(
		"select",
		{
			"aria-label": "Panel size",
			onchange: (event: Event) => {
				store(host, "size", Number((event.target as HTMLSelectElement).value));
				host.rerender();
			},
		},
		[64, 128, 256].map((value) =>
			h("option", { value: String(value), selected: value === size }, [
				`${value}px`,
			]),
		),
	);
	const lightBox = h("input", {
		type: "checkbox",
		checked: lighting,
		onchange: (event: Event) => {
			store(host, "lighting", (event.target as HTMLInputElement).checked);
			host.rerender();
		},
	});
	host.toolbar.append(
		h("div", { className: "group" }, [
			h("label", {}, ["View", select]),
			h("label", {}, ["Size", sizeSelect]),
			h("label", {}, [lightBox, "Lighting"]),
		]),
	);
	const query = new URLSearchParams({
		path: host.path,
		view: viewKey,
		size: String(size),
		lighting: String(lighting),
	});
	const result = await getJson<{ report: ModelPreviewReport; png: string }>(
		`/api/model-preview?${query}`,
	);
	const png = Uint8Array.from(atob(result.png), (char) => char.charCodeAt(0));
	const report = result.report;
	showPng(host, png, report.image.width, report.image.height);
	const rows: [string, string][] = [
		["image", `${report.image.width}×${report.image.height}`],
		["panels", report.panels.map((panel) => panel.name).join(", ")],
		["coverage", report.coverage.status],
	];
	if (report.display !== undefined) {
		rows.push(["display", report.display.slot]);
		rows.push(["rotation", report.display.rotation.join(", ")]);
		rows.push(["translation", report.display.translation.join(", ")]);
		rows.push(["scale", report.display.scale.join(", ")]);
		rows.push(["applied", String(report.display.applied)]);
	}
	host.inspect.append(
		section("Model", [kv(rows)]),
		section("Warnings", [
			report.warnings.length === 0
				? h("p", { className: "note" }, ["None."])
				: h(
						"ul",
						{},
						report.warnings.map((warning) =>
							h("li", { className: "note" }, [
								`${warning.code}: ${warning.message}`,
							]),
						),
					),
			report.unapplied.length === 0
				? ""
				: h("p", { className: "note" }, [
						`Not rendered: ${report.unapplied.join(", ")}`,
					]),
		]),
	);
}

const TEXT_PREVIEW_LIMIT = 256 * 1024;

function tooLarge(host: ViewerHost): void {
	host.stage.replaceChildren(
		h("p", { className: "empty" }, ["File is too large to preview."]),
	);
}

/**
 * Anything else that is small text (blockstates, pack.mcmeta, lang). A
 * `.json` file outside `models/` whose content has `elements` or `parent`
 * can switch to the model preview, rendered by the same route and engine.
 */
export async function viewText(host: ViewerHost, size: number): Promise<void> {
	if (size > TEXT_PREVIEW_LIMIT) {
		tooLarge(host);
		return;
	}
	const text = await getText(host.path);
	if (host.path.toLowerCase().endsWith(".json") && isModelDocument(text)) {
		const mode = remember<"text" | "model">(host, "jsonView", "text");
		host.toolbar.append(
			segmented(
				"View",
				[
					{ value: "text", label: "Text", icon: "text", hint: "Show the JSON" },
					{
						value: "model",
						label: "Preview as model",
						icon: "model",
						hint: "Render it like a model under models/",
					},
				],
				mode,
				(value) => {
					store(host, "jsonView", value);
					host.rerender();
				},
			),
		);
		if (mode === "model") {
			await viewModel(host);
			return;
		}
	}
	host.stage.replaceChildren(h("pre", {}, [text]));
}

/** The browser document seen through the renderer's narrow interface. */
const BROWSER_MARKDOWN: MarkdownDocument<HTMLElement, Text> = {
	createElement: (tag) => document.createElement(tag),
	createTextNode: (text) => document.createTextNode(text),
	append: (parent, children) => parent.append(...children),
	setAttribute: (element, name, value) => element.setAttribute(name, value),
};

/** `.md` files: headings, paragraphs, lists, and code, all as text nodes. */
export async function viewMarkdown(
	host: ViewerHost,
	size: number,
): Promise<void> {
	if (size > TEXT_PREVIEW_LIMIT) {
		tooLarge(host);
		return;
	}
	const text = await getText(host.path);
	const mode = remember<"formatted" | "source">(host, "mdView", "formatted");
	host.toolbar.append(
		segmented(
			"View",
			[
				{ value: "formatted", label: "Formatted", icon: "text" },
				{ value: "source", label: "Source", icon: "other" },
			],
			mode,
			(value) => {
				store(host, "mdView", value);
				host.rerender();
			},
		),
	);
	host.stage.replaceChildren(
		mode === "source"
			? h("pre", {}, [text])
			: renderMarkdown(parseMarkdown(text), BROWSER_MARKDOWN),
	);
}

export function viewUnsupported(host: ViewerHost): void {
	host.stage.replaceChildren(
		h("p", { className: "empty" }, [
			"No preview for this file type. Studio previews .mcpx, .grid, .png (with .mcmeta), model .json, Markdown, and text files.",
		]),
	);
}

/** Pick the viewer for a path. */
export function viewerKind(
	path: string,
): "raster" | "png" | "model" | "mcmeta" | "markdown" | "text" | "other" {
	const lower = path.toLowerCase();
	if (lower.endsWith(".mcpx") || lower.endsWith(".grid")) return "raster";
	if (lower.endsWith(".png")) return "png";
	if (lower.endsWith(".png.mcmeta")) return "mcmeta";
	if (lower.endsWith(".json") && /(^|\/)models\//.test(lower)) return "model";
	if (lower.endsWith(".md")) return "markdown";
	if (/\.(json|mcmeta|txt|md|lang|properties)$/.test(lower)) return "text";
	return "other";
}

export { errorMessage };
