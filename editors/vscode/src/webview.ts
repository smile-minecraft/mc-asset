/// <reference lib="dom" />
/**
 * Webview side of the preview. It parses and composites with the same
 * browser-safe SDK the CLI is built on (`mc-asset/browser`), so the pixels
 * match `mc-asset render` exactly; nothing here re-implements the engine.
 */
import {
	flattenCanvas,
	type PixelCanvas,
	parseGridFile,
	parseMcpx,
} from "../../../src/sdk/browser.ts";

interface UpdateMessage {
	readonly type: "update";
	readonly kind: "mcpx" | "grid";
	readonly name: string;
	readonly text: string;
}

interface ViewState {
	zoom: number;
	background: "checker" | "dark" | "light";
	hidden: Record<string, string[]>;
}

declare function acquireVsCodeApi(): {
	postMessage(message: unknown): void;
	getState(): ViewState | undefined;
	setState(state: ViewState): void;
};

const vscode = acquireVsCodeApi();
const state: ViewState = vscode.getState() ?? {
	zoom: 0,
	background: "checker",
	hidden: {},
};
const ZOOMS = [1, 2, 3, 4, 6, 8, 12, 16, 24, 32];
let last: UpdateMessage | undefined;

const style = document.createElement("style");
style.textContent = `
body { margin: 0; padding: 0; font: var(--vscode-font-size) var(--vscode-font-family); color: var(--vscode-foreground); }
.bar { position: sticky; top: 0; display: flex; flex-wrap: wrap; gap: 6px; align-items: center; padding: 6px 10px; background: var(--vscode-editor-background); border-bottom: 1px solid var(--vscode-panel-border); z-index: 1; }
.bar .name { font-family: var(--vscode-editor-font-family); opacity: .8; margin-right: auto; }
button { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); border: 0; border-radius: 3px; padding: 3px 8px; cursor: pointer; }
button[aria-pressed=true] { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
.layers { display: flex; flex-wrap: wrap; gap: 10px; padding: 6px 10px; border-bottom: 1px solid var(--vscode-panel-border); }
.stage { display: grid; place-items: center; padding: 20px; min-height: 60vh; }
.stage.checker { background-color: #2b2b2b; background-image: conic-gradient(#3a3a3a 25%, transparent 0 50%, #3a3a3a 0 75%, transparent 0); background-size: 16px 16px; }
.stage.dark { background: #0b0b0b; }
.stage.light { background: #ecebe6; }
canvas { image-rendering: pixelated; box-shadow: 0 0 0 1px rgba(127,127,127,.4); }
.error { color: var(--vscode-errorForeground); font-family: var(--vscode-editor-font-family); white-space: pre-wrap; padding: 12px; }
.meta { padding: 4px 10px; opacity: .7; font-family: var(--vscode-editor-font-family); }
`;
document.head.append(style);
const app = document.getElementById("app") as HTMLElement;

function button(label: string, pressed: boolean | undefined, onClick: () => void) {
	const el = document.createElement("button");
	el.type = "button";
	el.textContent = label;
	if (pressed !== undefined) el.setAttribute("aria-pressed", String(pressed));
	el.addEventListener("click", onClick);
	return el;
}

function save(): void {
	vscode.setState(state);
	if (last !== undefined) render(last);
}

function render(message: UpdateMessage): void {
	last = message;
	let canvas: PixelCanvas;
	try {
		canvas = message.kind === "grid" ? parseGridFile(message.text) : parseMcpx(message.text);
	} catch (error) {
		const text = error instanceof Error ? error.message : String(error);
		const errorEl = document.createElement("div");
		errorEl.className = "error";
		errorEl.textContent = `${message.name}\n${text}`;
		app.replaceChildren(errorEl);
		return;
	}
	const hidden = new Set(state.hidden[message.name] ?? []);
	const largest = Math.max(canvas.width, canvas.height, 1);
	const fit = Math.max(1, Math.min(32, Math.floor((Math.min(window.innerWidth, window.innerHeight) - 120) / largest)));
	const zoom = state.zoom === 0 ? fit : state.zoom;

	const bar = document.createElement("div");
	bar.className = "bar";
	const name = document.createElement("span");
	name.className = "name";
	name.textContent = message.name;
	const step = (delta: number) => () => {
		const index = ZOOMS.findIndex((value) => value >= zoom);
		const next = ZOOMS[Math.max(0, Math.min(ZOOMS.length - 1, (index < 0 ? ZOOMS.length - 1 : index) + delta))] ?? 1;
		state.zoom = next;
		save();
	};
	const zoomLabel = document.createElement("span");
	zoomLabel.textContent = `${zoom}×${state.zoom === 0 ? " (fit)" : ""}`;
	bar.append(
		name,
		button("−", undefined, step(-1)),
		zoomLabel,
		button("+", undefined, step(1)),
		button("Fit", state.zoom === 0, () => {
			state.zoom = 0;
			save();
		}),
		...(["checker", "dark", "light"] as const).map((bg) =>
			button(bg[0]?.toUpperCase() + bg.slice(1), state.background === bg, () => {
				state.background = bg;
				save();
			}),
		),
	);

	const layers = document.createElement("div");
	layers.className = "layers";
	for (const layer of canvas.layers) {
		const label = document.createElement("label");
		const box = document.createElement("input");
		box.type = "checkbox";
		box.checked = layer.visible && !hidden.has(layer.id);
		box.disabled = !layer.visible;
		box.addEventListener("change", () => {
			if (box.checked) hidden.delete(layer.id);
			else hidden.add(layer.id);
			state.hidden[message.name] = [...hidden];
			save();
		});
		label.append(box, ` ${layer.name ?? layer.id}`);
		layers.append(label);
	}

	const rgba = flattenCanvas({
		...canvas,
		layers: canvas.layers.map((layer) => ({
			...layer,
			visible: layer.visible && !hidden.has(layer.id),
		})),
	});
	const el = document.createElement("canvas");
	el.width = canvas.width;
	el.height = canvas.height;
	el.style.width = `${canvas.width * zoom}px`;
	el.style.height = `${canvas.height * zoom}px`;
	const ctx = el.getContext("2d");
	if (ctx !== null) {
		const clamped = new Uint8ClampedArray(rgba.length);
		clamped.set(rgba);
		ctx.putImageData(new ImageData(clamped, canvas.width, canvas.height), 0, 0);
	}
	const stage = document.createElement("div");
	stage.className = `stage ${state.background}`;
	stage.append(el);
	const meta = document.createElement("div");
	meta.className = "meta";
	meta.textContent = `${canvas.width}×${canvas.height} · ${canvas.layers.length} layer(s) · ${canvas.palette?.entries.length ?? 0} palette entries`;
	app.replaceChildren(bar, layers, stage, meta);
}

window.addEventListener("message", (event: MessageEvent<UpdateMessage>) => {
	if (event.data?.type === "update") render(event.data);
});
window.addEventListener("resize", () => {
	if (last !== undefined && state.zoom === 0) render(last);
});
vscode.postMessage({ type: "ready" });
