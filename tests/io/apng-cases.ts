import {
	addLayer,
	createCanvas,
	replaceLayerPixels,
} from "../../src/core/canvas.ts";
import {
	blendFramePixels,
	buildApngPreviewFrames,
	createFrameSet,
	scaleFramePixels,
	ticksToApngDelay,
} from "../../src/core/frameset.ts";
import type { McmetaAnimationInfo } from "../../src/core/mcmeta.ts";
import {
	type ApngFrame,
	type ApngImage,
	encodeApng,
} from "../../src/io/apng.ts";
import { encodePng } from "../../src/io/png.ts";

/** Runner-agnostic assertion surface shared by bun:test and node:test. */
export interface CaseCheck {
	equal(actual: unknown, expected: unknown, message?: string): void;
	deepEqual(actual: unknown, expected: unknown, message?: string): void;
	ok(value: unknown, message?: string): void;
	fail(message: string): never;
	throwsCode(fn: () => unknown, code: string, message?: string): void;
}

export interface ApngCase {
	name: string;
	run(check: CaseCheck): void;
}

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

interface ParsedChunk {
	readonly type: string;
	readonly data: Uint8Array;
	readonly crcStart: number;
	readonly crcEnd: number;
}

function readUInt16BE(bytes: Uint8Array, offset: number): number {
	return ((bytes[offset] as number) << 8) | (bytes[offset + 1] as number);
}

function readUInt32BE(bytes: Uint8Array, offset: number): number {
	return (
		(bytes[offset] as number) * 0x1000000 +
		((bytes[offset + 1] as number) << 16) +
		((bytes[offset + 2] as number) << 8) +
		(bytes[offset + 3] as number)
	);
}

/** Independent CRC-32 so a wrong chunk CRC cannot pass via the encoder's own table. */
function crc32(bytes: Uint8Array, start: number, end: number): number {
	let crc = 0xffffffff;
	for (let index = start; index < end; index += 1) {
		crc ^= bytes[index] as number;
		for (let bit = 0; bit < 8; bit += 1) {
			crc = (crc & 1) !== 0 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
		}
	}
	return (crc ^ 0xffffffff) >>> 0;
}

function parseChunks(check: CaseCheck, bytes: Uint8Array): ParsedChunk[] {
	for (let index = 0; index < SIGNATURE.length; index += 1) {
		check.equal(bytes[index], SIGNATURE[index], `signature byte ${index}`);
	}
	const chunks: ParsedChunk[] = [];
	let offset = SIGNATURE.length;
	while (offset < bytes.length) {
		check.ok(offset + 12 <= bytes.length, "truncated chunk header");
		const length = readUInt32BE(bytes, offset);
		const type = String.fromCharCode(
			bytes[offset + 4] as number,
			bytes[offset + 5] as number,
			bytes[offset + 6] as number,
			bytes[offset + 7] as number,
		);
		const end = offset + 8 + length;
		check.ok(end + 4 <= bytes.length, `truncated ${type} body`);
		chunks.push({
			type,
			data: bytes.subarray(offset + 8, end),
			crcStart: offset + 4,
			crcEnd: end,
		});
		offset = end + 4;
	}
	check.equal(offset, bytes.length, "chunks end exactly at the file end");
	return chunks;
}

function assertCrcs(
	check: CaseCheck,
	bytes: Uint8Array,
	chunks: ParsedChunk[],
) {
	for (const chunk of chunks) {
		const stored = readUInt32BE(bytes, chunk.crcEnd);
		check.equal(
			stored,
			crc32(bytes, chunk.crcStart, chunk.crcEnd),
			`${chunk.type} CRC`,
		);
	}
}

function solidPixels(color: readonly number[], count: number): Uint8Array {
	const pixels = new Uint8Array(count * 4);
	for (let index = 0; index < count; index += 1) {
		pixels[index * 4] = color[0] as number;
		pixels[index * 4 + 1] = color[1] as number;
		pixels[index * 4 + 2] = color[2] as number;
		pixels[index * 4 + 3] = color[3] as number;
	}
	return pixels;
}

function twoFrameImage(): ApngImage {
	return {
		width: 1,
		height: 1,
		frames: [
			{ pixels: solidPixels([255, 0, 0, 255], 1), delayNum: 1, delayDen: 20 },
			{ pixels: solidPixels([0, 255, 0, 255], 1), delayNum: 3, delayDen: 20 },
		],
	};
}

