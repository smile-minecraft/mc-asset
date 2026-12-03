/**
 * Numbered frame sequences (`anim/frame-1.grid` … `frame-4.grid`): sibling
 * detection, playback speeds, and the onion-skin composite. Pure functions,
 * integer-only, so both test runtimes cover them without a DOM.
 */

/** A name ending in `-N` / `_N` before a `.grid`, `.mcpx`, or `.png` extension. */
const FRAME_NAME = /^(.*[-_])(\d+)\.(grid|mcpx|png)$/i;

export interface FrameSequence {
	/** Root-relative frame paths in playback order (consecutive numbers). */
	readonly frames: readonly string[];
	/** Position of the opened file in `frames`. */
	readonly index: number;
}

/**
 * The run of consecutively numbered siblings around `path`: same folder,
 * same prefix, same extension. Undefined when the name carries no frame
 * number or no neighbouring number exists, so a lone file shows no controls.
 */
export function frameSequence(
	path: string,
	files: Iterable<string>,
): FrameSequence | undefined {
	const slash = path.lastIndexOf("/");
	const dir = path.slice(0, slash + 1);
	const own = FRAME_NAME.exec(path.slice(slash + 1));
	if (own === null) return undefined;
	const prefix = own[1] ?? "";
	const digits = own[2] ?? "";
	const ext = (own[3] ?? "").toLowerCase();
	const current = Number(digits);
	const byNumber = new Map<number, { file: string; width: number }>();
	for (const file of files) {
		if (!file.startsWith(dir)) continue;
		const name = file.slice(dir.length);
		if (name.includes("/")) continue;
		const match = FRAME_NAME.exec(name);
		if (
			match === null ||
			match[1] !== prefix ||
			(match[3] ?? "").toLowerCase() !== ext
		)
			continue;
		const width = (match[2] ?? "").length;
		const number = Number(match[2]);
		const known = byNumber.get(number);
		// `frame-1` and `frame-01` both say 1: keep the one spelled as wide
		// as the opened file, else the first in byte order.
		const better =
			known === undefined ||
			(width === digits.length) !== (known.width === digits.length)
				? known === undefined || width === digits.length
				: file < known.file;
		if (better) byNumber.set(number, { file, width });
	}
	byNumber.set(current, { file: path, width: digits.length });
	let low = current;
	while (byNumber.has(low - 1)) low -= 1;
	let high = current;
	while (byNumber.has(high + 1)) high += 1;
	if (high === low) return undefined;
	const frames: string[] = [];
	for (let number = low; number <= high; number += 1) {
		frames.push(byNumber.get(number)?.file ?? "");
	}
	return { frames, index: current - low };
}

/** Playback speeds offered for a sequence, in frames per second. */
export const SEQUENCE_SPEEDS: readonly number[] = [1, 2, 4, 8, 12, 20];
export const DEFAULT_SEQUENCE_FPS = 8;

/** Whole milliseconds between frames at `fps` (rounded down). */
export function frameIntervalMs(fps: number): number {
	if (!Number.isInteger(fps) || fps < 1) return 1000;
	return Math.floor(1000 / fps);
}

/** Step `position` by `delta` around a loop of `count` frames. */
export function stepFrame(position: number, delta: number, count: number) {
	if (count <= 0) return 0;
	return (((position + delta) % count) + count) % count;
}

/** Copy `rgba` (`width`×`height`) into the top-left of a larger transparent frame. */
export function padFrame(
	rgba: Uint8Array,
	width: number,
	height: number,
	outWidth: number,
	outHeight: number,
): Uint8Array {
	if (width === outWidth && height === outHeight) return rgba;
	const out = new Uint8Array(outWidth * outHeight * 4);
	const rows = Math.min(height, outHeight);
	const span = Math.min(width, outWidth) * 4;
	for (let y = 0; y < rows; y += 1) {
		out.set(
			rgba.subarray(y * width * 4, y * width * 4 + span),
			y * outWidth * 4,
		);
	}
	return out;
}

/** Ghost alpha is the previous frame's alpha divided by this (integer shift). */
export const ONION_ALPHA_SHIFT = 2;

/**
 * Onion skin: the previous frame as a faint ghost (alpha / 4) with the
 * current frame composited over it (straight-alpha source-over, rounded
 * integer division). Where the current frame is opaque it wins unchanged.
 */
export function onionComposite(
	current: Uint8Array,
	previous: Uint8Array,
): Uint8Array {
	const out = new Uint8Array(current.length);
	for (let index = 0; index < current.length; index += 4) {
		const ca = current[index + 3] ?? 0;
		const ga = (previous[index + 3] ?? 0) >> ONION_ALPHA_SHIFT;
		if (ca === 255 || ga === 0) {
			out[index] = current[index] ?? 0;
			out[index + 1] = current[index + 1] ?? 0;
			out[index + 2] = current[index + 2] ?? 0;
			out[index + 3] = ca;
			continue;
		}
		const under = ga * (255 - ca);
		const alpha255 = ca * 255 + under;
		const outA = Math.floor((alpha255 + 127) / 255);
		for (let channel = 0; channel < 3; channel += 1) {
			const value =
				(current[index + channel] ?? 0) * ca * 255 +
				(previous[index + channel] ?? 0) * under;
			out[index + channel] = Math.floor((value + (alpha255 >> 1)) / alpha255);
		}
		out[index + 3] = outA;
	}
	return out;
}
