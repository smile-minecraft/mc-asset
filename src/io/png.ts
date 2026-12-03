/**
 * PNG codec: decode to PixelCanvas, flatten, encode.
 *
 * Pure JavaScript: pako provides inflate/deflate, and the PNG chunk walk,
 * CRC check, unfiltering and sample expansion are implemented here. There is
 * no `node:buffer`, `node:zlib`, or pngjs import, so the same module backs
 * both the Node bundle and the browser entry and produces identical bytes.
 */

import {
	Z_FINISH,
	Z_STREAM_END,
	ZStream,
	zlibInflate,
	zlibInflateEnd,
	zlibInflateInit2,
} from "pako";
import { addLayer, createCanvas, replaceLayerPixels } from "../core/canvas.ts";
import { McAssetError } from "../core/errors.ts";
import type { PixelCanvas } from "../core/types.ts";
import {
	assertValidCanvas,
	checkResourceLimits,
	validateDimension,
	validateLayerPixelsSize,
} from "../core/validate.ts";
import {
	assemblePng,
	compressScanlines,
	crc32,
	encodeIhdr,
} from "./png-chunks.ts";

/** Fixed output parameters (§101.3): every encode of the same canvas is byte-identical. */
const OUTPUT_BIT_DEPTH = 8;
const OUTPUT_COLOR_TYPE = 6;
const OUTPUT_BYTES_PER_PIXEL = 4;

/** decodePng always produces a single-layer canvas under this id. */
const DECODE_LAYER_ID = "base";

export type PngWarningCode = "GAMMA_IGNORED" | "ICCP_IGNORED";

export interface PngWarning {
	code: PngWarningCode;
	message: string;
}

export interface DecodePngResult {
	canvas: PixelCanvas;
	/**
	 * Normalization notes for the analyze step to surface (for example
	 * gAMA / iCCP chunks that were read but deliberately not applied).
	 * Empty when the input needed no such notes.
	 */
	warnings: PngWarning[];
}

const PNG_SIGNATURE: ReadonlyArray<number> = [
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
];

function unsupported(message: string, details?: unknown): McAssetError {
	return new McAssetError("UNSUPPORTED_IMAGE_FORMAT", message, details);
}

function readUInt32BE(input: Uint8Array, offset: number): number {
	return (
		(input[offset] as number) * 0x1000000 +
		((input[offset + 1] as number) << 16) +
		((input[offset + 2] as number) << 8) +
		(input[offset + 3] as number)
	);
}

function readAscii(input: Uint8Array, offset: number): string {
	return String.fromCharCode(
		input[offset] as number,
		input[offset + 1] as number,
		input[offset + 2] as number,
		input[offset + 3] as number,
	);
}

interface PngScan {
	width: number;
	height: number;
	bitDepth: number;
	colorType: number;
	hasGamma: boolean;
	hasIccp: boolean;
}

/**
 * Read IHDR dimensions and note gAMA / iCCP presence without decoding pixels.
 * Dimensions are validated before any pixel buffer exists (§102). Anything
 * structurally wrong surfaces as UNSUPPORTED_IMAGE_FORMAT; only the numeric
 * range check reports INVALID_DIMENSION.
 */
function scanPng(input: Uint8Array): PngScan {
	if (input.length < 8 + 8 + 13 + 4) {
		throw unsupported("Input is too short to be a PNG.", {
			length: input.length,
		});
	}
	for (let i = 0; i < PNG_SIGNATURE.length; i += 1) {
		if (input[i] !== PNG_SIGNATURE[i]) {
			throw unsupported("Input does not start with the PNG signature.", {});
		}
	}
	if (readAscii(input, 12) !== "IHDR" || readUInt32BE(input, 8) !== 13) {
		throw unsupported("First chunk must be a 13-byte IHDR.", {});
	}
	const width = readUInt32BE(input, 16);
	const height = readUInt32BE(input, 20);
	validateDimension(width);
	validateDimension(height);
	checkResourceLimits(width, height, 1, 0);
	let hasGamma = false;
	let hasIccp = false;
	let offset = 8;
	for (;;) {
		if (offset + 8 > input.length) {
			throw unsupported("Truncated PNG chunk header.", { offset });
		}
		const length = readUInt32BE(input, offset);
		const type = readAscii(input, offset + 4);
		if (offset + 12 + length > input.length) {
			throw unsupported("Truncated PNG chunk body.", { offset, type });
		}
		if (type === "gAMA") {
			hasGamma = true;
		} else if (type === "iCCP") {
			hasIccp = true;
		} else if (type === "IEND") {
			break;
		}
		offset += 12 + length;
	}
	return {
		width,
		height,
		bitDepth: input[24] as number,
		colorType: input[25] as number,
		hasGamma,
		hasIccp,
	};
}

