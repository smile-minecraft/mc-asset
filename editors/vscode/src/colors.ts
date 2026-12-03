/**
 * Palette color locations for the inline color decorator. Pure string
 * logic shared by the extension host and its tests: no VS Code import.
 */

export interface PaletteColor {
	/** Zero-based line of the palette entry. */
	readonly line: number;
	/** Zero-based character range of the color literal on that line. */
	readonly start: number;
	readonly end: number;
	readonly r: number;
	readonly g: number;
	readonly b: number;
	readonly a: number;
}

const ENTRY = /^(\s*[^\s=]+\s*=\s*)(transparent|#[0-9A-Fa-f]{6}(?:[0-9A-Fa-f]{2})?)(?=\s|$)/;
const SECTION = /^\s*\[([^\]]*)\]\s*$/;

function hexByte(text: string, offset: number): number {
	return Number.parseInt(text.slice(offset, offset + 2), 16);
}

/** Every color literal inside the `[palette]` section of a .mcpx or .grid text. */
export function findPaletteColors(text: string): PaletteColor[] {
	const colors: PaletteColor[] = [];
	let inPalette = false;
	const lines = text.split("\n");
	for (let line = 0; line < lines.length; line += 1) {
		const raw = (lines[line] ?? "").replace(/\r$/, "");
		const section = SECTION.exec(raw);
		if (section !== null) {
			inPalette = (section[1] ?? "").trim() === "palette";
			continue;
		}
		if (!inPalette) continue;
		const match = ENTRY.exec(raw);
		if (match === null) continue;
		const prefix = match[1] ?? "";
		const literal = match[2] ?? "";
		const start = prefix.length;
		const end = start + literal.length;
		if (literal === "transparent") {
			colors.push({ line, start, end, r: 0, g: 0, b: 0, a: 0 });
			continue;
		}
		colors.push({
			line,
			start,
			end,
			r: hexByte(literal, 1),
			g: hexByte(literal, 3),
			b: hexByte(literal, 5),
			a: literal.length === 9 ? hexByte(literal, 7) : 255,
		});
	}
	return colors;
}

/** Canonical `#RRGGBBAA`, matching what the `.mcpx` serializer writes. */
export function formatHexColor(r: number, g: number, b: number, a: number): string {
	return `#${[r, g, b, a]
		.map((value) => Math.max(0, Math.min(255, value)).toString(16).padStart(2, "0"))
		.join("")
		.toUpperCase()}`;
}

/** VS Code colors are 0..1 floats; palette channels are integers. */
export function toByte(unit: number): number {
	return Math.max(0, Math.min(255, Math.round(unit * 255)));
}
