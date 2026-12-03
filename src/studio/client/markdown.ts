/**
 * A small Markdown reader for README-style files: headings, paragraphs,
 * fenced code, lists, block quotes, rules, and inline code / strong /
 * emphasis / links. It never interprets HTML: every character of the source
 * ends up in a text node, so `<script>` shows as text and never runs. The
 * renderer only calls `createElement` with a fixed tag list and
 * `createTextNode`; it never assigns markup.
 */

export type MdInline =
	| { readonly kind: "text" | "code" | "strong" | "em"; readonly text: string }
	| { readonly kind: "link"; readonly text: string; readonly href: string };

export type MdBlock =
	| {
			readonly kind: "heading";
			readonly level: 1 | 2 | 3 | 4 | 5 | 6;
			readonly inline: readonly MdInline[];
	  }
	| { readonly kind: "paragraph"; readonly inline: readonly MdInline[] }
	| { readonly kind: "quote"; readonly inline: readonly MdInline[] }
	| { readonly kind: "code"; readonly lang: string; readonly text: string }
	| {
			readonly kind: "list";
			readonly ordered: boolean;
			readonly items: readonly (readonly MdInline[])[];
	  }
	| { readonly kind: "rule" };

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^`\s]*)/;
const HEADING = /^ {0,3}(#{1,6})(?:\s+(.*?))?\s*$/;
const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const BULLET = /^ {0,3}[-*+]\s+(.*)$/;
const ORDERED = /^ {0,3}\d{1,9}[.)]\s+(.*)$/;
const QUOTE = /^ {0,3}>\s?(.*)$/;

function isBlank(line: string): boolean {
	return line.trim() === "";
}

function startsBlock(line: string): boolean {
	return (
		FENCE.test(line) ||
		HEADING.test(line) ||
		RULE.test(line) ||
		BULLET.test(line) ||
		ORDERED.test(line) ||
		QUOTE.test(line)
	);
}

/** Split Markdown source into blocks. */
export function parseMarkdown(source: string): MdBlock[] {
	const lines = source.replace(/\r\n?/g, "\n").split("\n");
	const blocks: MdBlock[] = [];
	let index = 0;
	while (index < lines.length) {
		const line = lines[index] ?? "";
		if (isBlank(line)) {
			index += 1;
			continue;
		}
		const fence = FENCE.exec(line);
		if (fence !== null) {
			const marker = fence[1] ?? "```";
			const markChar = marker[0] ?? "`";
			const body: string[] = [];
			index += 1;
			while (index < lines.length) {
				const next = lines[index] ?? "";
				const trimmed = next.trim();
				if (
					trimmed.length >= marker.length &&
					trimmed === markChar.repeat(trimmed.length)
				) {
					index += 1;
					break;
				}
				body.push(next);
				index += 1;
			}
			blocks.push({
				kind: "code",
				lang: fence[2] ?? "",
				text: body.join("\n"),
			});
			continue;
		}
		const heading = HEADING.exec(line);
		if (heading !== null) {
			const level = (heading[1]?.length ?? 1) as 1 | 2 | 3 | 4 | 5 | 6;
			const text = (heading[2] ?? "").replace(/\s+#+\s*$/, "");
			blocks.push({ kind: "heading", level, inline: parseInline(text) });
			index += 1;
			continue;
		}
		if (RULE.test(line)) {
			blocks.push({ kind: "rule" });
			index += 1;
			continue;
		}
		const ordered = ORDERED.test(line);
		if (ordered || BULLET.test(line)) {
			const pattern = ordered ? ORDERED : BULLET;
			const items: string[] = [];
			while (index < lines.length) {
				const next = lines[index] ?? "";
				const item = pattern.exec(next);
				if (item !== null) {
					items.push(item[1] ?? "");
				} else if (
					!isBlank(next) &&
					/^\s+/.test(next) &&
					items.length > 0 &&
					!startsBlock(next.trimStart())
				) {
					items[items.length - 1] += ` ${next.trim()}`;
				} else {
					break;
				}
				index += 1;
			}
			blocks.push({
				kind: "list",
				ordered,
				items: items.map((item) => parseInline(item)),
			});
			continue;
		}
		if (QUOTE.test(line)) {
			const parts: string[] = [];
			while (index < lines.length) {
				const quoted = QUOTE.exec(lines[index] ?? "");
				if (quoted === null) break;
				parts.push((quoted[1] ?? "").trim());
				index += 1;
			}
			blocks.push({
				kind: "quote",
				inline: parseInline(parts.filter((part) => part !== "").join(" ")),
			});
			continue;
		}
		const parts: string[] = [];
		while (index < lines.length) {
			const next = lines[index] ?? "";
			if (isBlank(next) || (parts.length > 0 && startsBlock(next))) break;
			parts.push(next.trim());
			index += 1;
		}
		blocks.push({ kind: "paragraph", inline: parseInline(parts.join(" ")) });
	}
	return blocks;
}

/** The next `marker` at or after `from` that is not backslash-escaped. */
function closingMarker(text: string, marker: string, from: number): number {
	let at = text.indexOf(marker, from);
	while (at > 0 && text[at - 1] === "\\") at = text.indexOf(marker, at + 1);
	return at;
}