/**
 * Raw decode result. Mirrors what pngjs' sync reader returned with
 * `skipRescale: true`, which is the contract `decodePng` normalizes:
 * 8-bit samples stay unscaled (including sub-8-bit grayscale), and 16-bit
 * samples come back as raw big-endian RGBA `Uint16Array` entries.
 */
interface DecodedPngImage {
	readonly width: number;
	readonly height: number;
	readonly depth: number;
	readonly colorType: number;
	readonly interlace: boolean;
	readonly data: Uint8Array | Uint16Array;
}

interface PngPass {
	readonly xs: readonly number[];
	readonly ys: readonly number[];
	readonly width: number;
	readonly height: number;
}

/** Adam7 coordinate table: pass p covers (xs[x % n] + floor(x / n) * 8). */
const ADAM7_PASSES: ReadonlyArray<{
	readonly xs: readonly number[];
	readonly ys: readonly number[];
}> = [
	{ xs: [0], ys: [0] },
	{ xs: [4], ys: [0] },
	{ xs: [0, 4], ys: [4] },
	{ xs: [2, 6], ys: [0, 4] },
	{ xs: [0, 2, 4, 6], ys: [2, 6] },
	{ xs: [1, 3, 5, 7], ys: [0, 2, 4, 6] },
	{ xs: [0, 1, 2, 3, 4, 5, 6, 7], ys: [1, 3, 5, 7] },
];

/** Chunks with a defined layout; every other chunk is ancillary or rejected. */
const KNOWN_PNG_CHUNKS = new Set([
	"IHDR",
	"PLTE",
	"IDAT",
	"tRNS",
	"gAMA",
	"IEND",
]);

/** Raw samples per pixel for each PNG color type (palette counts as one). */
const PNG_CHANNELS: Record<number, number> = {
	0: 1,
	2: 3,
	3: 1,
	4: 2,
	6: 4,
};

function isAncillaryChunk(type: string): boolean {
	return (type.charCodeAt(0) & 0x20) !== 0;
}

/** Adam7 pass extent, matching the reference interlace table. */
function passExtent(coordinates: readonly number[], total: number): number {
	const leftover = total % 8;
	let extent = ((total - leftover) / 8) * coordinates.length;
	for (const coordinate of coordinates) {
		if (coordinate >= leftover) {
			break;
		}
		extent += 1;
	}
	return extent;
}

function imagePasses(width: number, height: number): PngPass[] {
	const passes: PngPass[] = [];
	for (const base of ADAM7_PASSES) {
		const passWidth = passExtent(base.xs, width);
		const passHeight = passExtent(base.ys, height);
		if (passWidth > 0 && passHeight > 0) {
			passes.push({
				xs: base.xs,
				ys: base.ys,
				width: passWidth,
				height: passHeight,
			});
		}
	}
	return passes;
}

function passRowBytes(
	passWidth: number,
	channels: number,
	depth: number,
): number {
	if (depth === 16) {
		return passWidth * channels * 2;
	}
	if (depth === 8) {
		return passWidth * channels;
	}
	return Math.ceil((passWidth * channels * depth) / 8);
}

/**
 * Inflate one zlib stream into the scanline buffer. Non-interlaced images
 * stop at the declared image size (the historical pngjs `maxLength`
 * behavior, which tolerates trailing inflated bytes); interlaced images
 * need the whole stream to end exactly at the declared size.
 */