export const APNG_CASES: ApngCase[] = [
	{
		name: "apng writes acTL, fcTL, IDAT and fdAT in sequence with valid CRCs",
		run(check) {
			const bytes = encodeApng(twoFrameImage());
			const chunks = parseChunks(check, bytes);
			check.deepEqual(
				chunks.map((chunk) => chunk.type),
				["IHDR", "acTL", "fcTL", "IDAT", "fcTL", "fdAT", "IEND"],
			);
			assertCrcs(check, bytes, chunks);
			const actl = chunks[1] as ParsedChunk;
			check.equal(readUInt32BE(actl.data, 0), 2, "num_frames");
			check.equal(readUInt32BE(actl.data, 4), 0, "num_plays loops forever");
			const first = chunks[2] as ParsedChunk;
			check.equal(first.data.length, 26, "fcTL length");
			check.equal(readUInt32BE(first.data, 0), 0, "first fcTL sequence");
			check.equal(readUInt32BE(first.data, 4), 1, "fcTL width");
			check.equal(readUInt32BE(first.data, 8), 1, "fcTL height");
			check.equal(readUInt32BE(first.data, 12), 0, "fcTL x offset");
			check.equal(readUInt32BE(first.data, 16), 0, "fcTL y offset");
			check.equal(readUInt16BE(first.data, 20), 1, "first delay_num");
			check.equal(readUInt16BE(first.data, 22), 20, "first delay_den");
			check.equal(first.data[24], 0, "dispose NONE");
			check.equal(first.data[25], 0, "blend SOURCE");
			const second = chunks[4] as ParsedChunk;
			check.equal(readUInt32BE(second.data, 0), 1, "second fcTL sequence");
			check.equal(readUInt16BE(second.data, 20), 3, "second delay_num");
			const fdat = chunks[5] as ParsedChunk;
			check.equal(readUInt32BE(fdat.data, 0), 2, "fdAT sequence");
			check.ok(fdat.data.length > 4, "fdAT carries compressed pixels");
		},
	},
	{
		name: "apng bytes are deterministic and carry no timestamp chunks",
		run(check) {
			const first = encodeApng(twoFrameImage());
			const second = encodeApng(twoFrameImage());
			check.deepEqual([...first], [...second], "byte-identical re-encode");
			const chunks = parseChunks(check, first);
			check.ok(
				chunks.every((chunk) => chunk.type !== "tIME" && chunk.type !== "tEXt"),
				"no time or text chunks",
			);
			const shaA = createHash(first);
			const shaB = createHash(second);
			check.equal(shaA, shaB, "different encodings cannot hide a byte drift");
		},
	},
	{
		name: "apng default image shares the canonical PNG IDAT bytes",
		run(check) {
			const image = twoFrameImage();
			const canvas = createCanvas(1, 1);
			const layer = addLayer(canvas, { id: "base" });
			replaceLayerPixels(
				canvas,
				layer.id,
				(image.frames[0] as ApngFrame).pixels,
			);
			const pngChunks = parseChunks(check, encodePng(canvas));
			const apngChunks = parseChunks(check, encodeApng(image));
			const pngIdat = pngChunks.find((chunk) => chunk.type === "IDAT");
			const apngIdat = apngChunks.find((chunk) => chunk.type === "IDAT");
			check.ok(pngIdat !== undefined && apngIdat !== undefined, "IDAT exists");
			check.deepEqual(
				[...(pngIdat as ParsedChunk).data],
				[...(apngIdat as ParsedChunk).data],
				"first frame IDAT equals encodePng",
			);
		},
	},
	{
		name: "apng refuses malformed frames before assembling bytes",
		run(check) {
			const valid = twoFrameImage();
			check.throwsCode(
				() => encodeApng({ ...valid, frames: [] }),
				"INVALID_ANIMATION_FRAME",
			);
			check.throwsCode(
				() =>
					encodeApng({
						...valid,
						frames: [
							{
								pixels: new Uint8Array(3),
								delayNum: 1,
								delayDen: 20,
							},
						],
					}),
				"INVALID_ANIMATION_FRAME",
			);
			check.throwsCode(
				() =>
					encodeApng({
						...valid,
						frames: [
							{
								pixels: solidPixels([0, 0, 0, 255], 1),
								delayNum: 1,
								delayDen: 0,
							},
						],
					}),
				"INVALID_ANIMATION_FRAME",
			);
			check.throwsCode(
				() => encodeApng({ ...valid, numPlays: -1 }),
				"INVALID_ANIMATION_FRAME",
			);
		},
	},
	{
		name: "tick delays reduce to exact integer fractions of a second",
		run(check) {
			for (const [ticks, num, den] of [
				[1, 1, 20],
				[2, 1, 10],
				[3, 3, 20],
				[5, 1, 4],
				[10, 1, 2],
				[20, 1, 1],
				[40, 2, 1],
			]) {
				check.deepEqual(ticksToApngDelay(ticks as number), {
					num,
					den,
				});
			}
		},
	},
	{
		name: "integer interpolation blends channels with round-half-up",
		run(check) {
			const from = new Uint8Array([0, 255, 128, 0]);
			const to = new Uint8Array([255, 0, 128, 255]);
			check.deepEqual(
				[...blendFramePixels(from, to, 1, 2)],
				[128, 128, 128, 128],
			);
			check.deepEqual(
				[...blendFramePixels(from, to, 1, 3)],
				[85, 170, 128, 85],
			);
			check.deepEqual([...blendFramePixels(from, to, 0, 3)], [0, 255, 128, 0]);
		},
	},
	{
		name: "nearest scaling duplicates pixels without resampling",
		run(check) {
			const pixels = new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255]);
			const scaled = scaleFramePixels(pixels, 2, 1, 2);
			const row = [
				255, 0, 0, 255, 255, 0, 0, 255, 0, 255, 0, 255, 0, 255, 0, 255,
			];
			check.deepEqual([...scaled], [...row, ...row]);
		},
	},
	{
		name: "preview timeline honours frame order, per-entry time, and interpolation",
		run(check) {
			const colors = [
				solidPixels([255, 0, 0, 255], 1),
				solidPixels([0, 255, 0, 255], 1),
				solidPixels([0, 0, 255, 255], 1),
			];
			const frameSet = createFrameSet(
				colors.map((pixels) => {
					const canvas = createCanvas(1, 1);
					const layer = addLayer(canvas, { id: "base" });
					replaceLayerPixels(canvas, layer.id, pixels);
					return canvas;
				}),
			);
			const animation: McmetaAnimationInfo = {
				present: true,
				frametime: 2,
				interpolate: true,
				frames: [{ index: 2 }, { index: 0, time: 3 }],
				hasExplicitFrames: true,
			};
			const timeline = buildApngPreviewFrames(frameSet, animation, 1);
			const totalTicks = timeline.reduce(
				(sum, frame) => sum + (frame.delayNum * 20) / frame.delayDen,
				0,
			);
			check.equal(
				totalTicks,
				5,
				"interpolated entries still play for their total tick count",
			);
			const plain = buildApngPreviewFrames(
				frameSet,
				{ ...animation, interpolate: false },
				1,
			);
			check.deepEqual(
				plain.map((frame) => [frame.delayNum, frame.delayDen]),
				[
					[1, 10],
					[3, 20],
				],
				"non-interpolated entries keep their full tick delay",
			);
			check.deepEqual(
				timeline.map((frame) => ({
					color: [...frame.pixels],
					delay: [frame.delayNum, frame.delayDen],
					step: frame.blendStep,
					source: frame.sourceIndex,
					next: frame.blendIndex,
				})),
				[
					{
						color: [0, 0, 255, 255],
						delay: [1, 20],
						step: 0,
						source: 2,
						next: undefined,
					},
					{
						color: [128, 0, 128, 255],
						delay: [1, 20],
						step: 1,
						source: 2,
						next: 0,
					},
					{
						color: [255, 0, 0, 255],
						delay: [1, 20],
						step: 0,
						source: 0,
						next: undefined,
					},
					{
						color: [170, 0, 85, 255],
						delay: [1, 20],
						step: 1,
						source: 0,
						next: 2,
					},
					{
						color: [85, 0, 170, 255],
						delay: [1, 20],
						step: 2,
						source: 0,
						next: 2,
					},
				],
			);
		},
	},
];

/** Tiny deterministic byte fingerprint for the determinism case. */
function createHash(bytes: Uint8Array): string {
	let hash = 0x811c9dc5;
	for (const byte of bytes) {
		hash ^= byte;
		hash = Math.imul(hash, 0x01000193) >>> 0;
	}
	return hash.toString(16);
}

/** Exposed so CLI cases can reuse the same independent parser. */
export { crc32 as apngCrc32, parseChunks as parseApngChunks };
