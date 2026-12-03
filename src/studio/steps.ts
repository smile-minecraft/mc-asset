/**
 * Edit steps shared by the studio server (which writes files) and the
 * browser client (which previews staged edits). Every pixel change is a
 * standard batch operation run by the core engine; a palette recolor is
 * expanded into `fillRect` operations selected by the old colour, then the
 * palette entry keeps its symbol and role with the new colour. This module
 * is browser-safe: no filesystem, path, or process imports.
 */

import { parseOperationsJson } from "../cli/operations-json.ts";
import { applyOperations, type BatchReport } from "../core/batch.ts";
import { McAssetError } from "../core/errors.ts";
import { parseFillColor } from "../core/layers.ts";
import type { PixelCanvas, RGBA } from "../core/types.ts";

export type EditStep =
	| { readonly operations: readonly unknown[] }
	| { readonly palette: { readonly id: string; readonly color: string } };

/** Upper bounds so a single request cannot stall the engine. */
export const MAX_EDIT_STEPS = 2048;
export const MAX_STEP_OPERATIONS = 4096;

function invalid(message: string, details?: Record<string, unknown>): never {
	throw new McAssetError("INVALID_ARGUMENT", message, details);
}

/** Validate untrusted JSON into edit steps (shape only; the engine validates operations). */
export function parseEditSteps(value: unknown): EditStep[] {
	if (!Array.isArray(value)) invalid("steps must be an array.");
	if (value.length > MAX_EDIT_STEPS) {
		invalid(`At most ${MAX_EDIT_STEPS} steps per write.`);
	}
	return value.map((step, index): EditStep => {
		if (typeof step !== "object" || step === null) {
			invalid(`steps[${index}] must be an object.`);
		}
		const record = step as Record<string, unknown>;
		const keys = Object.keys(record);
		if (keys.length === 1 && Array.isArray(record.operations)) {
			if (record.operations.length > MAX_STEP_OPERATIONS) {
				invalid(`steps[${index}] has too many operations.`);
			}
			return { operations: record.operations };
		}
		const palette = record.palette as Record<string, unknown> | undefined;
		if (
			keys.length === 1 &&
			typeof palette === "object" &&
			palette !== null &&
			typeof palette.id === "string" &&
			typeof palette.color === "string" &&
			Object.keys(palette).length === 2
		) {
			return { palette: { id: palette.id, color: palette.color } };
		}
		return invalid(
			`steps[${index}] must be {"operations": [...]} or {"palette": {"id", "color"}}.`,
		);
	});
}

function sameColor(a: RGBA, b: RGBA): boolean {
	return a.r === b.r && a.g === b.g && a.b === b.b && a.a === b.a;
}

function layerHasColor(pixels: Uint8Array, color: RGBA): boolean {
	for (let index = 0; index < pixels.length; index += 4) {
		if (
			pixels[index] === color.r &&
			pixels[index + 1] === color.g &&
			pixels[index + 2] === color.b &&
			pixels[index + 3] === color.a
		) {
			return true;
		}
	}
	return false;
}

function hex(color: RGBA): string {
	return `#${[color.r, color.g, color.b, color.a]
		.map((value) => value.toString(16).padStart(2, "0"))
		.join("")
		.toUpperCase()}`;
}

/**
 * The batch operations a palette recolor stands for: one selection-clipped
 * `fillRect` per layer that holds the old colour.
 */
export function paletteRecolorOperations(
	canvas: PixelCanvas,
	id: string,
	colorText: string,
): { operations: unknown[]; from: RGBA; to: RGBA } {
	const entries = canvas.palette?.entries ?? [];
	const entry = entries.find((candidate) => candidate.id === id);
	if (entry === undefined) {
		invalid(`Unknown palette entry: ${id}.`, { id });
	}
	const to = parseFillColor(colorText);
	if (entry.color.a === 0 || to.a === 0) {
		invalid(
			"The transparent entry cannot be recolored, and no entry can become transparent.",
			{ id },
		);
	}
	if (
		entries.some(
			(candidate) => candidate.id !== id && sameColor(candidate.color, to),
		)
	) {
		invalid(`Another palette entry already uses ${hex(to)}.`, { id });
	}
	const from = { ...entry.color };
	const operations: unknown[] = [];
	for (const layer of canvas.layers) {
		if (!layerHasColor(layer.pixels, from)) continue;
		operations.push({
			type: "fillRect",
			layerId: layer.id,
			selection: `color:${layer.id}:${from.r},${from.g},${from.b},${from.a}`,
			color: hex(to),
		});
	}
	return { operations, from, to };
}

export interface StepReport {
	readonly operations: number;
	readonly batches: BatchReport[];
}

/**
 * Apply steps in order to `canvas` (mutated). Each step runs as one atomic
 * core batch; the first failing step throws and the caller discards the
 * canvas, so a write either applies every step or none.
 */
export function applyEditSteps(
	canvas: PixelCanvas,
	steps: readonly EditStep[],
): StepReport {
	const batches: BatchReport[] = [];
	let count = 0;
	for (const step of steps) {
		const defaultLayerId =
			canvas.layers.length === 1
				? (canvas.layers[0] as { id: string }).id
				: undefined;
		if ("operations" in step) {
			const operations = parseOperationsJson(
				JSON.stringify(step.operations),
				defaultLayerId,
			);
			batches.push(applyOperations(canvas, operations));
			count += operations.length;
			continue;
		}
		const recolor = paletteRecolorOperations(
			canvas,
			step.palette.id,
			step.palette.color,
		);
		if (recolor.operations.length > 0) {
			const operations = parseOperationsJson(
				JSON.stringify(recolor.operations),
				defaultLayerId,
			);
			batches.push(applyOperations(canvas, operations));
			count += operations.length;
		}
		const entry = canvas.palette?.entries.find(
			(candidate) => candidate.id === step.palette.id,
		);
		if (entry !== undefined) entry.color = recolor.to;
	}
	return { operations: count, batches };
}

/** Deep copy so previews never mutate the parsed source canvas. */
export function cloneCanvas(canvas: PixelCanvas): PixelCanvas {
	return {
		...canvas,
		metadata: { ...canvas.metadata },
		layers: canvas.layers.map((layer) => ({
			...layer,
			pixels: new Uint8Array(layer.pixels),
		})),
		regions: canvas.regions.map((region) => ({
			...region,
			mask: new Uint8Array(region.mask),
		})),
		...(canvas.palette === undefined
			? {}
			: {
					palette: {
						entries: canvas.palette.entries.map((entry) => ({
							...entry,
							color: { ...entry.color },
						})),
					},
				}),
	};
}

export interface NineSliceBorder {
	readonly left: number;
	readonly top: number;
	readonly right: number;
	readonly bottom: number;
}

/** True when a staged nine-slice border differs from the authored `.mcmeta` border. */
export function hasNineBorderChanged(
	authored: NineSliceBorder | undefined,
	staged: NineSliceBorder | null,
): boolean {
	if (staged === null || authored === undefined) return false;
	return (
		staged.left !== authored.left ||
		staged.top !== authored.top ||
		staged.right !== authored.right ||
		staged.bottom !== authored.bottom
	);
}