function inflateScanlines(
	data: Uint8Array,
	expectedLength: number,
	requireStreamEnd: boolean,
): Uint8Array {
	const stream = new ZStream();
	if (zlibInflateInit2(stream, 15) !== 0) {
		throw new Error("PNG image data could not be initialized.");
	}
	try {
		stream.input = data;
		stream.next_in = 0;
		stream.avail_in = data.length;
		const output = new Uint8Array(
			requireStreamEnd ? expectedLength + 1 : expectedLength,
		);
		stream.output = output;
		stream.next_out = 0;
		stream.avail_out = output.length;
		const status = zlibInflate(stream, Z_FINISH);
		if (
			stream.total_out !== expectedLength ||
			(requireStreamEnd && status !== Z_STREAM_END)
		) {
			throw new Error("PNG image data does not match its dimensions.");
		}
		return output.subarray(0, expectedLength);
	} finally {
		zlibInflateEnd(stream);
	}
}

function pngPaethPredictor(
	left: number,
	above: number,
	upperLeft: number,
): number {
	const estimate = left + above - upperLeft;
	const leftDistance = Math.abs(estimate - left);
	const aboveDistance = Math.abs(estimate - above);
	const upperLeftDistance = Math.abs(estimate - upperLeft);
	if (leftDistance <= aboveDistance && leftDistance <= upperLeftDistance) {
		return left;
	}
	if (aboveDistance <= upperLeftDistance) {
		return above;
	}
	return upperLeft;
}

/** Reverse PNG row filters. Output rows are packed without filter bytes. */
function unfilterScanlines(
	inflated: Uint8Array,
	passes: readonly PngPass[],
	channels: number,
	depth: number,
): Uint8Array {
	const comparison = depth === 8 ? channels : depth === 16 ? channels * 2 : 1;
	let totalBytes = 0;
	for (const pass of passes) {
		totalBytes += pass.height * passRowBytes(pass.width, channels, depth);
	}
	const output = new Uint8Array(totalBytes);
	let inputOffset = 0;
	let outputOffset = 0;
	for (const pass of passes) {
		const rowBytes = passRowBytes(pass.width, channels, depth);
		let previous: Uint8Array | undefined;
		for (let row = 0; row < pass.height; row += 1) {
			const filter = inflated[inputOffset] as number;
			inputOffset += 1;
			const source = inflated.subarray(inputOffset, inputOffset + rowBytes);
			inputOffset += rowBytes;
			const target = output.subarray(outputOffset, outputOffset + rowBytes);
			outputOffset += rowBytes;
			switch (filter) {
				case 0:
					target.set(source);
					break;
				case 1:
					for (let index = 0; index < rowBytes; index += 1) {
						const left =
							index >= comparison ? (target[index - comparison] as number) : 0;
						target[index] = (source[index] as number) + left;
					}
					break;
				case 2:
					for (let index = 0; index < rowBytes; index += 1) {
						const above =
							previous === undefined ? 0 : (previous[index] as number);
						target[index] = (source[index] as number) + above;
					}
					break;
				case 3:
					for (let index = 0; index < rowBytes; index += 1) {
						const left =
							index >= comparison ? (target[index - comparison] as number) : 0;
						const above =
							previous === undefined ? 0 : (previous[index] as number);
						target[index] =
							(source[index] as number) + Math.floor((left + above) / 2);
					}
					break;
				case 4:
					for (let index = 0; index < rowBytes; index += 1) {
						const left =
							index >= comparison ? (target[index - comparison] as number) : 0;
						const above =
							previous === undefined ? 0 : (previous[index] as number);
						const upperLeft =
							index >= comparison && previous !== undefined
								? (previous[index - comparison] as number)
								: 0;
						target[index] =
							(source[index] as number) +
							pngPaethPredictor(left, above, upperLeft);
					}
					break;
				default:
					throw new Error(`Unrecognised filter type - ${filter}`);
			}
			previous = target;
		}
	}
	return output;
}

