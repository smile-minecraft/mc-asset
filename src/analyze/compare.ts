import { addLayer, createCanvas, replaceLayerPixels } from "../core/canvas.ts";
import { McAssetError } from "../core/errors.ts";
import type { PixelCanvas } from "../core/types.ts";
import { flattenCanvas } from "../io/png.ts";

export interface CompareBounds {
	x: number;
	y: number;
	width: number;
	height: number;
}
export interface CompareReport {
	width: number;
	height: number;
	totalPixels: number;
	rawChangedPixels: number;
	visibleChangedPixels: number;
	rawBounds: CompareBounds | null;
	visibleBounds: CompareBounds | null;
}
export interface CompareResult {
	report: CompareReport;
	image?: PixelCanvas;
}

function getCompositeBuffer(canvas: PixelCanvas): Uint8Array {
	if (canvas.layers.length === 1) {
		const single = canvas.layers[0];
		if (single?.visible && single.opacity >= 1) {
			return single.pixels;
		}
	}
	return flattenCanvas(canvas);
}

/** Reference-mode silhouette metrics over the aligned common grid. */
export interface ReferenceSilhouetteReport {
	mode: "reference";
	/** Aligned grid size (the candidate size). */
	width: number;
	height: number;
	/** Original reference size before alignment. */
	referenceWidth: number;
	referenceHeight: number;
	/** Original candidate size before alignment. */
	candidateWidth: number;
	candidateHeight: number;
	totalPixels: number;
	/** Pixels opaque in both silhouettes. */
	intersectionPixels: number;
	/** Pixels opaque in either silhouette. */
	unionPixels: number;
	/** Pixels opaque only in the reference silhouette. */
	referenceOnlyPixels: number;
	/** Pixels opaque only in the candidate silhouette. */
	candidateOnlyPixels: number;
	/** IoU in permille: floor(intersection * 1000 / union); 0 when union is 0. */
	silhouetteIouPermille: number;
}

export interface ReferenceCompareOptions {
	/** Visual output: "none", "overlay", "side-by-side", or "diff" (alias of overlay). */
	image?: "none" | "overlay" | "side-by-side" | "diff" | undefined;
	/** Nearest-neighbor scale for the visual output (1..16). */
	scale?: number | undefined;
	/** Reference background key: "auto" or #RRGGBB; omitted keeps alpha as-is. */
	backgroundKey?: string | undefined;
	/** Chebyshev tolerance for the reference key (0..64, default 16). */
	backgroundKeyTolerance?: string | number | undefined;
}

export interface ReferenceCompareResult {
	report: ReferenceSilhouetteReport;
	image?: PixelCanvas;
}

/** Inclusive upper bound for the reference key tolerance. */
export const COMPARE_REFERENCE_MAX_KEY_TOLERANCE = 64;

function absDiff(a: number, b: number): number {
	return a > b ? a - b : b - a;
}

function chebyshevDistance(
	ar: number,
	ag: number,
	ab: number,
	br: number,
	bg: number,
	bb: number,
): number {
	const dr = absDiff(ar, br);
	const dg = absDiff(ag, bg);
	const db = absDiff(ab, bb);
	let max = dr;
	if (dg > max) {
		max = dg;
	}
	if (db > max) {
		max = db;
	}
	return max;
}

function parseReferenceKeyTolerance(raw: string | number | undefined): number {
	if (raw === undefined) {
		return 16;
	}
	let value: number;
	if (typeof raw === "number") {
		value = raw;
	} else if (/^[0-9]+$/.test(raw)) {
		value = Number(raw);
	} else {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			`--background-key-tolerance must be an integer from 0 to ${COMPARE_REFERENCE_MAX_KEY_TOLERANCE}, got "${raw}".`,
			{ keyTolerance: raw },
		);
	}
	if (
		!Number.isInteger(value) ||
		value < 0 ||
		value > COMPARE_REFERENCE_MAX_KEY_TOLERANCE
	) {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			`--background-key-tolerance must be an integer from 0 to ${COMPARE_REFERENCE_MAX_KEY_TOLERANCE}, got "${String(raw)}".`,
			{ keyTolerance: raw },
		);
	}
	return value;
}

