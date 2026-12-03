#!/usr/bin/env node
// Deterministic llms metadata generator. Pure Node: only node: builtins.
// llms.txt and llms-full.txt are derived from the English README and docs/;
// edit those sources and re-run `node scripts/generate-llms.mjs` rather than
// editing the generated files by hand. scripts/check-docs.mjs imports
// buildLlms() to prove the committed files are still in sync.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const RAW = "https://raw.githubusercontent.com/smile-minecraft/mc-asset/main/";
const README = "README.md";
const CLI = "docs/cli-surface.md";
const GUIDE = "docs/mcp-guide.md";
const MCP = "docs/mcp-surface.md";
const FORMAT = "docs/mcpx-format.md";
const DOC_PATHS = [README, CLI, GUIDE, MCP, FORMAT];
const sourceCache = new Map();

function source(relativePath) {
	if (!sourceCache.has(relativePath)) {
		sourceCache.set(relativePath, readFileSync(join(ROOT, relativePath), "utf8"));
	}
	return sourceCache.get(relativePath);
}

function normalizeHeading(heading) {
	return heading
		.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/`/g, "")
		.trim()
		.toLowerCase();
}

/** Return the body of one `level` heading, without nested headings of the same or higher level. */
function section(relativePath, title, level = 2) {
	const lines = source(relativePath).split("\n");
	const wanted = normalizeHeading(title);
	let body = null;
	for (let index = 0; index < lines.length; index += 1) {
		const match = /^(#{1,6})[ \t]+(.+?)[ \t]*$/.exec(lines[index]);
		if (match === null) {
			if (body !== null) body.push(lines[index]);
			continue;
		}
		if (body !== null) {
			if (match[1].length <= level) break;
			body.push(lines[index]);
			continue;
		}
		if (match[1].length === level && normalizeHeading(match[2]) === wanted) {
			body = [];
		}
	}
	if (body === null) {
		throw new Error(`${relativePath}: missing section "${title}"`);
	}
	while (body.length > 0 && (body.at(-1).trim() === "" || body.at(-1).trim() === "---")) {
		body.pop();
	}
	while (body.length > 0 && body[0].trim() === "") body.shift();
	return body.join("\n").trim();
}

/** First prose paragraph after the H1, skipping badges, language rows and images. */
function intro(relativePath) {
	let lines = source(relativePath).split("\n");
	if (lines[0]?.trim() === "---") {
		const end = lines.indexOf("---", 1);
		lines = lines.slice(end + 1);
	}
	let paragraph = null;
	for (const line of lines) {
		const trimmed = line.trim();
		if (trimmed === "---" || trimmed.startsWith("#") || trimmed === "") {
			if (paragraph !== null && trimmed === "") break;
			continue;
		}
		if (/^[-*] /.test(trimmed) || trimmed.startsWith("[![") || trimmed.startsWith("[English](") || trimmed.startsWith("![")) {
			continue;
		}
		if (paragraph === null) paragraph = [];
		paragraph.push(trimmed);
	}
	if (paragraph === null) {
		throw new Error(`${relativePath}: missing intro paragraph`);
	}
	return paragraph.join(" ").replace(/\s+/g, " ").trim();
}

function firstSentence(text) {
	const match = /^(.*?[.!?])(?:\s|$)/.exec(text);
	return (match === null ? text : match[1]).replace(/\s+/g, " ").trim();
}

function tableRows(body) {
	return body
		.split("\n")
		.filter((line) => line.trim().startsWith("|"))
		.filter((line) => !/^\|[\s|:-]+\|$/.test(line.trim()))
		.map((line) =>
			line
				.split("|")
				.slice(1, -1)
				.map((cell) => cell.trim()),
		);
}

function tableBlock(body) {
	const lines = body.split("\n");
	const first = lines.findIndex((line) => line.trim().startsWith("|"));
	let last = first;
	for (let index = first; index < lines.length; index += 1) {
		if (lines[index].trim().startsWith("|")) last = index;
		else if (index > first) break;
	}
	if (first === -1) throw new Error("source section has no table");
	return lines.slice(first, last + 1).join("\n");
}

function unquote(cell) {
	return cell.replace(/^`|`$/g, "");
}

/** Point every relative or in-page link at its authoritative English source. */
function externalize(text, relativePath) {
	const dir = posix.dirname(relativePath);
	return text.replace(/\]\(([^)\s]+)\)/g, (whole, target) => {
		if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("//")) return whole;
		const hashIndex = target.indexOf("#");
		const pathPart = hashIndex === -1 ? target : target.slice(0, hashIndex);
		const hash = hashIndex === -1 ? "" : target.slice(hashIndex);
		const resolved = pathPart === "" ? relativePath : posix.normalize(posix.join(dir, pathPart));
		return `](${RAW}${resolved}${hash})`;
	});
}

function render(relativePath, title) {
	return `## ${title}\n\n${externalize(section(relativePath, title), relativePath)}`;
}

