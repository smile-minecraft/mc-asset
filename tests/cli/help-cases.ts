import type { Command } from "commander";
import { buildProgram } from "../../src/cli/program.ts";

/** Runner-agnostic assertion surface: bun:test and node:test entries adapt to this. */
export interface CaseCheck {
	equal(actual: unknown, expected: unknown, message?: string): void;
	deepEqual(actual: unknown, expected: unknown, message?: string): void;
	ok(value: unknown, message?: string): void;
	fail(message: string): never;
}

export interface HelpCase {
	name: string;
	run(check: CaseCheck): void;
}

/** The nine categories from README.md's Command Reference table. */
const CATEGORY_HEADINGS = [
	"Intake & Build",
	"Transform & Geometry",
	"Color & Cleanup",
	"Generation & Tiles",
	"Animation",
	"Validation",
	"Optimization & Models",
	"Entity & resources",
	"Agent Interface",
] as const;

/**
 * Independently recorded from the README categories. `style`, `pack` and
 * `pixelize` are not table rows; they join the closest heading. `help` is
 * Commander's implicit command and is grouped with the other interface entry.
 */
const EXPECTED_GROUPS: Readonly<Record<string, string>> = {
	analyze: "Validation",
	validate: "Validation",
	"validate-pack": "Validation",
	import: "Intake & Build",
	render: "Intake & Build",
	build: "Intake & Build",
	pixelize: "Intake & Build",
	transform: "Transform & Geometry",
	"gui-scale": "Generation & Tiles",
	tile: "Generation & Tiles",
	generate: "Generation & Tiles",
	preview: "Generation & Tiles",
	quantize: "Color & Cleanup",
	cleanup: "Color & Cleanup",
	palette: "Color & Cleanup",
	material: "Color & Cleanup",
	style: "Color & Cleanup",
	recolor: "Color & Cleanup",
	variant: "Color & Cleanup",
	pack: "Entity & resources",
	particle: "Entity & resources",
	model: "Optimization & Models",
	font: "Entity & resources",
	entity: "Entity & resources",
	equipment: "Entity & resources",
	codegen: "Entity & resources",
	animate: "Animation",
	mcmeta: "Animation",
	inspect: "Validation",
	mcp: "Agent Interface",
	help: "Agent Interface",
	completion: "Agent Interface",
	skills: "Agent Interface",
	optimize: "Optimization & Models",
	compare: "Validation",
	studio: "Generation & Tiles",
};

const EXAMPLES: ReadonlyArray<{ path: readonly string[]; example: string }> = [
	{
		path: ["render"],
		example:
			"mc-asset render sprite.grid --output sprite.png --source sprite.mcpx",
	},
	{
		path: ["render"],
		example: "mc-asset render sprite.grid --output sprite.png --watch",
	},
	{
		path: ["build"],
		example: "mc-asset build sprite.mcpx --output sprite.png",
	},
	{
		path: ["build"],
		example:
			"mc-asset build sprite.mcpx --operations ops.json --output edited.png",
	},
	{
		path: ["quantize"],
		example: "mc-asset quantize sprite.png --colors 8 --output quantized.png",
	},
	{
		path: ["quantize"],
		example:
			"mc-asset quantize sprite.png --palette iron --output material.png",
	},
	{
		path: ["model", "preview"],
		example:
			"mc-asset model preview shrine.json --pack ./pack --size 128 --output shrine-preview.png",
	},
	{
		path: ["model", "preview"],
		example:
			"mc-asset model preview shrine.json --pack ./pack --output shrine-preview.png --watch",
	},
	{
		path: ["pack", "build"],
		example: "mc-asset pack build --project ./demo-pack/mc-asset.pack.json",
	},
	{
		path: ["optimize"],
		example: "mc-asset optimize sprite.png --dry-run",
	},
	{
		path: ["optimize"],
		example:
			"mc-asset optimize --input-dir ./textures --recursive --output-dir ./optimized --mkdir",
	},
	{
		path: ["validate-pack"],
		example: "mc-asset validate-pack ./pack --minecraft-version 26.3 --json",
	},
	{
		path: ["codegen"],
		example:
			"mc-asset codegen ./pack --target java --out ./gen --package com.example.pack",
	},
];

function findCommand(program: Command, path: readonly string[]): Command {
	let current = program;
	for (const name of path) {
		const next = current.commands.find((command) => command.name() === name);
		if (next === undefined) {
			throw new Error(`command not found: ${[...path, name].join(" ")}`);
		}
		current = next;
	}
	return current;
}

/** Capture full help (including addHelpText) without touching process streams. */
function capturedHelp(path: readonly string[] = []): string {
	const command = findCommand(buildProgram(), path);
	let text = "";
	command.configureOutput({
		writeOut: (chunk) => {
			text += chunk;
		},
		writeErr: (chunk) => {
			text += chunk;
		},
	});
	command.outputHelp();
	return text;
}

/** Map every visible top-level command term to the heading it sits under. */
function commandGroups(help: string): Map<string, string> {
	const groups = new Map<string, string>();
	let heading: string | undefined;
	for (const line of help.split("\n")) {
		if (CATEGORY_HEADINGS.some((candidate) => candidate === line)) {
			heading = line;
			continue;
		}
		if (heading === undefined || !/^ {2}\S/.test(line)) continue;
		const term = line.trim().split(/\s{2,}/)[0] ?? "";
		const name = term.split(" ")[0] ?? "";
		groups.set(name, heading);
	}
	return groups;
}

export const HELP_CASES: HelpCase[] = [
	{
		name: "root help shows all nine README category headings and no stray group",
		run: (check) => {
			const help = capturedHelp();
			for (const heading of CATEGORY_HEADINGS) {
				check.ok(help.includes(`\n${heading}\n`), `${heading} heading`);
			}
			check.ok(
				!help.includes("\nCommands:\n"),
				"no empty default Commands heading",
			);
		},
	},
	{
		name: "every visible top-level command stays in its expected group",
		run: (check) => {
			const groups = commandGroups(capturedHelp());
			for (const [name, heading] of Object.entries(EXPECTED_GROUPS)) {
				check.equal(groups.get(name), heading, `${name} group`);
			}
			check.equal(groups.size, 36, "33 commands, completion, skills, and help");
		},
	},
	{
		name: "optimize has a real description in the root command list",
		run: (check) => {
			const line = capturedHelp()
				.split("\n")
				.find((candidate) => /^ {2}optimize /.test(candidate));
			check.ok(line !== undefined, "optimize line present");
			if (line === undefined) return;
			const columns = line.trim().split(/\s{2,}/);
			check.ok(columns.length >= 2, "optimize has a description column");
			check.ok(
				(columns[1] ?? "").includes("Losslessly re-encode"),
				"optimize description text",
			);
		},
	},
	{
		name: "documented examples appear in each main command help",
		run: (check) => {
			for (const { path, example } of EXAMPLES) {
				const help = capturedHelp(path);
				const label = path.join(" ");
				check.ok(help.includes("Examples:"), `${label} has Examples section`);
				check.ok(help.includes(example), `${label} example: ${example}`);
			}
		},
	},
];
