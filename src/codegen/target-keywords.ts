/**
 * Reserved words of the three code generation targets.
 *
 * Only words a compiler refuses as a declaration name are listed. Contextual
 * words (Java's `var` and `record`, Kotlin's `data` and `value`, Rust's
 * `union`) stay legal identifiers, so a constant that happens to collide with
 * one is left alone rather than renamed.
 */

import type { CodegenTarget } from "./emit-types.ts";

const JAVA_RESERVED: ReadonlyArray<string> = [
	"abstract",
	"assert",
	"boolean",
	"break",
	"byte",
	"case",
	"catch",
	"char",
	"class",
	"const",
	"continue",
	"default",
	"do",
	"double",
	"else",
	"enum",
	"extends",
	"final",
	"finally",
	"float",
	"for",
	"goto",
	"if",
	"implements",
	"import",
	"instanceof",
	"int",
	"interface",
	"long",
	"native",
	"new",
	"package",
	"private",
	"protected",
	"public",
	"return",
	"short",
	"static",
	"strictfp",
	"super",
	"switch",
	"synchronized",
	"this",
	"throw",
	"throws",
	"transient",
	"try",
	"void",
	"volatile",
	"while",
	// Literals, which a compiler also refuses as a declaration name.
	"true",
	"false",
	"null",
	// The single underscore is a keyword since Java 9.
	"_",
];

const KOTLIN_RESERVED: ReadonlyArray<string> = [
	"as",
	"break",
	"class",
	"continue",
	"do",
	"else",
	"false",
	"for",
	"fun",
	"if",
	"in",
	"interface",
	"is",
	"null",
	"object",
	"package",
	"return",
	"super",
	"this",
	"throw",
	"true",
	"try",
	"typealias",
	"typeof",
	"val",
	"var",
	"when",
	"while",
	"_",
];

const RUST_RESERVED: ReadonlyArray<string> = [
	"as",
	"async",
	"await",
	"break",
	"const",
	"continue",
	"crate",
	"dyn",
	"else",
	"enum",
	"extern",
	"false",
	"fn",
	"for",
	"if",
	"impl",
	"in",
	"let",
	"loop",
	"match",
	"mod",
	"move",
	"mut",
	"pub",
	"ref",
	"return",
	"self",
	"Self",
	"static",
	"struct",
	"super",
	"trait",
	"true",
	"type",
	"unsafe",
	"use",
	"where",
	"while",
	// Reserved for future use, plus the 2024 edition's `gen`.
	"abstract",
	"become",
	"box",
	"do",
	"final",
	"gen",
	"macro",
	"override",
	"priv",
	"try",
	"typeof",
	"unsized",
	"virtual",
	"yield",
	"_",
];

/** Words Java refuses as a declaration name. */
export const JAVA_KEYWORDS: ReadonlySet<string> = new Set(JAVA_RESERVED);

/** Words Kotlin refuses as a declaration name. */
export const KOTLIN_KEYWORDS: ReadonlySet<string> = new Set(KOTLIN_RESERVED);

/** Words Rust refuses as a declaration name. */
export const RUST_KEYWORDS: ReadonlySet<string> = new Set(RUST_RESERVED);

/** The reserved words of one target. */
export function targetKeywords(target: CodegenTarget): ReadonlySet<string> {
	if (target === "java") {
		return JAVA_KEYWORDS;
	}
	if (target === "kotlin") {
		return KOTLIN_KEYWORDS;
	}
	return RUST_KEYWORDS;
}