function toolNames() {
	return tableRows(section(MCP, "Tools"))
		.slice(1)
		.map((row) => unquote(row[0]));
}

function batchTypes() {
	return tableRows(section(CLI, "Batch Operations Specification (`--operations`)"))
		.slice(1)
		.map((row) => unquote(row[0]));
}

/** The pixel operations are the ones shown in the canonical batch example. */
function pixelOperations() {
	const body = section(CLI, "Batch Operations Specification (`--operations`)");
	const example = /```json\n([\s\S]*?)\n```/.exec(body);
	if (example === null) throw new Error(`${CLI}: missing batch example`);
	let parsed;
	try {
		parsed = JSON.parse(example[1]);
	} catch (error) {
		throw new Error(`${CLI}: batch example is not valid JSON: ${error.message}`);
	}
	if (!Array.isArray(parsed)) {
		throw new Error(`${CLI}: batch example is not a JSON array`);
	}
	return parsed.map((operation, index) => {
		if (typeof operation?.type !== "string") {
			throw new Error(`${CLI}: batch example operation ${index} has no string type`);
		}
		return operation.type;
	});
}

function skillFiles() {
	return readdirSync(join(ROOT, "skills"), { withFileTypes: true })
		.filter((entry) => entry.isDirectory())
		.map((entry) => `skills/${entry.name}/SKILL.md`)
		.filter((path) => source(path) !== undefined)
		.sort();
}

