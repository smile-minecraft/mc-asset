/**
 * Deterministic property-test helpers.
 *
 * The suites run under both Bun and Node, and unseeded randomness is forbidden
 * in `src/` and `tests/`, so every generated case must be reproducible from a
 * seed. A xorshift32 generator keeps the sequence integer-only and identical
 * across runtimes; `forSeeds` walks a fixed seed list and reports the seed
 * that failed.
 */

export interface Rng {
	/** Current xorshift32 state; never zero for a live generator. */
	state: number;
}

const XORSHIFT_DEFAULT_SEED = 0x9e3779b9;
const SEED_STEP = 0x9e3779b9;

/** Create a generator from any 32-bit seed; zero is remapped, never stuck. */
export function createRng(seed: number): Rng {
	const unsigned = seed >>> 0;
	return { state: unsigned === 0 ? XORSHIFT_DEFAULT_SEED : unsigned };
}

/** Draw the next 32-bit unsigned value. */
export function nextUint32(rng: Rng): number {
	let x = rng.state >>> 0;
	x ^= x << 13;
	x >>>= 0;
	x ^= x >>> 17;
	x ^= x << 5;
	x >>>= 0;
	rng.state = x;
	return x;
}

/** Draw an integer in `[minInclusive, maxInclusive]`. */
export function nextInt(
	rng: Rng,
	minInclusive: number,
	maxInclusive: number,
): number {
	if (
		!Number.isSafeInteger(minInclusive) ||
		!Number.isSafeInteger(maxInclusive) ||
		maxInclusive < minInclusive
	) {
		throw new Error(
			`nextInt needs safe integers with max >= min, got ${minInclusive}..${maxInclusive}`,
		);
	}
	const span = maxInclusive - minInclusive + 1;
	return minInclusive + (nextUint32(rng) % span);
}

/** Draw one byte. */
export function nextByte(rng: Rng): number {
	return nextUint32(rng) & 0xff;
}

/** Draw a boolean with `numerator / denominator` probability. */
export function chance(
	rng: Rng,
	numerator: number,
	denominator: number,
): boolean {
	if (
		!Number.isSafeInteger(numerator) ||
		!Number.isSafeInteger(denominator) ||
		denominator <= 0 ||
		numerator < 0 ||
		numerator > denominator
	) {
		throw new Error(
			`chance needs 0 <= numerator <= denominator, got ${numerator}/${denominator}`,
		);
	}
	if (numerator === 0) return false;
	if (numerator === denominator) return true;
	return nextInt(rng, 0, denominator - 1) < numerator;
}

/** Pick one element; the array must not be empty. */
export function pick<T>(rng: Rng, items: readonly T[]): T {
	if (items.length === 0) throw new Error("pick needs a non-empty array");
	return items[nextInt(rng, 0, items.length - 1)] as T;
}

/** Return a shuffled copy (Fisher-Yates) and leave the input untouched. */
export function shuffle<T>(rng: Rng, items: readonly T[]): T[] {
	const result = items.slice();
	for (let index = result.length - 1; index > 0; index -= 1) {
		const swap = nextInt(rng, 0, index);
		const held = result[index] as T;
		result[index] = result[swap] as T;
		result[swap] = held;
	}
	return result;
}

/** Draw `length` random bytes. */
export function bytes(rng: Rng, length: number): Uint8Array {
	if (!Number.isSafeInteger(length) || length < 0)
		throw new Error(`bytes needs a non-negative length, got ${length}`);
	const result = new Uint8Array(length);
	for (let index = 0; index < length; index += 1) result[index] = nextByte(rng);
	return result;
}

/** Draw a string of `length` characters from `alphabet`. */
export function string(rng: Rng, length: number, alphabet: string): string {
	if (!Number.isSafeInteger(length) || length < 0)
		throw new Error(`string needs a non-negative length, got ${length}`);
	if (alphabet.length === 0)
		throw new Error("string needs a non-empty alphabet");
	const chars: string[] = [];
	for (let index = 0; index < length; index += 1)
		chars.push(alphabet[nextInt(rng, 0, alphabet.length - 1)] as string);
	return chars.join("");
}

/**
 * Run `body` once per deterministic seed. A thrown error is rethrown with the
 * failing seed in the message and the original error attached as the cause.
 */
export function forSeeds(
	count: number,
	body: (seed: number) => void,
	baseSeed = XORSHIFT_DEFAULT_SEED,
): void {
	if (!Number.isSafeInteger(count) || count < 0)
		throw new Error(`forSeeds needs a non-negative count, got ${count}`);
	let seed = baseSeed >>> 0 || XORSHIFT_DEFAULT_SEED;
	for (let index = 0; index < count; index += 1) {
		seed = (seed + SEED_STEP) >>> 0;
		if (seed === 0) seed = XORSHIFT_DEFAULT_SEED;
		try {
			body(seed);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			throw new Error(`property failed at seed ${seed}: ${message}`, {
				cause: error,
			});
		}
	}
}
