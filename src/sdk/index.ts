/**
 * Node entry for the programmatic SDK. It adds the filesystem-backed seams
 * the browser entry deliberately omits; everything else is shared verbatim
 * with `mc-asset/browser` through `./browser.ts`.
 */

export type { LoadedCanvas } from "../cli/canvas-input.ts";
export {
	cloneCanvas,
	loadEditableCanvas,
	resolveCommandSelection,
	restoreUnselectedPixels,
	snapshotLayerBytes,
} from "../cli/canvas-input.ts";
export type { FsContextRoots } from "../model/context.ts";
export { createFsModelContext } from "../model/context.ts";
export * from "./browser.ts";