function parseReferenceBackgroundKey(raw: string): {
	r: number;
	g: number;
	b: number;
} {
	const match = /^#([0-9a-fA-F]{6})$/.exec(raw);
	const digits = match?.[1];
	if (digits === undefined) {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			`--background-key must be "auto" or #RRGGBB, got "${raw}".`,
			{ backgroundKey: raw },
		);
	}
	return {
		r: Number.parseInt(digits.slice(0, 2), 16),
		g: Number.parseInt(digits.slice(2, 4), 16),
		b: Number.parseInt(digits.slice(4, 6), 16),
	};
}

/**
 * Build the reference silhouette at the aligned grid. Without a key the
 * flattened alpha decides. With a key, edge-connected pixels within the
 * Chebyshev tolerance of the key color are background: the key is the
 * named color, or the per-channel median of the opaque outer ring for
 * "auto" (lower middle on even counts).
 */
function referenceSilhouette(
	canvas: PixelCanvas,
	width: number,
	height: number,
	backgroundKey: string | undefined,
	tolerance: number,
): Uint8Array {
	const flat = flattenCanvas(canvas);
	const silhouette = new Uint8Array(width * height);
	const sample = (index: number): number => {
		const sx = Math.floor(((index % width) * canvas.width) / width);
		const sy = Math.floor((Math.floor(index / width) * canvas.height) / height);
		return (sy * canvas.width + sx) * 4;
	};
	if (backgroundKey === undefined) {
		for (let i = 0; i < width * height; i += 1) {
			if ((flat[sample(i) + 3] as number) > 0) {
				silhouette[i] = 1;
			}
		}
		return silhouette;
	}
	let key: { r: number; g: number; b: number } | undefined;
	if (backgroundKey === "auto") {
		const reds: number[] = [];
		const greens: number[] = [];
		const blues: number[] = [];
		const pushRing = (index: number) => {
			const offset = index * 4;
			if ((flat[offset + 3] as number) === 255) {
				reds.push(flat[offset] as number);
				greens.push(flat[offset + 1] as number);
				blues.push(flat[offset + 2] as number);
			}
		};
		for (let x = 0; x < canvas.width; x += 1) {
			pushRing(x);
			pushRing((canvas.height - 1) * canvas.width + x);
		}
		for (let y = 1; y < canvas.height - 1; y += 1) {
			pushRing(y * canvas.width);
			pushRing(y * canvas.width + (canvas.width - 1));
		}
		const median = (values: number[]): number => {
			values.sort((a, b) => a - b);
			return values[(values.length - 1) >> 1] as number;
		};
		if (reds.length !== 0) {
			key = { r: median(reds), g: median(greens), b: median(blues) };
		}
	} else {
		key = parseReferenceBackgroundKey(backgroundKey);
	}
	if (key === undefined) {
		for (let i = 0; i < width * height; i += 1) {
			if ((flat[sample(i) + 3] as number) > 0) {
				silhouette[i] = 1;
			}
		}
		return silhouette;
	}
	// Flood-fill the keyed background on the source grid from its edges.
	const srcW = canvas.width;
	const srcH = canvas.height;
	const background = new Uint8Array(srcW * srcH);
	const visited = new Uint8Array(srcW * srcH);
	const stack: number[] = [];
	const seed = (index: number) => {
		if (visited[index] === 1) {
			return;
		}
		visited[index] = 1;
		const offset = index * 4;
		if (
			chebyshevDistance(
				flat[offset] as number,
				flat[offset + 1] as number,
				flat[offset + 2] as number,
				key.r,
				key.g,
				key.b,
			) <= tolerance
		) {
			stack.push(index);
		}
	};
	for (let x = 0; x < srcW; x += 1) {
		seed(x);
		seed((srcH - 1) * srcW + x);
	}
	for (let y = 0; y < srcH; y += 1) {
		seed(y * srcW);
		seed(y * srcW + (srcW - 1));
	}
	while (stack.length > 0) {
		const index = stack.pop() as number;
		background[index] = 1;
		const x = index % srcW;
		const y = Math.floor(index / srcW);
		const visit = (next: number) => {
			if (visited[next] === 1) {
				return;
			}
			visited[next] = 1;
			const offset = next * 4;
			if (
				chebyshevDistance(
					flat[offset] as number,
					flat[offset + 1] as number,
					flat[offset + 2] as number,
					key.r,
					key.g,
					key.b,
				) <= tolerance
			) {
				stack.push(next);
			}
		};
		if (x > 0) {
			visit(index - 1);
		}
		if (x < srcW - 1) {
			visit(index + 1);
		}
		if (y > 0) {
			visit(index - srcW);
		}
		if (y < srcH - 1) {
			visit(index + srcW);
		}
	}
	for (let i = 0; i < width * height; i += 1) {
		const offset = sample(i);
		const srcIndex = Math.floor(offset / 4);
		if (
			(flat[offset + 3] as number) > 0 &&
			(background[srcIndex] as number) === 0
		) {
			silhouette[i] = 1;
		}
	}
	return silhouette;
}

