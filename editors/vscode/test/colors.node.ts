import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { findPaletteColors, formatHexColor, toByte } from "../src/colors.ts";

const MCPX = `mcpx 1

[canvas]
width = 2
height = 1

[palette]
; comment = #FFFFFFFF
. = transparent
R = #E74C3CFF
D = #C0392B role=shadow
gold_edge = #AABBCC80 role=accent

[layer base]
visible = true
opacity = 1.000

[grid]
RD
`;

describe("palette colors", () => {
	it("finds every palette literal with exact ranges and channels", () => {
		const colors = findPaletteColors(MCPX);
		assert.deepEqual(
			colors.map((color) => [color.line, color.start, color.end, color.r, color.g, color.b, color.a]),
			[
				[8, 4, 15, 0, 0, 0, 0],
				[9, 4, 13, 0xe7, 0x4c, 0x3c, 0xff],
				[10, 4, 11, 0xc0, 0x39, 0x2b, 0xff],
				[11, 12, 21, 0xaa, 0xbb, 0xcc, 0x80],
			],
		);
	});

	it("ignores colors outside the palette section and in comments", () => {
		const text = "[palette]\n; X = #FF0000FF\nA = #00FF00\n\n[grid]\nA\n[metadata]\nB = #0000FFFF\n";
		assert.deepEqual(
			findPaletteColors(text).map((color) => color.line),
			[2],
		);
	});

	it("handles CRLF lines and .grid files", () => {
		const text = "[palette]\r\n. = transparent\r\nW = #FFFFFFFF\r\n\r\n[grid]\r\nW.\r\n";
		assert.equal(findPaletteColors(text).length, 2);
	});

	it("formats presentations as canonical uppercase #RRGGBBAA", () => {
		assert.equal(formatHexColor(231, 76, 60, 255), "#E74C3CFF");
		assert.equal(formatHexColor(0, 0, 0, 0), "#00000000");
		assert.equal(toByte(1), 255);
		assert.equal(toByte(0.5), 128);
		assert.equal(toByte(-1), 0);
	});
});
