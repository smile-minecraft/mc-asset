import type { Command } from "commander";
import type { OutputStreams } from "../../src/cli/channels.ts";
import {
	MCP_CONFIG_CLIENTS,
	mcpConfigSnippet,
	runMcpConfig,
} from "../../src/cli/cmd-mcp-config.ts";
import { exitCodeForMcAssetError } from "../../src/cli/exit.ts";
import { buildProgram, runCli } from "../../src/cli/program.ts";
import { McAssetError } from "../../src/core/errors.ts";
import type { CaseCheck } from "./cli-cases.ts";

export interface McpConfigCase {
	name: string;
	run(check: CaseCheck): void | Promise<void>;
}

interface MemoryStream {
	data: Array<string | Uint8Array>;
	write(chunk: string | Uint8Array): void;
}

function memoryStream(): MemoryStream {
	return {
		data: [],
		write(chunk: string | Uint8Array): void {
			this.data.push(chunk);
		},
	};
}

function memoryStreams(): {
	streams: OutputStreams;
	stdout: MemoryStream;
	stderr: MemoryStream;
} {
	const stdout = memoryStream();
	const stderr = memoryStream();
	return { streams: { stdout, stderr }, stdout, stderr };
}

function streamText(stream: MemoryStream): string {
	return stream.data
		.map((chunk) =>
			typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk),
		)
		.join("");
}

interface ParsedEnvelope {
	success?: unknown;
	result?: Record<string, unknown>;
	error?: {
		code?: unknown;
		message?: unknown;
		details?: Record<string, unknown>;
	};
}

function parseEnvelope(text: string): ParsedEnvelope {
	return JSON.parse(text) as ParsedEnvelope;
}

function findCommand(program: Command, path: readonly string[]): Command {
	let current = program;
	for (const name of path) {
		const next = current.commands.find((entry) => entry.name() === name);
		if (next === undefined) {
			throw new Error(`command not found: ${[...path, name].join(" ")}`);
		}
		current = next;
	}
	return current;
}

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

function countCommandLines(help: string, name: string): number {
	const pattern = new RegExp(`^ {2}${name}(?:\\s|$)`, "m");
	return help.split("\n").filter((line) => pattern.test(line)).length;
}