function candidateSilhouette(
	canvas: PixelCanvas,
	width: number,
	height: number,
): Uint8Array {
	const flat = flattenCanvas(canvas);
	const silhouette = new Uint8Array(width * height);
	for (let y = 0; y < height; y += 1) {
		const sy = Math.floor((y * canvas.height) / height);
		for (let x = 0; x < width; x += 1) {
			const sx = Math.floor((x * canvas.width) / width);
			if ((flat[(sy * canvas.width + sx) * 4 + 3] as number) > 0) {
				silhouette[y * width + x] = 1;
			}
		}
	}
	return silhouette;
}

function alignedPixels(
	canvas: PixelCanvas,
	width: number,
	height: number,
): Uint8Array {
	const flat = flattenCanvas(canvas);
	const out = new Uint8Array(width * height * 4);
	for (let y = 0; y < height; y += 1) {
		const sy = Math.floor((y * canvas.height) / height);
		for (let x = 0; x < width; x += 1) {
			const sx = Math.floor((x * canvas.width) / width);
			const from = (sy * canvas.width + sx) * 4;
			const to = (y * width + x) * 4;
			out[to] = flat[from] as number;
			out[to + 1] = flat[from + 1] as number;
			out[to + 2] = flat[from + 2] as number;
			out[to + 3] = flat[from + 3] as number;
		}
	}
	return out;
}

function makePixelCanvas(
	width: number,
	height: number,
	pixels: Uint8Array,
): PixelCanvas {
	const canvas = createCanvas(width, height);
	const layer = addLayer(canvas, { id: "base" });
	replaceLayerPixels(canvas, layer.id, pixels);
	return canvas;
}

/**
 * Reference-mode comparison: align the reference onto the candidate grid
 * with integer nearest-neighbor sampling, then score the opaque
 * silhouettes. An optional background key removes a flat reference
 * backdrop before the silhouette is taken. The visual output is either
 * an overlay (intersection white, reference-only red, candidate-only
 * blue) or a side-by-side pair (reference left, candidate right).
 */