/** Append the leading command words of a table cell or synopsis line, once. */
function addCommand(commands, text) {
	const words = [];
	for (const word of text.replace(/^mc-asset[ \t]+/, "").split(/\s+/)) {
		if (word === "" || /^[<[(\-.]/.test(word)) break;
		words.push(word);
	}
	const command = words.join(" ");
	if (command !== "" && !commands.includes(command)) commands.push(command);
}

/**
 * Major command groups: the numbered H3 headings under the CLI command
 * reference, each with the synopsis lines of its ```text blocks and the
 * distinct command names those lines start with.
 */
function commandGroups() {
	const groups = [];
	let current = null;
	let inSynopsis = false;
	for (const line of section(CLI, "Command Reference").split("\n")) {
		const heading = /^(#{3,6})[ \t]+(.+?)[ \t]*$/.exec(line);
		if (heading !== null && !inSynopsis) {
			const numbered = heading[1].length === 3 ? /^\d+\.[ \t]+(.+)$/.exec(heading[2]) : null;
			if (heading[1].length === 3) {
				current = numbered === null ? null : { name: unquote(numbered[1]), synopsis: [], commands: [] };
				if (current !== null) groups.push(current);
			}
			continue;
		}
		if (/^```/.test(line.trim())) {
			inSynopsis = !inSynopsis && line.trim() === "```text";
			continue;
		}
		if (current === null) continue;
		const row = inSynopsis ? null : /^\|[ \t]*`([^`]+)`[ \t]*\|/.exec(line);
		if (row !== null) {
			addCommand(current.commands, row[1]);
			continue;
		}
		if (!inSynopsis || line.trim() === "") continue;
		current.synopsis.push(line);
		if (!/^\s/.test(line)) addCommand(current.commands, line);
	}
	if (groups.length === 0) throw new Error(`${CLI}: no command groups found`);
	for (const group of groups) {
		if (group.commands.length === 0) throw new Error(`${CLI}: group "${group.name}" has no synopsis`);
	}
	return groups;
}

function commandSynopsis() {
	const blocks = commandGroups().map(
		(group) => `### ${group.name}\n\n\`\`\`text\n${group.synopsis.join("\n")}\n\`\`\``,
	);
	return `## CLI command synopsis\n\nEvery command group in [\`docs/cli-surface.md\`](${RAW}${CLI}#command-reference), with its full flag synopsis.\n\n${blocks.join("\n\n")}`;
}

/** Public module entry points: ESM exports of the package declared in package.json. */
function sdkEntries() {
	const pkg = JSON.parse(source("package.json"));
	if (typeof pkg.name !== "string" || pkg.name === "") {
		throw new Error("package.json: missing package name");
	}
	return Object.entries(pkg.exports ?? {})
		.filter(
			([, target]) =>
				target !== null && typeof target === "object" && typeof target.import === "string",
		)
		.map(([key]) => (key === "." ? pkg.name : `${pkg.name}${key.replace(/^\./, "")}`))
		.sort();
}

export function buildLlmsTxt() {
	const names = toolNames();
	const types = batchTypes();
	const pixelOps = pixelOperations();
	const groups = commandGroups();
	const entries = sdkEntries();
	const skills = skillFiles()
		.map((path) => `- [${path.split("/")[1]} skill](${RAW}${path}): ${firstSentence(intro(path))}`)
		.join("\n");
	const docs = DOC_PATHS.map(
		(path) => `- [${path === README ? "README" : path}](${RAW}${path}): ${firstSentence(intro(path))}`,
	).join("\n");
	return `# mc-asset

> ${intro(README)}

Docs:
${docs}
- [Full agent context](${RAW}llms-full.txt): install, tools, toolsets, batch operations, error model, limits, and CLI command reference in one file.

Skills (install with \`npx skills add smile-minecraft/mc-asset\`):
${skills}

Install:
- [npm](https://www.npmjs.com/package/mc-asset): \`npx -y mc-asset mcp\` runs the MCP server; \`npm install -g mc-asset\` installs the CLI.
- [Homebrew](https://github.com/smile-minecraft/homebrew-tap): \`brew tap smile-minecraft/tap && brew install smile-minecraft/tap/mc-asset\`.
- [Source](${RAW}${README}#installation): \`bun install --frozen-lockfile && bun run build\`.

Source:
- [Repository](https://github.com/smile-minecraft/mc-asset): the source tree, issues, and workflows.
- [Releases](https://github.com/smile-minecraft/mc-asset/releases): tagged releases with the tarball and its \`.sha256\`.

Capabilities:
- ${names.length} MCP tools: ${names.map((name) => `\`${name}\``).join(", ")}.
- ${types.length} typed batch variants including ${pixelOps.length} pixel operations (${pixelOps.map((name) => `\`${name}\``).join(", ")}); the rest are layer, region, \`stampRect\`, and \`regionFromSelection\`.
- ${groups.length} CLI command groups:
${groups.map((group) => `  - ${group.name}: ${group.commands.map((command) => `\`${command}\``).join(", ")}.`).join("\n")}
- SDK entry points: ${entries.map((entry) => `\`${entry}\``).join(", ")}.
- Tool names, schemas, and CLI/MCP behaviour stay frozen.
`;
}

export function buildLlmsFull() {
	const parts = [
		`# mc-asset — full agent context`,
		`> ${intro(README)}\n\nGenerated from the English README and \`docs/\` by \`node scripts/generate-llms.mjs\`. The public docs remain authoritative; edit those sources and regenerate instead of editing this file.`,
		render(README, "What It Does").replace(/^## What It Does/, "## When to use it"),
		render(README, "Installation"),
		render(MCP, "Toolsets"),
		`## The ${toolNames().length} MCP tools\n\n${externalize(tableBlock(section(MCP, "Tools")), MCP)}`,
		render(MCP, "Input semantics"),
		render(MCP, "Output semantics"),
		render(MCP, "Error model"),
		render(README, "Command Reference"),
		commandSynopsis(),
		render(CLI, "Watch Mode (`--watch`)").replace(/^## Watch Mode \(`--watch`\)/, "## Watch mode"),
		render(CLI, "Batch Operations Specification (`--operations`)").replace(
			/^## Batch Operations Specification \(`--operations`\)/,
			"## Batch operations",
		),
		render(GUIDE, "How failures come back"),
		render(GUIDE, "Limits and gaps").replace(/^## Limits and gaps/, "## Limits"),
		render(GUIDE, "Generate metadata with mcmeta").replace(
			/^## Generate metadata with mcmeta/,
			"## Generate metadata",
		),
		render(GUIDE, "Compare PNG changes"),
		`---\n\nAuthoritative sources: \`docs/mcp-surface.md\`, \`docs/cli-surface.md\`, \`docs/mcp-guide.md\`, \`docs/mcpx-format.md\`, and \`README.md\`.`,
	];
	return `${parts.join("\n\n")}\n`;
}

export function buildLlms() {
	return { "llms.txt": buildLlmsTxt(), "llms-full.txt": buildLlmsFull() };
}

function main() {
	for (const [name, content] of Object.entries(buildLlms())) {
		writeFileSync(join(ROOT, name), content);
		console.log(`wrote ${name}`);
	}
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	main();
}
