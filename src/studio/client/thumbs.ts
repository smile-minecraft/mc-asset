/// <reference lib="dom" />
/**
 * Lazy tree thumbnails. A row's thumbnail is only fetched once the row
 * scrolls into view, at most a few at a time, and decoded in the browser
 * with the same browser-safe SDK the viewers use (no extra server route).
 * Large files keep their type icon so a big pack never stalls the sidebar.
 */
import {
	decodePng,
	flattenCanvas,
	type PixelCanvas,
	parseGridFile,
	parseMcpx,
} from "../../sdk/browser.ts";
import type { AssetKind } from "./assets.ts";
import { getBytes, getText } from "./dom.ts";
import { thumbnailPixels } from "./view-math.ts";

/** Longest thumbnail side in source pixels (drawn at up to 2× in a 16 px box). */
const THUMB_MAX = 32;
/** Files above this size keep the type icon. */
const THUMB_BYTE_LIMIT = 512 * 1024;
const CONCURRENCY = 3;

type Thumb =
	| { readonly width: number; readonly height: number; rgba: Uint8Array }
	| "none";

export interface ThumbnailLoader {
	/** Fill `slot` with the file's thumbnail once it becomes visible. */
	observe(slot: HTMLElement, path: string, kind: AssetKind, size: number): void;
	/** Forget cached thumbnails (all when `paths` is empty). */
	invalidate(paths: readonly string[]): void;
	/** Stop watching slots that were removed from the page. */
	prune(): void;
}

function paint(slot: HTMLElement, thumb: Thumb): void {
	if (thumb === "none") return;
	const canvas = document.createElement("canvas");
	canvas.width = thumb.width;
	canvas.height = thumb.height;
	canvas.className = "thumb-img";
	const ctx = canvas.getContext("2d");
	if (ctx === null) return;
	const clamped = new Uint8ClampedArray(thumb.width * thumb.height * 4);
	clamped.set(thumb.rgba.subarray(0, clamped.length));
	ctx.putImageData(new ImageData(clamped, thumb.width, thumb.height), 0, 0);
	slot.replaceChildren(canvas);
	slot.classList.add("has-thumb");
}

async function decode(path: string, kind: AssetKind): Promise<PixelCanvas> {
	if (kind === "png") return decodePng(await getBytes(path)).canvas;
	const text = await getText(path);
	return kind === "grid" ? parseGridFile(text) : parseMcpx(text);
}

export function createThumbnailLoader(root: HTMLElement): ThumbnailLoader {
	const cache = new Map<string, Thumb>();
	const pending = new Map<HTMLElement, { path: string; kind: AssetKind }>();
	const queue: { slot: HTMLElement; path: string; kind: AssetKind }[] = [];
	let active = 0;

	const pump = (): void => {
		while (active < CONCURRENCY && queue.length > 0) {
			const job = queue.shift();
			if (job === undefined) break;
			if (!job.slot.isConnected) continue;
			const cached = cache.get(job.path);
			if (cached !== undefined) {
				paint(job.slot, cached);
				continue;
			}
			active += 1;
			decode(job.path, job.kind)
				.then((canvas) => {
					const small = thumbnailPixels(
						flattenCanvas(canvas),
						canvas.width,
						canvas.height,
						THUMB_MAX,
					);
					cache.set(job.path, small);
				})
				.catch(() => {
					cache.set(job.path, "none");
				})
				.finally(() => {
					active -= 1;
					const thumb = cache.get(job.path);
					if (thumb !== undefined && job.slot.isConnected)
						paint(job.slot, thumb);
					pump();
				});
		}
	};

	const observer =
		typeof IntersectionObserver === "undefined"
			? undefined
			: new IntersectionObserver(
					(entries) => {
						for (const entry of entries) {
							if (!entry.isIntersecting) continue;
							const slot = entry.target as HTMLElement;
							const job = pending.get(slot);
							observer?.unobserve(slot);
							pending.delete(slot);
							if (job !== undefined) queue.push({ slot, ...job });
						}
						pump();
					},
					{ root, rootMargin: "120px 0px" },
				);

	return {
		observe(slot, path, kind, size) {
			const cached = cache.get(path);
			if (cached !== undefined) {
				paint(slot, cached);
				return;
			}
			if (observer === undefined || size > THUMB_BYTE_LIMIT) return;
			pending.set(slot, { path, kind });
			observer.observe(slot);
		},
		invalidate(paths) {
			if (paths.length === 0) cache.clear();
			for (const path of paths) cache.delete(path);
		},
		prune() {
			for (const slot of [...pending.keys()]) {
				if (slot.isConnected) continue;
				observer?.unobserve(slot);
				pending.delete(slot);
			}
			for (let index = queue.length - 1; index >= 0; index -= 1) {
				if (queue[index]?.slot.isConnected !== true) queue.splice(index, 1);
			}
		},
	};
}