export function compareReferenceCanvases(
	reference: PixelCanvas,
	candidate: PixelCanvas,
	options: ReferenceCompareOptions = {},
): ReferenceCompareResult {
	const imageMode = options.image ?? "none";
	if (
		imageMode !== "none" &&
		imageMode !== "overlay" &&
		imageMode !== "side-by-side" &&
		imageMode !== "diff"
	) {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			"image must be none, overlay, side-by-side, or diff.",
		);
	}
	const scale = options.scale ?? 1;
	if (!Number.isInteger(scale) || scale < 1 || scale > 16) {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			"scale must be an integer from 1 to 16.",
		);
	}
	const tolerance = parseReferenceKeyTolerance(options.backgroundKeyTolerance);
	if (options.backgroundKey !== undefined && options.backgroundKey !== "auto") {
		parseReferenceBackgroundKey(options.backgroundKey);
	}
	const width = candidate.width;
	const height = candidate.height;
	if (
		imageMode !== "none" &&
		Math.max(width, height) * scale > 1024 &&
		imageMode !== "side-by-side"
	) {
		throw new McAssetError(
			"RESOURCE_LIMIT_EXCEEDED",
			"Reference image longest edge must not exceed 1024 pixels.",
		);
	}
	if (imageMode === "side-by-side" && (width * 2 + 1) * scale > 1024) {
		throw new McAssetError(
			"RESOURCE_LIMIT_EXCEEDED",
			"Reference image longest edge must not exceed 1024 pixels.",
		);
	}
	const refSilhouette = referenceSilhouette(
		reference,
		width,
		height,
		options.backgroundKey,
		tolerance,
	);
	const candSilhouette = candidateSilhouette(candidate, width, height);
	let intersection = 0;
	let union = 0;
	let referenceOnly = 0;
	let candidateOnly = 0;
	for (let i = 0; i < width * height; i += 1) {
		const inRef = (refSilhouette[i] as number) === 1;
		const inCand = (candSilhouette[i] as number) === 1;
		if (inRef && inCand) {
			intersection += 1;
		}
		if (inRef || inCand) {
			union += 1;
		}
		if (inRef && !inCand) {
			referenceOnly += 1;
		}
		if (inCand && !inRef) {
			candidateOnly += 1;
		}
	}
	const report: ReferenceSilhouetteReport = {
		mode: "reference",
		width,
		height,
		referenceWidth: reference.width,
		referenceHeight: reference.height,
		candidateWidth: candidate.width,
		candidateHeight: candidate.height,
		totalPixels: width * height,
		intersectionPixels: intersection,
		unionPixels: union,
		referenceOnlyPixels: referenceOnly,
		candidateOnlyPixels: candidateOnly,
		silhouetteIouPermille:
			union === 0 ? 0 : Math.floor((intersection * 1000) / union),
	};
	if (imageMode === "none") {
		return { report };
	}
	if (imageMode === "side-by-side") {
		const left = alignedPixels(reference, width, height);
		const right = alignedPixels(candidate, width, height);
		const outWidth = (width * 2 + 1) * scale;
		const outHeight = height * scale;
		const out = new Uint8Array(outWidth * outHeight * 4);
		for (let y = 0; y < outHeight; y += 1) {
			const gy = Math.floor(y / scale);
			for (let x = 0; x < outWidth; x += 1) {
				const gx = Math.floor(x / scale);
				const to = (y * outWidth + x) * 4;
				if (gx === width) {
					continue;
				}
				const from =
					gx < width
						? (gy * width + gx) * 4
						: (gy * width + (gx - width - 1)) * 4;
				const src = gx < width ? left : right;
				out[to] = src[from] as number;
				out[to + 1] = src[from + 1] as number;
				out[to + 2] = src[from + 2] as number;
				out[to + 3] = src[from + 3] as number;
			}
		}
		return { report, image: makePixelCanvas(outWidth, outHeight, out) };
	}
	// overlay (also the "diff" alias)
	const outWidth = width * scale;
	const outHeight = height * scale;
	const out = new Uint8Array(outWidth * outHeight * 4);
	for (let y = 0; y < outHeight; y += 1) {
		const gy = Math.floor(y / scale);
		for (let x = 0; x < outWidth; x += 1) {
			const gx = Math.floor(x / scale);
			const index = gy * width + gx;
			const to = (y * outWidth + x) * 4;
			const inRef = (refSilhouette[index] as number) === 1;
			const inCand = (candSilhouette[index] as number) === 1;
			if (inRef && inCand) {
				out[to] = 255;
				out[to + 1] = 255;
				out[to + 2] = 255;
				out[to + 3] = 255;
			} else if (inRef) {
				out[to] = 255;
				out[to + 1] = 0;
				out[to + 2] = 0;
				out[to + 3] = 255;
			} else if (inCand) {
				out[to] = 0;
				out[to + 1] = 0;
				out[to + 2] = 255;
				out[to + 3] = 255;
			}
		}
	}
	return { report, image: makePixelCanvas(outWidth, outHeight, out) };
}

