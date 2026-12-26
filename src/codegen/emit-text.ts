/**
 * Text helpers shared by the three target emitters: byte accounting, source
 * assembly, and literal escaping.
 *
 * Every emitter writes plain text with \n line endings, so the byte count of a
 * file is the byte count of its text and never depends on the platform. The
 * escaping helpers are pure per language: no target relies on a runtime text
 * encoder, and every non-printable or non-ASCII code unit is written out as
 * an escape, so the generated file compiles whatever source encoding a build
 * uses.
 */

const encoder = new TextEncoder();

const INT32_MIN = -2147483648;
const INT32_MAX = 2147483647;

/** UTF-8 byte length of a text. */
export function utf8ByteLength(text: string): number {
	return encoder.encode(text).byteLength;
}

/** Line count of a text; a trailing newline opens no extra line. */
export function lineCount(text: string): number {
	if (text.length === 0) {
		return 0;
	}
	const breaks = text.split("\n").length - 1;
	return text.endsWith("\n") ? breaks : breaks + 1;
}

/** One generated source file under construction. */
export class SourceBuilder {
	private readonly lines: string[] = [];
	private readonly indentUnit: string;
	private depth = 0;

	constructor(indentUnit: string) {
		this.indentUnit = indentUnit;
	}

	/** Start one nested block. */
	indent(): void {
		this.depth += 1;
	}

	/** Close the innermost block. */
	dedent(): void {
		if (this.depth > 0) {
			this.depth -= 1;
		}
	}

	/** Write one line; an empty text writes a bare line break. */
	line(text: string): void {
		if (text.length === 0) {
			this.lines.push("");
			return;
		}
		this.lines.push(`${this.indentUnit.repeat(this.depth)}${text}`);
	}

	/** Write a blank separator, unless the output is empty or already blank. */
	blank(): void {
		const last = this.lines[this.lines.length - 1];
		if (last === undefined || last.length === 0) {
			return;
		}
		this.lines.push("");
	}

	/** The finished file, with a trailing newline. */
	text(): string {
		return `${this.lines.join("\n")}\n`;
	}
}

/** True when the value fits a signed 32-bit integer exactly. */
export function fitsInt32(value: number): boolean {
	return Number.isInteger(value) && value >= INT32_MIN && value <= INT32_MAX;
}

/** Decimal text of a number; `-0` is written as `0`. */
export function decimalText(value: number): string {
	return String(value === 0 ? 0 : value);
}

/** Decimal integer literal. */
export function intLiteral(value: number): string {
	return decimalText(value);
}

/**
 * Float literal every target accepts. A whole number needs its fraction kept
 * (Kotlin and Rust reject an integer literal where a float is declared), so a
 * plain digit run gains `.0`.
 */
export function floatLiteral(value: number): string {
	const text = decimalText(value);
	return text.includes(".") || text.includes("e") || text.includes("E")
		? text
		: `${text}.0`;
}

/** Hex digits of a code point, upper case, at least four digits. */
export function codePointDigits(codePoint: number): string {
	return codePoint.toString(16).toUpperCase().padStart(4, "0");
}

/** Hex integer literal of a code point, for example `0x0041`. */
export function codePointHexLiteral(codePoint: number): string {
	return `0x${codePointDigits(codePoint)}`;
}

/** Code point label of a comment, for example `U+0041`. */
export function codePointLabel(codePoint: number): string {
	return `U+${codePointDigits(codePoint)}`;
}

/**
 * Reduce a text to one printable ASCII comment line: control characters and
 * line breaks become spaces, runs of spaces collapse, anything outside
 * printable ASCII becomes a question mark so no source encoding setting can
 * break the build.
 */
export function commentText(value: string): string {
	let out = "";
	let pendingSpace = false;
	for (let index = 0; index < value.length; index += 1) {
		const unit = value.charCodeAt(index);
		if (unit <= 0x20 || unit === 0x7f) {
			// A run of spaces, tabs, and breaks collapses to one separator.
			pendingSpace = out.length > 0;
			continue;
		}
		if (pendingSpace) {
			out += " ";
			pendingSpace = false;
		}
		out += unit >= 0x20 && unit <= 0x7e ? value[index] : "?";
	}
	return out;
}

/** Escape one UTF-16 code unit for a Java or Kotlin string literal. */
function bracedEscapeUnit(
	unit: number,
	formFeed: boolean,
	dollar: boolean,
): string {
	if (unit === 0x22) {
		return '\\"';
	}
	if (unit === 0x5c) {
		return "\\\\";
	}
	if (unit === 0x08) {
		return "\\b";
	}
	if (unit === 0x09) {
		return "\\t";
	}
	if (unit === 0x0a) {
		return "\\n";
	}
	if (unit === 0x0d) {
		return "\\r";
	}
	if (unit === 0x0c && formFeed) {
		return "\\f";
	}
	if (unit === 0x24 && dollar) {
		return "\\$";
	}
	if (unit >= 0x20 && unit <= 0x7e) {
		return String.fromCharCode(unit);
	}
	return `\\u${unit.toString(16).toUpperCase().padStart(4, "0")}`;
}

function javaFamilyLiteral(
	value: string,
	formFeed: boolean,
	dollar: boolean,
): string {
	let out = '"';
	for (let index = 0; index < value.length; index += 1) {
		out += bracedEscapeUnit(value.charCodeAt(index), formFeed, dollar);
	}
	return `${out}"`;
}

/**
 * Java string literal. Java already reads `\\f` and has no template syntax,
 * so only the standard escapes and a `\\uXXXX` escape per remaining code unit
 * are needed; a supplementary character comes out as its two surrogates.
 */
export function javaStringLiteral(value: string): string {
	return javaFamilyLiteral(value, true, false);
}

/**
 * Kotlin string literal. Kotlin has no `\\f` escape and reads `$` as the
 * start of a template, so a form feed is written as `\\u000C` and a dollar
 * sign is escaped.
 */
export function kotlinStringLiteral(value: string): string {
	return javaFamilyLiteral(value, false, true);
}

/**
 * Rust string literal. Rust strings are UTF-8 and cannot hold a lone
 * surrogate, so a code point is escaped as `u{...}` unless it is printable
 * ASCII, and a surrogate that should not exist becomes U+FFFD.
 */
export function rustStringLiteral(value: string): string {
	let out = '"';
	for (const character of value) {
		const codePoint = character.codePointAt(0);
		if (codePoint === undefined) {
			continue;
		}
		if (codePoint === 0x22) {
			out += '\\"';
		} else if (codePoint === 0x5c) {
			out += "\\\\";
		} else if (codePoint === 0x09) {
			out += "\\t";
		} else if (codePoint === 0x0a) {
			out += "\\n";
		} else if (codePoint === 0x0d) {
			out += "\\r";
		} else if (codePoint >= 0x20 && codePoint <= 0x7e) {
			out += character;
		} else if (codePoint >= 0xd800 && codePoint <= 0xdfff) {
			out += "\\u{FFFD}";
		} else {
			out += `\\u{${codePoint.toString(16).toUpperCase()}}`;
		}
	}
	return `${out}"`;
}
