import {
	bytes,
	chance,
	createRng,
	forSeeds,
	nextByte,
	nextInt,
	nextUint32,
	pick,
	shuffle,
	string,
} from "./property.ts";

/** Runner-agnostic assertion surface: bun:test and node:test adapt to this. */
export interface PropertyCheck {
	equal(actual: unknown, expected: unknown, message?: string): void;
	deepEqual(actual: unknown, expected: unknown, message?: string): void;
	ok(value: unknown, message?: string): void;
	fail(message: string): never;
}

export interface PropertyCase {
	name: string;
	run(check: PropertyCheck): void;
}

/** Assert that `run` throws an Error whose message mentions `mentions`. */
function expectThrows(
	check: PropertyCheck,
	run: () => unknown,
	mentions: string,
	label: string,
): void {
	let threw: unknown;
	try {
		run();
	} catch (error) {
		threw = error;
	}
	if (threw === undefined) {
		check.fail(`${label}: expected a throw`);
		return;
	}
	check.ok(
		threw instanceof Error && threw.message.includes(mentions),
		`${label}: wrong error ${String(threw)}`,
	);
}

export const PROPERTY_CASES: readonly PropertyCase[] = [
	{
		name: "same seed produces the same sequence and different seeds diverge",
		run(check) {
			const left = createRng(42);
			const right = createRng(42);
			const first: number[] = [];
			const second: number[] = [];
			for (let index = 0; index < 32; index += 1) {
				first.push(nextUint32(left));
				second.push(nextUint32(right));
			}
			check.deepEqual(first, second, "same seed diverged");

			const other = createRng(43);
			const third = Array.from({ length: 32 }, () => nextUint32(other));
			check.ok(
				third.some((value, index) => value !== first[index]),
				"different seeds produced the same 32-value prefix",
			);
		},
	},
	{
		name: "zero seed is remapped and never sticks",
		run(check) {
			const rng = createRng(0);
			const values = Array.from({ length: 8 }, () => nextUint32(rng));
			check.ok(
				values.some((value) => value !== 0),
				"zero seed produced only zeroes",
			);
			check.ok(new Set(values).size > 1, "zero seed repeated one value");
		},
	},
	{
		name: "nextInt stays inside every requested range",
		run(check) {
			const ranges: readonly (readonly [number, number])[] = [
				[0, 0],
				[0, 1],
				[-5, 5],
				[-1000, -999],
				[0, 255],
				[-2147483648, 2147483647],
			];
			forSeeds(20, (seed) => {
				const rng = createRng(seed);
				for (const [min, max] of ranges) {
					for (let draw = 0; draw < 16; draw += 1) {
						const value = nextInt(rng, min, max);
						check.ok(
							value >= min && value <= max,
							`nextInt(${min}, ${max}) drew ${value} at seed ${seed}`,
						);
					}
				}
			});
		},
	},
	{
		name: "nextInt rejects an inverted or non-integer range",
		run(check) {
			const rng = createRng(7);
			expectThrows(
				check,
				() => nextInt(rng, 5, 4),
				"nextInt",
				"inverted range",
			);
			expectThrows(
				check,
				() => nextInt(rng, 0.5, 2),
				"nextInt",
				"non-integer bound",
			);
		},
	},
	{
		name: "nextByte, bytes, and string stay in their declared ranges",
		run(check) {
			forSeeds(20, (seed) => {
				const rng = createRng(seed);
				const length = nextInt(rng, 0, 64);
				const raw = bytes(rng, length);
				check.equal(raw.length, length, `bytes length at seed ${seed}`);
				for (const value of raw)
					check.ok(value >= 0 && value <= 255, "byte out of range");

				const text = string(rng, length, "abcXYZ019_-");
				check.equal(text.length, length, `string length at seed ${seed}`);
				for (const char of text)
					check.ok("abcXYZ019_-".includes(char), `unexpected char ${char}`);

				for (let draw = 0; draw < 16; draw += 1) {
					const value = nextByte(rng);
					check.ok(value >= 0 && value <= 255, "nextByte out of range");
				}
			});
		},
	},
	{
		name: "chance honors the 0/1 edge cases and rejects bad ratios",
		run(check) {
			const rng = createRng(111);
			for (let draw = 0; draw < 64; draw += 1) {
				check.equal(chance(rng, 0, 5), false, "0/5 must be false");
				check.equal(chance(rng, 5, 5), true, "5/5 must be true");
			}
			expectThrows(
				check,
				() => chance(rng, 6, 5),
				"chance",
				"numerator > denominator",
			);
			expectThrows(
				check,
				() => chance(rng, 0, 0),
				"chance",
				"zero denominator",
			);
		},
	},
	{
		name: "pick and shuffle are deterministic permutations",
		run(check) {
			const items = ["a", "b", "c", "d", "e", "f"] as const;
			const left = shuffle(createRng(99), items);
			const right = shuffle(createRng(99), items);
			check.deepEqual(left, right, "shuffle diverged for the same seed");
			check.deepEqual(
				[...left].sort(),
				[...items].sort(),
				"shuffle did not preserve the elements",
			);
			check.deepEqual(items, ["a", "b", "c", "d", "e", "f"], "input mutated");

			const pickRng = createRng(5);
			for (let draw = 0; draw < 32; draw += 1)
				check.ok(items.includes(pick(pickRng, items)), "pick escaped");
			expectThrows(check, () => pick(pickRng, []), "pick", "empty array");
		},
	},
	{
		name: "forSeeds walks a fixed list and reports the failing seed",
		run(check) {
			const seen: number[] = [];
			forSeeds(5, (seed) => {
				seen.push(seed);
			});
			check.equal(seen.length, 5, "forSeeds visited the wrong count");
			check.equal(
				new Set(seen).size,
				seen.length,
				"forSeeds repeated a seed inside one walk",
			);

			const target = seen[3] as number;
			const replay: number[] = [];
			let caught: unknown;
			try {
				forSeeds(5, (seed) => {
					replay.push(seed);
					if (seed === target) throw new Error("boom");
				});
			} catch (error) {
				caught = error;
			}
			check.deepEqual(
				replay,
				seen.slice(0, 4),
				"forSeeds did not replay the same prefix",
			);
			check.ok(
				caught instanceof Error &&
					caught.message.includes(`seed ${target}`) &&
					caught.message.includes("boom"),
				"forSeeds did not report the failing seed",
			);
			check.ok(
				caught instanceof Error &&
					caught.cause instanceof Error &&
					caught.cause.message === "boom",
				"forSeeds did not keep the original error as the cause",
			);
		},
	},
];
