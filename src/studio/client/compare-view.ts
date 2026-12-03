/**
 * Side-by-side and diff-overlay comparison of two assets. The numbers and
 * the changed-pixel mask come straight from the `compare` engine
 * (`src/analyze/compare.ts`, browser-safe: it only touches the core canvas
 * and the PNG codec), so the studio shows what `mc-asset compare` reports.
 */
import {
	type CompareReport,
	comparePngCanvases,
} from "../../analyze/compare.ts";
import { flattenCanvas, type PixelCanvas } from "../../sdk/browser.ts";

/** The engine only draws a diff image up to this longest edge (scale 1). */
export const COMPARE_DIFF_EDGE_LIMIT = 1024;

export interface AssetComparison {
	readonly report: CompareReport;
	/**
	 * The engine's diff image at scale 1 (magenta: visible change, cyan:
	 * raw-only change, transparent: unchanged), or undefined when the picture
	 * is larger than the diff-image limit.
	 */
	readonly diff: Uint8Array | undefined;
	/** The second asset dimmed, with the diff colours drawn on top. */
	readonly overlay: Uint8Array | undefined;
}

/** Alpha of unchanged pixels in the overlay is divided by this (integer shift). */
export const OVERLAY_DIM_SHIFT = 2;

/**
 * Compare `before` with `after` through the engine. Throws the engine's
 * `INVALID_ARGUMENT` when the sizes differ.
 */
export function compareAssets(
	before: PixelCanvas,
	after: PixelCanvas,
): AssetComparison {
	const withImage =
		Math.max(before.width, before.height) <= COMPARE_DIFF_EDGE_LIMIT;
	const result = comparePngCanvases(before, after, withImage, 1);
	if (result.image === undefined) {
		return { report: result.report, diff: undefined, overlay: undefined };
	}
	const diff = flattenCanvas(result.image);
	return {
		report: result.report,
		diff,
		overlay: diffOverlay(flattenCanvas(after), diff),
	};
}

/** Dim `base` and paint every non-transparent diff pixel over it unchanged. */
export function diffOverlay(base: Uint8Array, diff: Uint8Array): Uint8Array {
	const out = new Uint8Array(base.length);
	for (let index = 0; index < base.length; index += 4) {
		if ((diff[index + 3] ?? 0) !== 0) {
			out[index] = diff[index] ?? 0;
			out[index + 1] = diff[index + 1] ?? 0;
			out[index + 2] = diff[index + 2] ?? 0;
			out[index + 3] = diff[index + 3] ?? 0;
			continue;
		}
		out[index] = base[index] ?? 0;
		out[index + 1] = base[index + 1] ?? 0;
		out[index + 2] = base[index + 2] ?? 0;
		out[index + 3] = (base[index + 3] ?? 0) >> OVERLAY_DIM_SHIFT;
	}
	return out;
}

/** Inspector rows for a compare report, in the engine's field order. */
export function compareRows(report: CompareReport): [string, string][] {
	const bounds = (value: CompareReport["rawBounds"]): string =>
		value === null
			? "none"
			: `x${value.x} y${value.y} ${value.width}×${value.height}`;
	return [
		["size", `${report.width}×${report.height}`],
		["totalPixels", String(report.totalPixels)],
		["rawChangedPixels", String(report.rawChangedPixels)],
		["visibleChangedPixels", String(report.visibleChangedPixels)],
		["rawBounds", bounds(report.rawBounds)],
		["visibleBounds", bounds(report.visibleBounds)],
	];
}

const COMPARABLE = /\.(png|grid|mcpx)$/i;

/** Files the compare picker offers: every other PNG / `.grid` / `.mcpx`. */
export function compareCandidates(
	path: string,
	files: Iterable<string>,
): string[] {
	const out: string[] = [];
	for (const file of files) {
		if (file !== path && COMPARABLE.test(file)) out.push(file);
	}
	return out.sort();
}

const PAIRS: readonly [string, string][] = [
	["before", "after"],
	["old", "new"],
	["original", "edited"],
];

/**
 * A likely partner for `path`: the same name with `before`↔`after` (or
 * `old`↔`new`, `original`↔`edited`) swapped, when that file exists.
 */
export function comparePartner(
	path: string,
	files: ReadonlySet<string>,
): string | undefined {
	const slash = path.lastIndexOf("/");
	const dir = path.slice(0, slash + 1);
	const name = path.slice(slash + 1);
	for (const [a, b] of PAIRS) {
		for (const [from, to] of [
			[a, b],
			[b, a],
		] as const) {
			const pattern = new RegExp(`(^|[-_.])${from}(?=[-_.])`, "i");
			if (!pattern.test(name)) continue;
			const candidate = `${dir}${name.replace(pattern, `$1${to}`)}`;
			if (candidate !== path && files.has(candidate)) return candidate;
		}
	}
	return undefined;
}
