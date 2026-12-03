import {
	addLayer,
	createCanvas,
	replaceLayerPixels,
} from "../../src/core/canvas.ts";
import { McAssetError } from "../../src/core/errors.ts";
import type { PixelCanvas } from "../../src/core/types.ts";
import { decodePng, encodePng, flattenCanvas } from "../../src/io/png.ts";
import { optimizePng } from "../../src/io/png-optimize.ts";
import { inflateZipEntry, parseZipArchive } from "../../src/io/zip-read.ts";
import { writeZip, type ZipWriteEntry } from "../../src/io/zip-write.ts";
import {
	bytes,
	chance,
	createRng,
	forSeeds,
	nextByte,
	nextInt,
	shuffle,
} from "../support/property.ts";

/** Runner-agnostic assertion surface, as used by the other dual-entry suites. */
export interface IoPropertyCheck {
	equal(actual: unknown, expected: unknown, message?: string): void;
	deepEqual(actual: unknown, expected: unknown, message?: string): void;
	ok(value: unknown, message?: string): void;
	fail(message: string): never;
}

export interface IoPropertyCase {
	name: string;
	run(check: IoPropertyCheck): void;
}

/** Fixed seed count and a cap well inside the documented 4096-edge canvas limit. */
const SEED_COUNT = 24;
const MAX_EDGE = 32;

/** Names are listed in UTF-8 byte order, the order writeZip promises. */
const ZIP_NAMES = ["a.txt", "b.txt", "dir/c.txt", "z.txt", "á.txt"] as const;

/** Codes documented for PNG decode and auto optimization of malformed inputs. */
const PNG_REJECTION_CODES = new Set([
	"UNSUPPORTED_IMAGE_FORMAT",
	"INVALID_DIMENSION",
	"RESOURCE_LIMIT_EXCEEDED",
]);

function asArray(input: Uint8Array): number[] {
	return Array.from(input);
}

function seededCanvas(seed: number): {
	canvas: PixelCanvas;
	pixels: Uint8Array;
} {
	const rng = createRng(seed);
	const width = nextInt(rng, 1, MAX_EDGE);
	const height = nextInt(rng, 1, MAX_EDGE);
	const pixels = new Uint8Array(width * height * 4);
	if (chance(rng, 1, 3)) {
		const color = [nextByte(rng), nextByte(rng), nextByte(rng), nextByte(rng)];
		for (let index = 0; index < pixels.length; index += 4) {
			pixels[index] = color[0] as number;
			pixels[index + 1] = color[1] as number;
			pixels[index + 2] = color[2] as number;
			pixels[index + 3] = color[3] as number;
		}
	} else {
		for (let index = 0; index < pixels.length; index += 1)
			pixels[index] = nextByte(rng);
	}
	const canvas = createCanvas(width, height);
	const layer = addLayer(canvas, { id: "base" });
	replaceLayerPixels(canvas, layer.id, pixels);
	return { canvas, pixels };
}

/** A mutated buffer may still decode; any throw must be a documented McAssetError. */
function expectDocumentedRejection(
	check: IoPropertyCheck,
	run: () => unknown,
	label: string,
): void {
	let caught: unknown;
	try {
		run();
	} catch (error) {
		caught = error;
	}
	if (caught === undefined) return;
	check.ok(
		caught instanceof McAssetError,
		`${label}: non-Error ${String(caught)}`,
	);
	if (!(caught instanceof McAssetError)) return;
	check.ok(
		PNG_REJECTION_CODES.has(caught.code),
		`${label}: undocumented code ${caught.code}`,
	);
}

function seededZipEntries(rng: ReturnType<typeof createRng>): ZipWriteEntry[] {
	const names = shuffle(rng, ZIP_NAMES).slice(
		0,
		nextInt(rng, 1, ZIP_NAMES.length),
	);
	return names.map((name) => ({ name, data: bytes(rng, nextInt(rng, 0, 48)) }));
}