function rowSample(row: Uint8Array, index: number, depth: number): number {
	if (depth === 16) {
		return ((row[index * 2] as number) << 8) | (row[index * 2 + 1] as number);
	}
	if (depth === 8) {
		return row[index] as number;
	}
	const bitOffset = index * depth;
	const byte = row[bitOffset >>> 3] as number;
	const shift = 8 - depth - (bitOffset & 7);
	return (byte >>> shift) & ((1 << depth) - 1);
}

/**
 * Expand unfiltered scanlines to RGBA in the original image coordinates.
 * Transparency is applied at the source sample depth, before the 8-bit
 * normalization in `decodePng`, so color-key pixels zero all four channels.
 */
function mapPixels(
	unfiltered: Uint8Array,
	passes: readonly PngPass[],
	width: number,
	height: number,
	channels: number,
	depth: number,
	colorType: number,
	palette: ReadonlyArray<readonly number[]>,
	transColor: readonly number[] | undefined,
	interlaced: boolean,
): Uint8Array | Uint16Array {
	const output =
		depth === 16
			? new Uint16Array(width * height * 4)
			: new Uint8Array(width * height * 4);
	const maxSample = depth === 16 ? 0xffff : (1 << depth) - 1;
	const samples = [0, 0, 0, 0];
	let inputOffset = 0;
	for (const pass of passes) {
		const rowBytes = passRowBytes(pass.width, channels, depth);
		for (let y = 0; y < pass.height; y += 1) {
			const row = unfiltered.subarray(inputOffset, inputOffset + rowBytes);
			inputOffset += rowBytes;
			for (let x = 0; x < pass.width; x += 1) {
				const imageX = interlaced
					? (pass.xs[x % pass.xs.length] as number) +
						Math.floor(x / pass.xs.length) * 8
					: x;
				const imageY = interlaced
					? (pass.ys[y % pass.ys.length] as number) +
						Math.floor(y / pass.ys.length) * 8
					: y;
				const target = (imageY * width + imageX) * 4;
				if (colorType === 3) {
					const index = rowSample(row, x, depth);
					const entry = palette[index];
					if (entry === undefined) {
						throw new Error(`index ${index} not in palette`);
					}
					output[target] = entry[0] as number;
					output[target + 1] = entry[1] as number;
					output[target + 2] = entry[2] as number;
					output[target + 3] = entry[3] as number;
					continue;
				}
				for (let channel = 0; channel < channels; channel += 1) {
					samples[channel] = rowSample(row, x * channels + channel, depth);
				}
				let red = samples[0] as number;
				let green = samples[0] as number;
				let blue = samples[0] as number;
				let alpha = maxSample;
				if (channels === 2) {
					alpha = samples[1] as number;
				} else if (channels === 3) {
					green = samples[1] as number;
					blue = samples[2] as number;
				} else if (channels === 4) {
					green = samples[1] as number;
					blue = samples[2] as number;
					alpha = samples[3] as number;
				}
				if (transColor !== undefined) {
					const transparent =
						transColor.length === 1
							? samples[0] === transColor[0]
							: samples[0] === transColor[0] &&
								samples[1] === transColor[1] &&
								samples[2] === transColor[2];
					if (transparent) {
						red = 0;
						green = 0;
						blue = 0;
						alpha = 0;
					}
				}
				output[target] = red;
				output[target + 1] = green;
				output[target + 2] = blue;
				output[target + 3] = alpha;
			}
		}
	}
	return output;
}

/**
 * Decode PNG bytes with the same acceptance rules the codec always had:
 * every chunk CRC is checked (unknown ancillary chunks are skipped, as
 * before), critical chunks must be known, zlib data must inflate to exactly
 * the declared image size, and invalid filter types or palette indexes are
 * rejected.
 */
