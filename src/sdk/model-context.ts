import type {
	ModelResolutionContext,
	ModelResolutionLayer,
} from "../model/context.ts";
import type { ResolutionSource } from "../validate/resource-context.ts";

/**
 * Browser-safe resource context for model previews.
 *
 * A model preview only needs two operations from a resolution layer: "do
 * you have this relative path" and "give me its bytes". The filesystem
 * context implements them by scanning and reading a pack directory; this
 * one keeps an explicit byte map supplied by the caller, so the same report
 * and PNG can be produced in a browser, under Bun, and under plain Node
 * without any disk access. Inputs are copied by reference and never
 * written; keys are used verbatim and never normalized into paths.
 */
export interface MemoryModelResources {
	readonly [relativePath: string]: Uint8Array;
}

export interface MemoryModelContextOptions {
	readonly source?: ResolutionSource | undefined;
	readonly hasVanilla?: boolean | undefined;
}

export function createMemoryModelContext(
	resources: MemoryModelResources,
	options: MemoryModelContextOptions = {},
): ModelResolutionContext {
	const entries = new Map<string, Uint8Array>(Object.entries(resources));
	const layer: ModelResolutionLayer = {
		source: options.source ?? "current",
		has: (rel) => entries.has(rel),
		async read(rel) {
			return entries.get(rel);
		},
	};
	return {
		layers: [layer],
		hasVanilla: options.hasVanilla === true,
	};
}

/** A context with no layers, matching the preview's standalone default. */
export function createEmptyModelContext(): ModelResolutionContext {
	return { layers: [], hasVanilla: false };
}