export function comparePngCanvases(
	before: PixelCanvas,
	after: PixelCanvas,
	image = false,
	scale = 1,
): CompareResult {
	if (!Number.isInteger(scale) || scale < 1 || scale > 16) {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			"scale must be an integer from 1 to 16.",
		);
	}
	if (before.width !== after.width || before.height !== after.height) {
		throw new McAssetError("INVALID_ARGUMENT", "PNG dimensions must match.");
	}
	if (image && Math.max(before.width, before.height) * scale > 1024) {
		throw new McAssetError(
			"RESOURCE_LIMIT_EXCEEDED",
			"Diff image longest edge must not exceed 1024 pixels.",
		);
	}

	const width = before.width;
	const height = before.height;
	const totalPixels = width * height;

	const beforeRaw = getCompositeBuffer(before);
	const afterRaw = getCompositeBuffer(after);

	const beforeFlat = flattenCanvas(before);
	const afterFlat = flattenCanvas(after);

	let rawChangedPixels = 0;
	let visibleChangedPixels = 0;

	let rawMinX = width;
	let rawMaxX = -1;
	let rawMinY = height;
	let rawMaxY = -1;

	let visMinX = width;
	let visMaxX = -1;
	let visMinY = height;
	let visMaxY = -1;

	// 0: unchanged, 1: raw-only, 2: visible
	const diffStatus = image ? new Uint8Array(totalPixels) : null;

	for (let y = 0; y < height; y += 1) {
		for (let x = 0; x < width; x += 1) {
			const idx = y * width + x;
			const offset = idx * 4;

			const br = beforeRaw[offset] as number;
			const bg = beforeRaw[offset + 1] as number;
			const bb = beforeRaw[offset + 2] as number;
			const ba = beforeRaw[offset + 3] as number;

			const ar = afterRaw[offset] as number;
			const ag = afterRaw[offset + 1] as number;
			const ab = afterRaw[offset + 2] as number;
			const aa = afterRaw[offset + 3] as number;

			const rawDifferent = br !== ar || bg !== ag || bb !== ab || ba !== aa;

			const vba = beforeFlat[offset + 3] as number;
			const vaa = afterFlat[offset + 3] as number;

			let visibleDifferent = false;
			if (vba === 0 && vaa === 0) {
				visibleDifferent = false;
			} else {
				const vbr = beforeFlat[offset] as number;
				const vbg = beforeFlat[offset + 1] as number;
				const vbb = beforeFlat[offset + 2] as number;

				const varColor = afterFlat[offset] as number;
				const vagColor = afterFlat[offset + 1] as number;
				const vabColor = afterFlat[offset + 2] as number;

				visibleDifferent =
					vbr !== varColor ||
					vbg !== vagColor ||
					vbb !== vabColor ||
					vba !== vaa;
			}

			if (rawDifferent) {
				rawChangedPixels += 1;
				if (x < rawMinX) rawMinX = x;
				if (x > rawMaxX) rawMaxX = x;
				if (y < rawMinY) rawMinY = y;
				if (y > rawMaxY) rawMaxY = y;
			}

			if (visibleDifferent) {
				visibleChangedPixels += 1;
				if (x < visMinX) visMinX = x;
				if (x > visMaxX) visMaxX = x;
				if (y < visMinY) visMinY = y;
				if (y > visMaxY) visMaxY = y;
			}

			if (diffStatus !== null) {
				if (visibleDifferent) {
					diffStatus[idx] = 2;
				} else if (rawDifferent) {
					diffStatus[idx] = 1;
				}
			}
		}
	}

	const rawBounds: CompareBounds | null =
		rawChangedPixels > 0
			? {
					x: rawMinX,
					y: rawMinY,
					width: rawMaxX - rawMinX + 1,
					height: rawMaxY - rawMinY + 1,
				}
			: null;

	const visibleBounds: CompareBounds | null =
		visibleChangedPixels > 0
			? {
					x: visMinX,
					y: visMinY,
					width: visMaxX - visMinX + 1,
					height: visMaxY - visMinY + 1,
				}
			: null;

	let diffImage: PixelCanvas | undefined;
	if (image && diffStatus !== null) {
		const outWidth = width * scale;
		const outHeight = height * scale;
		const outPixels = new Uint8Array(outWidth * outHeight * 4);

		for (let outY = 0; outY < outHeight; outY += 1) {
			const srcY = (outY - (outY % scale)) / scale;
			for (let outX = 0; outX < outWidth; outX += 1) {
				const srcX = (outX - (outX % scale)) / scale;
				const status = diffStatus[srcY * width + srcX] as number;
				const outOffset = (outY * outWidth + outX) * 4;

				if (status === 2) {
					// visible change: magenta (255, 0, 255, 255)
					outPixels[outOffset] = 255;
					outPixels[outOffset + 1] = 0;
					outPixels[outOffset + 2] = 255;
					outPixels[outOffset + 3] = 255;
				} else if (status === 1) {
					// raw-only change: cyan (0, 255, 255, 255)
					outPixels[outOffset] = 0;
					outPixels[outOffset + 1] = 255;
					outPixels[outOffset + 2] = 255;
					outPixels[outOffset + 3] = 255;
				}
				// unchanged: 0, 0, 0, 0
			}
		}

		diffImage = createCanvas(outWidth, outHeight);
		const layer = addLayer(diffImage, { id: "base" });
		replaceLayerPixels(diffImage, layer.id, outPixels);
	}

	return {
		report: {
			width,
			height,
			totalPixels,
			rawChangedPixels,
			visibleChangedPixels,
			rawBounds,
			visibleBounds,
		},
		...(diffImage !== undefined ? { image: diffImage } : {}),
	};
}
