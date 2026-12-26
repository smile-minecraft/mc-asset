/**
 * Identifier scrubbing, reserved-word escaping, and per-block uniqueness.
 *
 * The extraction layer already hands out SCREAMING_SNAKE_CASE identifiers that
 * are unique across the whole pack, so a generated constant normally keeps its
 * name untouched. This module is the guard that makes the promise hold for a
 * hand-built index too: a name is reduced to identifier characters, a reserved
 * word gains a trailing underscore, and two constants that would collide in
 * one block are separated by a numeric suffix in allocation order.
 */

import type { CodegenTarget } from "./emit-types.ts";
import { targetKeywords } from "./target-keywords.ts";

/** Stands in for a name that holds no identifier character at all. */
const EMPTY_IDENTIFIER = "X";

/** Identifier characters only. */
const IDENTIFIER_CHARACTERS = /^\w+$/;

/** True when a name is already an identifier a target accepts. */
function isPlainName(name: string): boolean {
	return IDENTIFIER_CHARACTERS.test(name) && !/^[0-9]/.test(name);
}

/**
 * Reduce a name to identifier characters: every run of anything else becomes
 * one underscore, the edges are trimmed, and a leading digit gains a leading
 * underscore. The result can be empty.
 */
export function scrubIdentifier(name: string): string {
	const trimmed = name.replace(/[^\w]+/g, "_").replace(/^_+|_+$/g, "");
	if (trimmed.length === 0) {
		return "";
	}
	return /^[0-9]/.test(trimmed) ? `_${trimmed}` : trimmed;
}

/** Scrub a name, standing in for an empty result so the name stays usable. */
export function identifierBody(name: string): string {
	const scrubbed = scrubIdentifier(name);
	return scrubbed.length === 0 ? EMPTY_IDENTIFIER : scrubbed;
}

/**
 * Escape a name into an identifier the target accepts. A name that is already
 * legal and unreserved comes back unchanged; a reserved word gains a trailing
 * underscore, which is legal in all three targets and is itself never a
 * reserved word; anything else is scrubbed first. The function is idempotent,
 * so escaping an escaped name changes nothing.
 */
export function escapeIdentifier(target: CodegenTarget, name: string): string {
	const reserved = targetKeywords(target);
	if (isPlainName(name) && !reserved.has(name)) {
		return name;
	}
	const body = identifierBody(name);
	return reserved.has(body) ? `${body}_` : body;
}

/** Hands out one legal, unique identifier per claim inside a single block. */
export interface IdentifierAllocator {
	/**
	 * Allocate the identifier for one candidate name: the escaped candidate
	 * itself when it is still free, otherwise the candidate with the first free
	 * numeric suffix, `_2`, `_3`, and so on.
	 */
	allocate(desired: string): string;
}

/** A fresh allocator for one constant block of one target. */
export function createIdentifierAllocator(
	target: CodegenTarget,
): IdentifierAllocator {
	const used = new Set<string>();
	return {
		allocate(desired: string): string {
			const base = escapeIdentifier(target, desired);
			let candidate = base;
			let suffix = 2;
			while (used.has(candidate)) {
				candidate = `${base}_${suffix}`;
				suffix += 1;
			}
			used.add(candidate);
			return candidate;
		},
	};
}