/** Inline spans: `code`, **strong**, *em* / _em_, [text](href), ![alt](src). */
export function parseInline(text: string): MdInline[] {
	const out: MdInline[] = [];
	let plain = "";
	const flush = (): void => {
		if (plain !== "") out.push({ kind: "text", text: plain });
		plain = "";
	};
	let index = 0;
	while (index < text.length) {
		const char = text[index] ?? "";
		if (char === "\\" && index + 1 < text.length) {
			plain += text[index + 1];
			index += 2;
			continue;
		}
		if (char === "`") {
			let ticks = 1;
			while (text[index + ticks] === "`") ticks += 1;
			const fence = "`".repeat(ticks);
			const end = text.indexOf(fence, index + ticks);
			if (end > index) {
				flush();
				out.push({
					kind: "code",
					text: text.slice(index + ticks, end).trim(),
				});
				index = end + ticks;
				continue;
			}
		}
		if (text.startsWith("**", index) || text.startsWith("__", index)) {
			const marker = text.slice(index, index + 2);
			const end = closingMarker(text, marker, index + 2);
			if (end > index + 2) {
				flush();
				out.push({ kind: "strong", text: text.slice(index + 2, end) });
				index = end + 2;
				continue;
			}
		}
		if ((char === "*" || char === "_") && text[index + 1] !== " ") {
			const end = closingMarker(text, char, index + 1);
			const wordStart =
				char === "*" || index === 0 || /\W/.test(text[index - 1] ?? "");
			if (end > index + 1 && wordStart) {
				flush();
				out.push({ kind: "em", text: text.slice(index + 1, end) });
				index = end + 1;
				continue;
			}
		}
		const image = char === "!" && text[index + 1] === "[";
		if (char === "[" || image) {
			const open = image ? index + 1 : index;
			const close = text.indexOf("](", open);
			const end = close < 0 ? -1 : text.indexOf(")", close + 2);
			if (close > open && end > close) {
				flush();
				const label = text.slice(open + 1, close);
				const href = text.slice(close + 2, end).trim();
				out.push(
					image
						? { kind: "text", text: label }
						: { kind: "link", text: label, href },
				);
				index = end + 1;
				continue;
			}
		}
		plain += char;
		index += 1;
	}
	flush();
	return out;
}

/** Only absolute http(s) links become anchors; anything else stays text. */
export function safeLinkHref(href: string): string | undefined {
	return /^https?:\/\/[^\s]+$/i.test(href) ? href : undefined;
}

/** The only tags the renderer ever creates. */
export const MARKDOWN_TAGS = [
	"article",
	"h1",
	"h2",
	"h3",
	"h4",
	"h5",
	"h6",
	"p",
	"blockquote",
	"pre",
	"code",
	"ul",
	"ol",
	"li",
	"hr",
	"strong",
	"em",
	"a",
] as const;

export type MarkdownTag = (typeof MARKDOWN_TAGS)[number];

/**
 * The slice of `Document` the renderer needs (a fake one in tests): it can
 * only create elements from `MARKDOWN_TAGS`, text nodes, and attributes.
 */
export interface MarkdownDocument<E, T> {
	createElement(tag: MarkdownTag): E;
	createTextNode(text: string): T;
	append(parent: E, children: readonly (E | T)[]): void;
	setAttribute(element: E, name: string, value: string): void;
}

/** Build the DOM for `blocks` with text nodes only. */
export function renderMarkdown<E, T>(
	blocks: readonly MdBlock[],
	doc: MarkdownDocument<E, T>,
): E {
	const element = (tag: MarkdownTag, children: readonly (E | T)[] = []): E => {
		const node = doc.createElement(tag);
		doc.append(node, children);
		return node;
	};
	const text = (value: string): T => doc.createTextNode(value);
	const inline = (spans: readonly MdInline[]): (E | T)[] =>
		spans.map((span) => {
			if (span.kind === "text") return text(span.text);
			if (span.kind === "link") {
				const href = safeLinkHref(span.href);
				if (href === undefined) return text(span.text);
				const anchor = element("a", [text(span.text)]);
				doc.setAttribute(anchor, "href", href);
				doc.setAttribute(anchor, "target", "_blank");
				doc.setAttribute(anchor, "rel", "noopener noreferrer");
				return anchor;
			}
			return element(span.kind, [text(span.text)]);
		});
	const article = doc.createElement("article");
	doc.setAttribute(article, "class", "markdown");
	const add = (child: E): void => doc.append(article, [child]);
	for (const block of blocks) {
		switch (block.kind) {
			case "heading":
				add(element(`h${block.level}`, inline(block.inline)));
				break;
			case "paragraph":
				add(element("p", inline(block.inline)));
				break;
			case "quote":
				add(element("blockquote", inline(block.inline)));
				break;
			case "code": {
				const code = element("code", [text(block.text)]);
				if (block.lang !== "") doc.setAttribute(code, "data-lang", block.lang);
				add(element("pre", [code]));
				break;
			}
			case "list":
				add(
					element(
						block.ordered ? "ol" : "ul",
						block.items.map((item) => element("li", inline(item))),
					),
				);
				break;
			case "rule":
				add(element("hr"));
				break;
		}
	}
	return article;
}