function decodePngImage(input: Uint8Array): DecodedPngImage {
	if (input.length < PNG_SIGNATURE.length) {
		throw new Error("Invalid file signature");
	}
	for (let index = 0; index < PNG_SIGNATURE.length; index += 1) {
		if (input[index] !== PNG_SIGNATURE[index]) {
			throw new Error("Invalid file signature");
		}
	}
	let width = 0;
	let height = 0;
	let depth = 8;
	let colorType = 6;
	let interlaced = false;
	let sawIhdr = false;
	const palette: number[][] = [];
	let transColor: number[] | undefined;
	const idatChunks: Uint8Array[] = [];
	let offset = PNG_SIGNATURE.length;
	for (;;) {
		if (offset + 8 > input.length) {
			throw new Error("There are some read requests waitng on finished stream");
		}
		const length = readUInt32BE(input, offset);
		if (offset + 12 + length > input.length) {
			throw new Error("There are some read requests waitng on finished stream");
		}
		const type = readAscii(input, offset + 4);
		const dataStart = offset + 8;
		const dataEnd = dataStart + length;
		if (!sawIhdr && type !== "IHDR") {
			throw new Error("Expected IHDR on beggining");
		}
		const known = KNOWN_PNG_CHUNKS.has(type);
		if (!known && !isAncillaryChunk(type)) {
			throw new Error(`Unsupported critical chunk type ${type}`);
		}
		if (
			known &&
			crc32(input, offset + 4, dataEnd) !== readUInt32BE(input, dataEnd)
		) {
			throw new Error("Crc error");
		}
		if (type === "IHDR") {
			if (length < 13) {
				throw new Error("IHDR chunk is truncated");
			}
			width = readUInt32BE(input, dataStart);
			height = readUInt32BE(input, dataStart + 4);
			validateDimension(width);
			validateDimension(height);
			checkResourceLimits(width, height, 1, 0);
			depth = input[dataStart + 8] as number;
			colorType = input[dataStart + 9] as number;
			const compression = input[dataStart + 10] as number;
			const filterMethod = input[dataStart + 11] as number;
			const interlaceMethod = input[dataStart + 12] as number;
			if (
				depth !== 8 &&
				depth !== 4 &&
				depth !== 2 &&
				depth !== 1 &&
				depth !== 16
			) {
				throw new Error(`Unsupported bit depth ${depth}`);
			}
			if (PNG_CHANNELS[colorType] === undefined) {
				throw new Error("Unsupported color type");
			}
			if (compression !== 0) {
				throw new Error("Unsupported compression method");
			}
			if (filterMethod !== 0) {
				throw new Error("Unsupported filter method");
			}
			if (interlaceMethod !== 0 && interlaceMethod !== 1) {
				throw new Error("Unsupported interlace method");
			}
			interlaced = interlaceMethod === 1;
			sawIhdr = true;
		} else if (type === "PLTE") {
			const entries = Math.floor(length / 3);
			for (let index = 0; index < entries; index += 1) {
				palette.push([
					input[dataStart + index * 3] as number,
					input[dataStart + index * 3 + 1] as number,
					input[dataStart + index * 3 + 2] as number,
					0xff,
				]);
			}
		} else if (type === "tRNS") {
			if (colorType === 3) {
				if (palette.length === 0) {
					throw new Error("Transparency chunk must be after palette");
				}
				if (length > palette.length) {
					throw new Error("More transparent colors than palette size");
				}
				for (let index = 0; index < length; index += 1) {
					(palette[index] as number[])[3] = input[dataStart + index] as number;
				}
			} else if (colorType === 0) {
				if (length < 2) {
					throw new Error("tRNS chunk is truncated");
				}
				transColor = [
					((input[dataStart] as number) << 8) |
						(input[dataStart + 1] as number),
				];
			} else if (colorType === 2) {
				if (length < 6) {
					throw new Error("tRNS chunk is truncated");
				}
				transColor = [
					((input[dataStart] as number) << 8) |
						(input[dataStart + 1] as number),
					((input[dataStart + 2] as number) << 8) |
						(input[dataStart + 3] as number),
					((input[dataStart + 4] as number) << 8) |
						(input[dataStart + 5] as number),
				];
			}
		} else if (type === "gAMA") {
			if (length < 4) {
				throw new Error("gAMA chunk is truncated");
			}
		} else if (type === "IDAT") {
			if (colorType === 3 && palette.length === 0) {
				throw new Error("Expected palette not found");
			}
			idatChunks.push(input.subarray(dataStart, dataEnd));
		} else if (type === "IEND") {
			if (offset + 12 + length !== input.length) {
				throw new Error("unrecognised content at end of stream");
			}
			offset = input.length;
			break;
		}
		offset = dataEnd + 4;
	}
	if (!sawIhdr) {
		throw new Error("Expected IHDR on beggining");
	}
	const channels = PNG_CHANNELS[colorType] as number;
	const passes = interlaced
		? imagePasses(width, height)
		: [{ xs: [0], ys: [0], width, height }];
	let expectedLength = 0;
	for (const pass of passes) {
		expectedLength +=
			pass.height * (1 + passRowBytes(pass.width, channels, depth));
	}
	const idat = new Uint8Array(
		idatChunks.reduce((total, chunk) => total + chunk.length, 0),
	);
	let idatOffset = 0;
	for (const chunk of idatChunks) {
		idat.set(chunk, idatOffset);
		idatOffset += chunk.length;
	}
	const inflated = inflateScanlines(idat, expectedLength, interlaced);
	const unfiltered = unfilterScanlines(inflated, passes, channels, depth);
	return {
		width,
		height,
		depth,
		colorType,
		interlace: interlaced,
		data: mapPixels(
			unfiltered,
			passes,
			width,
			height,
			channels,
			depth,
			colorType,
			palette,
			transColor,
			interlaced,
		),
	};
}

