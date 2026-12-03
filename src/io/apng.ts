/**
 * Deterministic APNG encoder. The byte layout is fixed: the first frame is
 * the default image in IDAT, every later frame lives in one fdAT, and each
 * frame is described by an fcTL with a sequence number that increments once
 * per fcTL / fdAT. No timestamps, ancillary chunks, or randomness participate,
 * so the same frames encode to identical bytes in Bun and Node.
 */

import { McAssetError } from "../core/errors.ts";
import { validateDimension } from "../core/validate.ts";
import { assemblePng, compressScanlines, encodeIhdr } from "./png-chunks.ts";

const BIT_DEPTH = 8;
const COLOR_TYPE = 6;
const BYTES_PER_PIXEL = 4;
const MASK = 0xffffffff;

/** One full-canvas APNG frame: straight RGBA8 plus its exact display delay. */
export interface ApngFrame {
	readonly pixels: Uint8Array;
	/** Numerator of the display delay in seconds; may be zero. */
	readonly delayNum: number;
	/** Denominator of the display delay in seconds; must be positive. */
	readonly delayDen: number;
}

export interface ApngImage {
	readonly width: number;
	readonly height: number;
	readonly frames: readonly ApngFrame[];
	/** APNG num_plays; 0 means loop forever (the default). */
	readonly numPlays?: number;
}

export interface ApngChunk {
	readonly type: string;
	readonly data: Uint8Array;
}

function writeUInt16BE(
	output: Uint8Array,
	offset: number,
	value: number,
): void {
	output[offset] = (value >>> 8) & 0xff;
	output[offset + 1] = value & 0xff;
}

function writeUInt32BE(
	output: Uint8Array,
	offset: number,
	value: number,
): void {
	output[offset] = (value >>> 24) & 0xff;
	output[offset + 1] = (value >>> 16) & 0xff;
	output[offset + 2] = (value >>> 8) & 0xff;
	output[offset + 3] = value & 0xff;
}

function isCount(value: number): boolean {
	return Number.isSafeInteger(value) && value >= 0 && value <= MASK;
}

function invalid(message: string, details: Record<string, unknown>): never {
	throw new McAssetError("INVALID_ANIMATION_FRAME", message, details);
}

/** acTL: frame count plus the play count (0 = infinite). */
export function encodeActl(frameCount: number, numPlays: number): Uint8Array {
	const data = new Uint8Array(8);
	writeUInt32BE(data, 0, frameCount);
	writeUInt32BE(data, 4, numPlays);
	return data;
}

/**
 * fcTL: a 26-byte frame-control record. Full-canvas frames use zero offsets,
 * dispose NONE, and SOURCE blending, so every frame replaces the previous one.
 */
export function encodeFctl(frame: {
	readonly sequence: number;
	readonly width: number;
	readonly height: number;
	readonly delayNum: number;
	readonly delayDen: number;
}): Uint8Array {
	const data = new Uint8Array(26);
	writeUInt32BE(data, 0, frame.sequence);
	writeUInt32BE(data, 4, frame.width);
	writeUInt32BE(data, 8, frame.height);
	writeUInt32BE(data, 12, 0);
	writeUInt32BE(data, 16, 0);
	writeUInt16BE(data, 20, frame.delayNum);
	writeUInt16BE(data, 22, frame.delayDen);
	data[24] = 0;
	data[25] = 0;
	return data;
}

/** fdAT: sequence number followed by the same zlib stream an IDAT would use. */
export function encodeFdat(sequence: number, idat: Uint8Array): Uint8Array {
	const data = new Uint8Array(4 + idat.length);
	writeUInt32BE(data, 0, sequence);
	data.set(idat, 4);
	return data;
}

/**
 * Encode a full-canvas frame set as an APNG. Validation happens before any
 * chunk is assembled; compression reuses the canonical PNG filter/deflate
 * trials, so frame 0's IDAT bytes match `encodePng` of the same canvas.
 */
export function encodeApng(image: ApngImage): Uint8Array {
	validateDimension(image.width);
	validateDimension(image.height);
	if (image.frames.length === 0) {
		invalid("APNG needs at least one frame.", { frameCount: 0 });
	}
	const numPlays = image.numPlays ?? 0;
	if (!isCount(numPlays)) {
		invalid("APNG num_plays must be a non-negative integer.", {
			numPlays,
		});
	}
	for (let index = 0; index < image.frames.length; index += 1) {
		const frame = image.frames[index] as ApngFrame;
		const expected = image.width * image.height * BYTES_PER_PIXEL;
		if (frame.pixels.length !== expected) {
			invalid(`APNG frame ${index} has the wrong pixel buffer size.`, {
				index,
				expected,
				actual: frame.pixels.length,
			});
		}
		if (
			!isCount(frame.delayNum) ||
			frame.delayNum > 0xffff ||
			!isCount(frame.delayDen) ||
			frame.delayDen < 1 ||
			frame.delayDen > 0xffff
		) {
			invalid(`APNG frame ${index} has an invalid fractional delay.`, {
				index,
				delayNum: frame.delayNum,
				delayDen: frame.delayDen,
			});
		}
	}
	const chunks: ApngChunk[] = [
		{
			type: "IHDR",
			data: encodeIhdr(image.width, image.height, BIT_DEPTH, COLOR_TYPE),
		},
		{ type: "acTL", data: encodeActl(image.frames.length, numPlays) },
	];
	let sequence = 0;
	for (let index = 0; index < image.frames.length; index += 1) {
		const frame = image.frames[index] as ApngFrame;
		const compressed = compressScanlines(
			frame.pixels,
			image.width * BYTES_PER_PIXEL,
			image.height,
			BYTES_PER_PIXEL,
			BIT_DEPTH,
			COLOR_TYPE,
			"standard",
		);
		chunks.push({
			type: "fcTL",
			data: encodeFctl({
				sequence,
				width: image.width,
				height: image.height,
				delayNum: frame.delayNum,
				delayDen: frame.delayDen,
			}),
		});
		sequence += 1;
		chunks.push(
			index === 0
				? { type: "IDAT", data: compressed.idat }
				: {
						type: "fdAT",
						data: encodeFdat(sequence, compressed.idat),
					},
		);
		if (index > 0) sequence += 1;
	}
	chunks.push({ type: "IEND", data: new Uint8Array(0) });
	try {
		return assemblePng(chunks);
	} catch (error) {
		if (error instanceof McAssetError) throw error;
		throw new McAssetError("INTERNAL_ERROR", "APNG encoding failed.", {
			reason: error instanceof Error ? error.message : String(error),
		});
	}
}