export const MCP_CONFIG_CASES: McpConfigCase[] = [
	{
		name: "supported clients match the README Configuration sections",
		run: (check) => {
			check.deepEqual(
				[...MCP_CONFIG_CLIENTS],
				["claude-code", "claude-desktop", "cursor", "opencode"],
				"client names in README order",
			);
		},
	},
	{
		name: "each documented client prints a snippet that launches mc-asset mcp",
		run: (check) => {
			for (const client of MCP_CONFIG_CLIENTS) {
				const snippet = mcpConfigSnippet(client);
				check.ok(snippet.includes("mc-asset"), `${client} has mc-asset`);
				check.ok(snippet.includes("mcp"), `${client} has mcp`);
				check.ok(!snippet.includes("npx"), `${client} runs the local CLI`);
				check.ok(
					!snippet.includes("/"),
					`${client} embeds no path or home directory`,
				);
			}
			check.equal(
				mcpConfigSnippet("claude-code"),
				"claude mcp add mc-asset -- mc-asset mcp\n",
				"Claude Code command",
			);
			for (const client of ["claude-desktop", "cursor"] as const) {
				const snippet = mcpConfigSnippet(client);
				check.ok(
					snippet.includes('"command": "mc-asset"'),
					`${client} command`,
				);
				check.ok(snippet.includes('"args": ["mcp"]'), `${client} args`);
				check.ok(snippet.includes("mcpServers"), `${client} key`);
			}
			const opencode = mcpConfigSnippet("opencode");
			check.ok(
				opencode.includes('"command": ["mc-asset", "mcp"]'),
				"OpenCode command",
			);
			check.ok(opencode.includes('"type": "local"'), "OpenCode local type");
		},
	},
	{
		name: "snippets are byte-identical across repeated calls",
		run: (check) => {
			const encoder = new TextEncoder();
			for (const client of MCP_CONFIG_CLIENTS) {
				const first = encoder.encode(mcpConfigSnippet(client));
				const second = encoder.encode(mcpConfigSnippet(client));
				check.deepEqual([...first], [...second], `${client} repeated bytes`);
				check.ok(first.length > 0, `${client} is not empty`);
			}
		},
	},
	{
		name: "unknown clients raise INVALID_ARGUMENT with exit code 2",
		run: (check) => {
			for (const client of ["", "codex", "CLAUDE-CODE"]) {
				let caught: unknown;
				try {
					mcpConfigSnippet(client);
				} catch (error) {
					caught = error;
				}
				check.ok(caught instanceof McAssetError, "throws McAssetError");
				if (!(caught instanceof McAssetError)) continue;
				check.equal(caught.code, "INVALID_ARGUMENT", "unknown client code");
				check.equal(
					exitCodeForMcAssetError(caught),
					2,
					"unknown client exit code",
				);
				const details = caught.details as
					| { client?: unknown; supported?: unknown }
					| undefined;
				check.equal(details?.client, client, "details name the client");
				check.deepEqual(
					details?.supported,
					[...MCP_CONFIG_CLIENTS],
					"details list supported clients",
				);
			}
		},
	},
	{
		name: "runner writes the bare snippet to stdout with no diagnostics",
		run: async (check) => {
			const { streams, stdout, stderr } = memoryStreams();
			const code = await runMcpConfig("cursor", false, streams);
			check.equal(code, 0, "success exit");
			check.equal(
				streamText(stdout),
				mcpConfigSnippet("cursor"),
				"bare snippet payload",
			);
			check.equal(streamText(stderr), "", "no diagnostics on success");
		},
	},
	{
		name: "--json wraps client and snippet in the standard success envelope",
		run: async (check) => {
			const { streams, stdout, stderr } = memoryStreams();
			const code = await runMcpConfig("opencode", true, streams);
			check.equal(code, 0, "success exit");
			check.equal(streamText(stderr), "", "envelope stays on stdout");
			const envelope = parseEnvelope(streamText(stdout));
			check.equal(envelope.success, true, "success envelope");
			check.equal(envelope.result?.client, "opencode", "client in result");
			check.equal(
				envelope.result?.snippet,
				mcpConfigSnippet("opencode"),
				"snippet in result",
			);
		},
	},
	{
		name: "--json emits the standard error envelope and no snippet for an unknown client",
		run: async (check) => {
			const { streams, stdout, stderr } = memoryStreams();
			const code = await runMcpConfig("codex", true, streams);
			check.equal(code, 2, "invalid invocation exit");
			check.equal(streamText(stderr), "", "error envelope stays on stdout");
			const envelope = parseEnvelope(streamText(stdout));
			check.equal(envelope.success, false, "failure envelope");
			check.equal(envelope.error?.code, "INVALID_ARGUMENT", "error code");
			check.ok(
				typeof envelope.error?.message === "string" &&
					envelope.error.message.includes("codex"),
				"error names the client",
			);
			check.equal(envelope.error?.details?.client, "codex", "error details");
			check.deepEqual(
				envelope.error?.details?.supported,
				[...MCP_CONFIG_CLIENTS],
				"supported list in error details",
			);
			check.ok(!("result" in envelope), "no result on failure");
			for (const marker of ["mcpServers", "claude mcp add", '"command"']) {
				check.ok(
					!streamText(stdout).includes(marker),
					`no snippet (${marker})`,
				);
			}
		},
	},
	{
		name: "unknown client without --json logs the error and emits no snippet",
		run: async (check) => {
			const { streams, stdout } = memoryStreams();
			const code = await runMcpConfig("nu", false, streams);
			check.equal(code, 2, "invalid invocation exit");
			check.ok(
				streamText(stdout).includes("error [INVALID_ARGUMENT]"),
				"human error line",
			);
			check.ok(!streamText(stdout).includes("mcpServers"), "no snippet");
		},
	},
	{
		name: "config is registered under mcp and the bare mcp action is intact",
		run: (check) => {
			const mcp = findCommand(buildProgram(), ["mcp"]);
			const config = findCommand(buildProgram(), ["mcp", "config"]);
			check.equal(config.name(), "config", "subcommand name");
			check.ok(
				config.description().includes("MCP config snippet"),
				"subcommand is documented in help",
			);
			check.equal(
				mcp.description(),
				"Start the MCP server over stdio (tool surface for agents).",
				"mcp help text unchanged",
			);
			const handler = (mcp as unknown as { _actionHandler?: unknown })
				._actionHandler;
			check.ok(
				handler !== null && handler !== undefined,
				"mcp still has its action",
			);
		},
	},
	{
		name: "CLI entry runs mcp config and maps unknown clients to exit 2",
		run: async (check) => {
			const savedExitCode = process.exitCode;
			try {
				process.exitCode = undefined;
				const good = memoryStreams();
				const goodCode = await runCli(
					["node", "mc-asset", "mcp", "config", "claude-code"],
					good.streams,
				);
				check.equal(goodCode, 0, "documented client exit through CLI");
				check.equal(
					streamText(good.stdout),
					mcpConfigSnippet("claude-code"),
					"CLI prints the snippet",
				);

				process.exitCode = undefined;
				const bad = memoryStreams();
				const badCode = await runCli(
					["node", "mc-asset", "mcp", "config", "codex", "--json"],
					bad.streams,
				);
				check.equal(badCode, 2, "unknown client exit through CLI with --json");
				const envelope = parseEnvelope(streamText(bad.stdout));
				check.equal(envelope.success, false, "unknown client envelope");
				check.equal(
					envelope.error?.code,
					"INVALID_ARGUMENT",
					"unknown client code",
				);
			} finally {
				process.exitCode = savedExitCode;
			}
		},
	},
	{
		name: "root help lists mcp once and mcp help lists config once",
		run: (check) => {
			check.equal(
				countCommandLines(capturedHelp(), "mcp"),
				1,
				"mcp in root help",
			);
			check.equal(
				countCommandLines(capturedHelp(["mcp"]), "config"),
				1,
				"config in mcp help",
			);
		},
	},
];