/**
 * Decode PNG bytes into a single-layer canvas. Pixel bytes are stored
 * verbatim: no premultiply, no transparent-RGB normalization, no resize.
 * 16-bit samples keep their high 8 bits (§101.2); palette, tRNS, grayscale,
 * and interlace inputs all normalize to RGBA8; gAMA / iCCP chunks are read
 * but deliberately not applied and reported through warnings. The input
 * buffer is only read, never written.
 */
export function decodePng(input: Uint8Array): DecodePngResult {
	const scan = scanPng(input);
	let image: DecodedPngImage;
	try {
		image = decodePngImage(input);
	} catch (error) {
		if (error instanceof McAssetError) {
			throw error;
		}
		throw unsupported("Input bytes are not a decodable PNG.", {
			reason: error instanceof Error ? error.message : String(error),
		});
	}
	const { width, height } = image;
	validateDimension(width);
	validateDimension(height);
	const count = width * height * 4;
	let pixels: Uint8Array;
	if (image.depth === 16) {
		// skipRescale keeps raw 16-bit samples: take the high 8 bits exactly.
		const raw = image.data as unknown as Uint16Array;
		if (!(raw instanceof Uint16Array) || raw.length !== count) {
			throw new McAssetError(
				"INVALID_DIMENSION",
				"Decoded 16-bit buffer size must match canvas dimensions.",
				{ width, height, actual: (raw as Uint16Array).length },
			);
		}
		pixels = new Uint8Array(count);
		for (let i = 0; i < count; i += 1) {
			pixels[i] = raw[i] >> 8;
		}
	} else {
		pixels = new Uint8Array(image.data);
		if (scan.colorType === 0 && scan.bitDepth < 8) {
			// skipRescale also leaves opaque alpha at the raw sample maximum.
			const scale = 255 / ((1 << scan.bitDepth) - 1);
			for (let i = 0; i < pixels.length; i += 1) {
				pixels[i] = (pixels[i] as number) * scale;
			}
		}
	}
	validateLayerPixelsSize(width, height, pixels);
	if (width !== scan.width || height !== scan.height) {
		throw new McAssetError(
			"INVALID_DIMENSION",
			"Decoded dimensions must match the IHDR header.",
			{ header: { width: scan.width, height: scan.height }, width, height },
		);
	}
	const canvas = createCanvas(width, height);
	const layer = addLayer(canvas, { id: DECODE_LAYER_ID });
	replaceLayerPixels(canvas, layer.id, pixels);
	const warnings: PngWarning[] = [];
	if (scan.hasGamma) {
		warnings.push({
			code: "GAMMA_IGNORED",
			message:
				"gAMA chunk ignored: pixels are used verbatim without gamma correction.",
		});
	}
	if (scan.hasIccp) {
		warnings.push({
			code: "ICCP_IGNORED",
			message: "iCCP chunk ignored: the embedded color profile is not applied.",
		});
	}
	return { canvas, warnings };
}