export const IO_PROPERTY_CASES: readonly IoPropertyCase[] = [
	{
		name: "png encode, decode, flatten preserves every RGBA byte",
		run(check) {
			forSeeds(SEED_COUNT, (seed) => {
				const { canvas, pixels } = seededCanvas(seed);
				const encoded = encodePng(canvas);
				const decoded = decodePng(encoded);
				check.equal(decoded.canvas.width, canvas.width, `width seed ${seed}`);
				check.equal(
					decoded.canvas.height,
					canvas.height,
					`height seed ${seed}`,
				);
				check.deepEqual(
					asArray(flattenCanvas(decoded.canvas)),
					asArray(pixels),
					`pixels seed ${seed}`,
				);
			});
		},
	},
	{
		name: "auto optimization keeps pixels, keeps declined bytes, and only shrinks",
		run(check) {
			forSeeds(SEED_COUNT, (seed) => {
				const { canvas, pixels } = seededCanvas(seed);
				const input = encodePng(canvas);
				const result = optimizePng(input);
				check.deepEqual(
					asArray(flattenCanvas(decodePng(result.bytes).canvas)),
					asArray(pixels),
					`pixels seed ${seed}`,
				);
				const status = result.report.status;
				check.ok(
					status === "optimized" || status === "unchanged",
					`unexpected status ${status} at seed ${seed}`,
				);
				const selected = result.report.candidates.filter(
					(candidate) => candidate.selected,
				).length;
				if (status === "unchanged") {
					check.deepEqual(
						asArray(result.bytes),
						asArray(input),
						`unchanged must return source bytes at seed ${seed}`,
					);
					check.equal(result.report.savedBytes, 0, `savings seed ${seed}`);
					check.equal(selected, 0, `no candidate selected seed ${seed}`);
				} else {
					check.ok(
						result.bytes.length < input.length,
						`optimized output must be smaller at seed ${seed}`,
					);
					check.equal(
						result.report.savedBytes,
						input.length - result.bytes.length,
						`savings seed ${seed}`,
					);
					check.equal(selected, 1, `one candidate selected seed ${seed}`);
				}
			});
		},
	},
	{
		name: "forced rgba conversion stays exact and decodes to the same pixels",
		run(check) {
			forSeeds(SEED_COUNT, (seed) => {
				const { canvas, pixels } = seededCanvas(seed);
				const input = encodePng(canvas);
				const result = optimizePng(input, { mode: "rgba" });
				check.equal(result.report.status, "converted", `status seed ${seed}`);
				check.deepEqual(
					asArray(flattenCanvas(decodePng(result.bytes).canvas)),
					asArray(pixels),
					`pixels seed ${seed}`,
				);
				check.equal(
					result.report.candidates.length,
					1,
					`candidates seed ${seed}`,
				);
				check.equal(
					result.report.candidates[0]?.selected,
					true,
					`selection seed ${seed}`,
				);
			});
		},
	},
	{
		name: "malformed PNG bytes reject only with documented McAssetError codes",
		run(check) {
			const valid = encodePng(seededCanvas(0xc0ffee).canvas);
			forSeeds(SEED_COUNT, (seed) => {
				const rng = createRng(seed);
				const truncated = chance(rng, 1, 2);
				let mutated = valid.slice();
				if (truncated) {
					mutated = valid.slice(0, nextInt(rng, 0, valid.length - 1));
				} else {
					const flips = nextInt(rng, 1, 3);
					for (let index = 0; index < flips; index += 1) {
						const at = nextInt(rng, 0, mutated.length - 1);
						mutated[at] = (mutated[at] as number) ^ (1 << nextInt(rng, 0, 7));
					}
				}
				const before = asArray(mutated);
				expectDocumentedRejection(
					check,
					() => decodePng(mutated),
					`decodePng seed ${seed}`,
				);
				expectDocumentedRejection(
					check,
					() => optimizePng(mutated),
					`optimizePng seed ${seed}`,
				);
				check.deepEqual(asArray(mutated), before, `input mutated seed ${seed}`);
			});
		},
	},
	{
		name: "zip round-trip keeps names, contents and byte-sorted order",
		run(check) {
			forSeeds(SEED_COUNT, (seed) => {
				const rng = createRng(seed);
				const entries = seededZipEntries(rng);
				const names = entries.map((entry) => entry.name);
				const archive = parseZipArchive(writeZip(entries));
				const expectedNames = ZIP_NAMES.filter((name) => names.includes(name));
				check.deepEqual(
					archive.entries.map((entry) => entry.name),
					expectedNames,
					`order seed ${seed}`,
				);
				for (const entry of entries) {
					const matches = archive.entries.filter(
						(candidate) => candidate.name === entry.name,
					);
					check.equal(matches.length, 1, `count ${entry.name} seed ${seed}`);
					const match = matches[0];
					if (match === undefined) {
						check.fail(`missing ${entry.name} at seed ${seed}`);
						return;
					}
					check.equal(match.compressMethod, 8, `method seed ${seed}`);
					check.equal(match.encrypted, false, `encryption seed ${seed}`);
					check.equal(
						match.uncompressedSize,
						entry.data.length,
						`size seed ${seed}`,
					);
					check.deepEqual(
						asArray(inflateZipEntry(archive, match)),
						asArray(entry.data),
						`content ${entry.name} seed ${seed}`,
					);
				}
			});
		},
	},
	{
		name: "duplicate zip names are written and read as separate entries",
		run(check) {
			forSeeds(SEED_COUNT, (seed) => {
				const rng = createRng(seed);
				const first = bytes(rng, nextInt(rng, 0, 16));
				const second = bytes(rng, nextInt(rng, 0, 16));
				const extra = bytes(rng, nextInt(rng, 0, 16));
				const entries: ZipWriteEntry[] = [
					{ name: "dup.txt", data: first },
					{ name: "z.txt", data: extra },
					{ name: "dup.txt", data: second },
				];
				const archive = parseZipArchive(writeZip(entries));
				check.deepEqual(
					archive.entries.map((entry) => entry.name),
					["dup.txt", "dup.txt", "z.txt"],
					`order seed ${seed}`,
				);
				const dups = archive.entries.filter(
					(entry) => entry.name === "dup.txt",
				);
				check.equal(dups.length, 2, `duplicate count seed ${seed}`);
				const actual = dups
					.map((entry) => asArray(inflateZipEntry(archive, entry)).join(","))
					.sort();
				const expected = [first, second]
					.map((data) => asArray(data).join(","))
					.sort();
				check.deepEqual(actual, expected, `duplicate contents seed ${seed}`);
			});
		},
	},
	{
		name: "a wrong local CRC field does not change the documented read result",
		run(check) {
			forSeeds(SEED_COUNT, (seed) => {
				const rng = createRng(seed);
				const data = bytes(rng, nextInt(rng, 1, 32));
				const entries: ZipWriteEntry[] = [{ name: "a.txt", data }];
				const archive = parseZipArchive(writeZip(entries));
				const entry = archive.entries[0];
				if (entry === undefined) {
					check.fail(`missing entry at seed ${seed}`);
					return;
				}
				// The local header stores CRC at byte 14; existing zip fixtures use CRC 0.
				const at = entry.localHeaderOffset + 14 + nextInt(rng, 0, 3);
				const mutated = writeZip(entries).slice();
				mutated[at] = (mutated[at] as number) ^ 0xff;
				const reread = parseZipArchive(mutated);
				check.deepEqual(
					reread.entries.map((candidate) => candidate.name),
					["a.txt"],
					`names seed ${seed}`,
				);
				const rereadEntry = reread.entries[0];
				if (rereadEntry === undefined) {
					check.fail(`missing reread entry at seed ${seed}`);
					return;
				}
				check.deepEqual(
					asArray(inflateZipEntry(reread, rereadEntry)),
					asArray(data),
					`content seed ${seed}`,
				);
			});
		},
	},
	{
		name: "encoding, optimizing and zipping the same inputs repeat byte for byte",
		run(check) {
			forSeeds(SEED_COUNT, (seed) => {
				const rng = createRng(seed);
				const { canvas } = seededCanvas(seed);
				const first = encodePng(canvas);
				const second = encodePng(canvas);
				check.deepEqual(asArray(first), asArray(second), `png seed ${seed}`);
				check.deepEqual(
					asArray(optimizePng(first).bytes),
					asArray(optimizePng(first).bytes),
					`optimize seed ${seed}`,
				);
				const entries = seededZipEntries(rng);
				check.deepEqual(
					asArray(writeZip(entries)),
					asArray(writeZip(entries)),
					`zip seed ${seed}`,
				);
			});
		},
	},
];
