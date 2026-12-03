import { Buffer } from "node:buffer";
import { resize } from "../core/transform.ts";
import { decodePng, encodePng } from "../io/png.ts";

export type McpContentBlock =
	| { type: "text"; text: string }
	| { type: "image"; data: string; mimeType: string };

export type McpImageBlock = Extract<McpContentBlock, { type: "image" }>;

export interface McpImageResult {
	[k: string]: unknown;
	content: McpContentBlock[];
	isError?: boolean | undefined;
}

const MIN_INLINE_EDGE = 64;
const MAX_INLINE_SCALE = 16;

/**
 * Frozen display rule for inline PNG previews. An explicit display scale
 * always wins; otherwise a source shorter than 64px on its long edge gets
 * the smallest integer nearest-neighbor factor that reaches 64, at least
 * 2x and never above 16x. The source bytes are never changed here.
 */
export function inlineImageScale(
	pngBytes: Uint8Array,
	explicitScale = false,
): number {
	if (explicitScale) return 1;
	const { canvas } = decodePng(pngBytes);
	const longest = canvas.width > canvas.height ? canvas.width : canvas.height;
	if (longest >= MIN_INLINE_EDGE) return 1;
	let scale = Math.ceil(MIN_INLINE_EDGE / longest);
	if (scale < 2) scale = 2;
	return scale > MAX_INLINE_SCALE ? MAX_INLINE_SCALE : scale;
}

/** Encode PNG bytes as a standard image content block, optionally upscaled. */
export function pngImageBlock(pngBytes: Uint8Array, scale = 1): McpImageBlock {
	let bytes = pngBytes;
	if (scale > 1) {
		const { canvas } = decodePng(pngBytes);
		resize(canvas, canvas.width * scale, canvas.height * scale, "nearest");
		bytes = encodePng(canvas);
	}
	return {
		type: "image",
		data: Buffer.from(bytes).toString("base64"),
		mimeType: "image/png",
	};
}

export interface InlinePngArtifact {
	bytes: Uint8Array;
	/** Text record describing this PNG; receives imageScale when upscaled. */
	metadata: Record<string, unknown>;
}

export interface InlinePngOptions {
	/** The artifact was written to this path: no image block, no auto-scale. */
	outputPath?: string | undefined;
	/** The call already chose a display scale: never auto-upscale. */
	explicitScale?: boolean | undefined;
}

/**
 * Text metadata first, then one standard image block per inline PNG. Bytes
 * live only in the image blocks; written artifacts keep their source bytes
 * on disk and carry no image block and no imageScale.
 */
export function inlinePngArtifacts(
	body: object,
	artifacts: readonly InlinePngArtifact[],
	options: InlinePngOptions = {},
): McpImageResult {
	const embed = options.outputPath === undefined;
	const scales = embed
		? artifacts.map((artifact) =>
				inlineImageScale(artifact.bytes, options.explicitScale === true),
			)
		: [];
	for (let i = 0; i < artifacts.length; i += 1) {
		const scale = scales[i] as number;
		if (scale > 1) {
			(artifacts[i] as InlinePngArtifact).metadata.imageScale = scale;
		}
	}
	const content: McpContentBlock[] = [
		{ type: "text", text: JSON.stringify(body) },
	];
	if (!embed) return { content };
	for (let i = 0; i < artifacts.length; i += 1) {
		content.push(
			pngImageBlock(
				(artifacts[i] as InlinePngArtifact).bytes,
				scales[i] as number,
			),
		);
	}
	return { content };
}

/** Single-artifact convenience: imageScale lands in the top-level metadata. */
export function inlinePngResult(
	body: object,
	pngBytes: Uint8Array,
	options: InlinePngOptions = {},
): McpImageResult {
	return inlinePngArtifacts(
		body,
		[{ bytes: pngBytes, metadata: body as Record<string, unknown> }],
		options,
	);
}
