/**
 * Pure canvas math for the studio stage: the zoom table, fit-to-view zoom,
 * zoom labels, the grid threshold, and nearest-neighbour thumbnails.
 * Zoom factors come from a fixed table (two exact binary fractions plus
 * integers), so no transcendental function is ever needed.
 */

/** Every zoom the stage can show. Fractions are exact in binary. */
export const ZOOM_STEPS = [
	0.25, 0.5, 1, 2, 3, 4, 5, 6, 8, 10, 12, 16, 20, 24, 32,
] as const;

export const MIN_ZOOM = ZOOM_STEPS[0];
export const MAX_ZOOM = ZOOM_STEPS[ZOOM_STEPS.length - 1] ?? 32;

/** The pixel grid is only drawn from this zoom up (cells of 6+ CSS px). */
export const GRID_MIN_ZOOM = 6;

/**
 * Largest table zoom at which a `width`×`height` picture fits in the room.
 * Integer zooms are tried first; a picture larger than the room falls back
 * to ½ or ¼, and never below the smallest step.
 */
export function fitZoom(
	width: number,
	height: number,
	roomWidth: number,
	roomHeight: number,
): number {
	const w = Math.max(1, width);
	const h = Math.max(1, height);
	const roomW = Math.max(1, roomWidth);
	const roomH = Math.max(1, roomHeight);
	const whole = Math.min(Math.floor(roomW / w), Math.floor(roomH / h));
	if (whole >= 1) return Math.min(MAX_ZOOM, whole);
	if (w <= roomW * 2 && h <= roomH * 2) return 0.5;
	return 0.25;
}

/** The next table step above (`direction` 1) or below (-1) `current`. */
export function stepZoom(current: number, direction: 1 | -1): number {
	if (direction > 0) {
		for (const step of ZOOM_STEPS) if (step > current) return step;
		return MAX_ZOOM;
	}
	for (let index = ZOOM_STEPS.length - 1; index >= 0; index -= 1) {
		const step = ZOOM_STEPS[index] ?? MIN_ZOOM;
		if (step < current) return step;
	}
	return MIN_ZOOM;
}

/** `4` → `4×`, `0.5` → `50%`. */
export function zoomLabel(zoom: number): string {
	if (zoom >= 1) return `${zoom}×`;
	return `${Math.round(zoom * 100)}%`;
}

/** The pixel a CSS offset inside a zoomed picture lands on, clamped. */
export function pixelAt(
	offsetX: number,
	offsetY: number,
	zoom: number,
	width: number,
	height: number,
): { x: number; y: number; inside: boolean } {
	const x = Math.floor(offsetX / zoom);
	const y = Math.floor(offsetY / zoom);
	return {
		x: Math.max(0, Math.min(width - 1, x)),
		y: Math.max(0, Math.min(height - 1, y)),
		inside: x >= 0 && y >= 0 && x < width && y < height,
	};
}

/** `#RRGGBBAA` for four channel bytes. */
export function rgbaHex(r: number, g: number, b: number, a: number): string {
	return `#${[r, g, b, a]
		.map((value) => value.toString(16).padStart(2, "0").toUpperCase())
		.join("")}`;
}

/**
 * Nearest-neighbour downscale so the longest side is at most `max`. Picks
 * source pixel `floor(dst * src / out)` with integer arithmetic only; a
 * picture already small enough is returned as-is.
 */
export function thumbnailPixels(
	rgba: Uint8Array,
	width: number,
	height: number,
	max: number,
): { width: number; height: number; rgba: Uint8Array } {
	const longest = Math.max(width, height);
	if (longest <= max || width === 0 || height === 0) {
		return { width, height, rgba };
	}
	const outW = Math.max(1, Math.floor((width * max) / longest));
	const outH = Math.max(1, Math.floor((height * max) / longest));
	const out = new Uint8Array(outW * outH * 4);
	for (let y = 0; y < outH; y += 1) {
		const sy = Math.floor((y * height) / outH);
		for (let x = 0; x < outW; x += 1) {
			const sx = Math.floor((x * width) / outW);
			const from = (sy * width + sx) * 4;
			const to = (y * outW + x) * 4;
			out[to] = rgba[from] ?? 0;
			out[to + 1] = rgba[from + 1] ?? 0;
			out[to + 2] = rgba[from + 2] ?? 0;
			out[to + 3] = rgba[from + 3] ?? 0;
		}
	}
	return { width: outW, height: outH, rgba: out };
}