/**
 * Composite every visible layer bottom-to-top with src-over in
 * straight-alpha space, using only integer-rounded arithmetic so the result
 * is identical across runtimes. Hidden layers and zero-opacity layers
 * contribute nothing; nothing else is normalized, resized, or quantized.
 * A fully transparent result keeps the topmost hidden RGB verbatim instead
 * of being cleared to black.
 */
export function flattenCanvas(canvas: PixelCanvas): Uint8Array {
	assertValidCanvas(canvas);
	const out = new Uint8Array(canvas.width * canvas.height * 4);
	for (const layer of canvas.layers) {
		if (!layer.visible) {
			continue;
		}
		const opacity = layer.opacity;
		if (!(opacity > 0)) {
			continue;
		}
		const effective = opacity >= 1 ? 1 : opacity;
		validateLayerPixelsSize(canvas.width, canvas.height, layer.pixels);
		const src = layer.pixels;
		for (let i = 0; i < out.length; i += 4) {
			const srcAlpha = Math.round((src[i + 3] as number) * effective);
			if (srcAlpha <= 0) {
				if (out[i + 3] === 0) {
					out[i] = src[i] as number;
					out[i + 1] = src[i + 1] as number;
					out[i + 2] = src[i + 2] as number;
				}
				continue;
			}
			const dstAlpha = out[i + 3] as number;
			const inverse = 255 - srcAlpha;
			const outAlpha = srcAlpha + Math.round((dstAlpha * inverse) / 255);
			const dstCoverage = ((dstAlpha * inverse) / 255) as number;
			out[i] = Math.round(
				(((src[i] as number) * srcAlpha +
					(out[i] as number) * dstCoverage) as number) / outAlpha,
			);
			out[i + 1] = Math.round(
				(((src[i + 1] as number) * srcAlpha +
					(out[i + 1] as number) * dstCoverage) as number) / outAlpha,
			);
			out[i + 2] = Math.round(
				(((src[i + 2] as number) * srcAlpha +
					(out[i + 2] as number) * dstCoverage) as number) / outAlpha,
			);
			out[i + 3] = outAlpha;
		}
	}
	return out;
}

/**
 * Flatten the canvas and encode RGBA8 (bit depth 8, color type 6, no
 * interlace or ancillary chunks), so the same canvas always encodes to
 * identical bytes.
 */
export function encodePng(canvas: PixelCanvas): Uint8Array {
	assertValidCanvas(canvas);
	const flat = flattenCanvas(canvas);
	try {
		const compressed = compressScanlines(
			flat,
			canvas.width * OUTPUT_BYTES_PER_PIXEL,
			canvas.height,
			OUTPUT_BYTES_PER_PIXEL,
			OUTPUT_BIT_DEPTH,
			OUTPUT_COLOR_TYPE,
			"standard",
		);
		return assemblePng([
			{
				type: "IHDR",
				data: encodeIhdr(
					canvas.width,
					canvas.height,
					OUTPUT_BIT_DEPTH,
					OUTPUT_COLOR_TYPE,
				),
			},
			{ type: "IDAT", data: compressed.idat },
			{ type: "IEND", data: new Uint8Array(0) },
		]);
	} catch (error) {
		if (error instanceof McAssetError) {
			throw error;
		}
		throw new McAssetError("INTERNAL_ERROR", "PNG encoding failed.", {
			reason: error instanceof Error ? error.message : String(error),
		});
	}
}
