/// <reference lib="dom" />
/**
 * Small DOM and fetch helpers for the studio client. Everything here runs in
 * the browser only; the server never imports this module.
 */

type Child = Node | string | false | null | undefined;

/** Create an element with attributes, event handlers (`on*`) and children. */
export function h<K extends keyof HTMLElementTagNameMap>(
	tag: K,
	attrs: Record<string, unknown> = {},
	children: Child[] = [],
): HTMLElementTagNameMap[K] {
	const el = document.createElement(tag);
	for (const [key, value] of Object.entries(attrs)) {
		if (value === undefined || value === null || value === false) continue;
		if (key.startsWith("on") && typeof value === "function") {
			el.addEventListener(key.slice(2), value as EventListener);
		} else if (key === "className") {
			el.className = String(value);
		} else if (key === "style" && typeof value === "object") {
			Object.assign(el.style, value);
		} else if (value === true) {
			el.setAttribute(key, "");
		} else {
			el.setAttribute(key, String(value));
		}
	}
	for (const child of children) {
		if (child === false || child === null || child === undefined) continue;
		el.append(child);
	}
	return el;
}

export function byId<T extends HTMLElement = HTMLElement>(id: string): T {
	const el = document.getElementById(id);
	if (el === null) throw new Error(`missing #${id}`);
	return el as T;
}

/** Paint straight RGBA bytes into a pixel-exact canvas scaled by CSS. */
export function pixelCanvas(
	width: number,
	height: number,
	rgba: Uint8Array,
	zoom: number,
): HTMLCanvasElement {
	const el = h("canvas", { width, height });
	el.style.width = `${width * zoom}px`;
	el.style.height = `${height * zoom}px`;
	const ctx = el.getContext("2d");
	if (ctx !== null && width > 0 && height > 0) {
		const clamped = new Uint8ClampedArray(width * height * 4);
		clamped.set(rgba.subarray(0, width * height * 4));
		ctx.putImageData(new ImageData(clamped, width, height), 0, 0);
	}
	return el;
}

export class ApiError extends Error {
	readonly status: number;
	readonly code: string;
	constructor(status: number, code: string, message: string) {
		super(message);
		this.status = status;
		this.code = code;
	}
}

async function checked(response: Response): Promise<Response> {
	if (response.ok) return response;
	let code = "HTTP_ERROR";
	let message = `${response.status} ${response.statusText}`;
	try {
		const body = (await response.json()) as {
			error?: { code?: string; message?: string };
		};
		code = body.error?.code ?? code;
		message = body.error?.message ?? message;
	} catch {
		// keep the status line
	}
	throw new ApiError(response.status, code, message);
}

export function fileUrl(path: string): string {
	return `/api/file?path=${encodeURIComponent(path)}`;
}

export async function getJson<T>(url: string): Promise<T> {
	const response = await checked(await fetch(url, { cache: "no-store" }));
	return (await response.json()) as T;
}

export async function getBytes(path: string): Promise<Uint8Array> {
	const response = await checked(
		await fetch(fileUrl(path), { cache: "no-store" }),
	);
	return new Uint8Array(await response.arrayBuffer());
}

/** `/api/pixels`: 8-byte big-endian width/height header, then straight RGBA. */
export async function getPixels(
	path: string,
): Promise<{ width: number; height: number; rgba: Uint8Array }> {
	const response = await checked(
		await fetch(`/api/pixels?path=${encodeURIComponent(path)}`, {
			cache: "no-store",
		}),
	);
	const bytes = new Uint8Array(await response.arrayBuffer());
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const width = view.getUint32(0);
	const height = view.getUint32(4);
	return { width, height, rgba: bytes.subarray(8, 8 + width * height * 4) };
}

export async function getText(path: string): Promise<string> {
	const response = await checked(
		await fetch(fileUrl(path), { cache: "no-store" }),
	);
	return await response.text();
}

export function errorMessage(error: unknown): string {
	if (error instanceof Error) {
		return error.message.replace(/^\[[A-Z_]+\] /, "");
	}
	return String(error);
}

/** `#rrggbbaa` for an RGBA colour. */
export function hexColor(color: {
	r: number;
	g: number;
	b: number;
	a: number;
}): string {
	return `#${[color.r, color.g, color.b, color.a]
		.map((value) => value.toString(16).padStart(2, "0"))
		.join("")}`;
}
