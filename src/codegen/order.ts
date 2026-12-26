/**
 * Ordering helpers. Every listing the extraction layer returns is sorted by
 * UTF-16 code units, never by locale and never in `readdir` order.
 */

/**
 * Byte order, not locale order. `src/pack/skeleton.ts` carries the same
 * comparator; the copy here is local so this layer pulls in no canvas or
 * codec import just to sort a string.
 */
export function compareCodeUnits(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Lexicographic comparison of record keys: the first field that differs
 * decides, and a shorter record sorts before a longer one it prefixes.
 */
export function compareFields(
	left: ReadonlyArray<string>,
	right: ReadonlyArray<string>,
): number {
	const shared = left.length < right.length ? left.length : right.length;
	for (let index = 0; index < shared; index += 1) {
		const result = compareCodeUnits(left[index], right[index]);
		if (result !== 0) {
			return result;
		}
	}
	return left.length - right.length;
}
