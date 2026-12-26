import { compareCodeUnits, compareFields } from "./order.ts";
import {
	PACK_SYMBOL_KIND_ORDER,
	type PackSymbolKind,
	type SymbolCollision,
	type SymbolCollisionCandidate,
} from "./types.ts";

/**
 * Identifier normalization and collision resolution.
 *
 * Every symbol is offered a readable SCREAMING_SNAKE_CASE candidate built
 * from its namespace, kind, and resource path. Two different assets can
 * normalize to one candidate (`item/foo_bar` and `item/foo/bar`, or the
 * namespaces `my-pack` and `my_pack`); the collision is kept as a record
 * and the later claimant is disambiguated with a numeric suffix, never
 * silently renamed.
 */

/** Identifiers never start with a digit; this stands in for an empty part. */
const EMPTY_SEGMENT = "X";

/**
 * Reduce one name to upper snake case: camel-case humps split, every run of
 * characters outside A-Z0-9 collapses into one underscore, and the edges are
 * trimmed. A hump starts at a lower-case letter, so a digit never splits the
 * token after it and an upper hex code such as `1F600` stays whole. Non-ASCII
 * letters are dropped, so the result is always a legal identifier part.
 */
export function identifierSegment(value: string): string {
	return value
		.replace(/([a-z])([A-Z])/g, "$1_$2")
		.toUpperCase()
		.replace(/[^A-Z0-9]+/g, "_")
		.replace(/^_+|_+$/g, "");
}

/** Join already-normalized parts with underscores into one candidate name. */
export function assembleIdentifier(parts: ReadonlyArray<string>): string {
	const joined = parts
		.map(identifierSegment)
		.filter((part) => part.length > 0)
		.join("_");
	if (joined.length === 0) {
		return EMPTY_SEGMENT;
	}
	return /^[0-9]/.test(joined) ? `_${joined}` : joined;
}

/**
 * Numeric part of an identifier: a minus sign becomes a leading `M`, and
 * the decimal point of a fractional value becomes an underscore.
 */
export function numberToken(value: number): string {
	const negative = value < 0;
	const magnitude = negative ? -value : value;
	const digits = identifierSegment(String(magnitude));
	return negative ? `M${digits}` : digits;
}

/** A symbol (or glyph cell) asking for an identifier. */
export interface IdentifierClaim {
	/** Filled with the resolved identifier. */
	readonly target: { identifier: string };
	readonly baseIdentifier: string;
	readonly symbolKind: PackSymbolKind;
	readonly namespace: string;
	readonly sourcePath: string;
	readonly resourceId: string;
}

function kindRank(kind: PackSymbolKind): number {
	const index = PACK_SYMBOL_KIND_ORDER.indexOf(kind);
	return index < 0 ? PACK_SYMBOL_KIND_ORDER.length : index;
}

function compareClaims(left: IdentifierClaim, right: IdentifierClaim): number {
	const byKind = kindRank(left.symbolKind) - kindRank(right.symbolKind);
	if (byKind !== 0) {
		return byKind;
	}
	return compareFields(
		[left.namespace, left.sourcePath, left.resourceId, left.baseIdentifier],
		[right.namespace, right.sourcePath, right.resourceId, right.baseIdentifier],
	);
}

/**
 * Take the first identifier that is still free, trying the candidate itself
 * and then `_2`, `_3`, … in that order.
 */
function takeIdentifier(base: string, used: Set<string>): string {
	let candidate = base;
	let suffix = 2;
	while (used.has(candidate)) {
		candidate = `${base}_${suffix}`;
		suffix += 1;
	}
	used.add(candidate);
	return candidate;
}

/**
 * Hand every claim an identifier, in a deterministic order: candidates are
 * grouped and walked in byte order, and inside a group the claimants are
 * ordered by kind, namespace, path, and resource id. The first claimant
 * keeps the candidate name. Claims that shared a candidate come back as
 * collision records, ordered by the shared candidate.
 */
export function resolveIdentifiers(
	claims: ReadonlyArray<IdentifierClaim>,
): ReadonlyArray<SymbolCollision> {
	const sorted = [...claims].sort(compareClaims);
	const groups = new Map<string, IdentifierClaim[]>();
	for (const claim of sorted) {
		const group = groups.get(claim.baseIdentifier);
		if (group === undefined) {
			groups.set(claim.baseIdentifier, [claim]);
		} else {
			group.push(claim);
		}
	}
	const candidates = [...groups.keys()].sort(compareCodeUnits);
	const used = new Set<string>();
	const collisions: SymbolCollision[] = [];
	for (const base of candidates) {
		const group = groups.get(base) ?? [];
		const claimants: SymbolCollisionCandidate[] = [];
		for (const claim of group) {
			const identifier = takeIdentifier(base, used);
			claim.target.identifier = identifier;
			claimants.push({
				symbolKind: claim.symbolKind,
				namespace: claim.namespace,
				sourcePath: claim.sourcePath,
				resourceId: claim.resourceId,
				baseIdentifier: claim.baseIdentifier,
				identifier,
			});
		}
		if (claimants.length > 1) {
			collisions.push({
				identifier: base,
				filePath: group[0].sourcePath,
				candidates: claimants,
			});
		}
	}
	return collisions;
}
