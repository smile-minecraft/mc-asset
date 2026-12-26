import type { OutputStreams } from "../../src/cli/channels.ts";
import {
	COMPLETION_COMMANDS,
	COMPLETION_OPTIONS,
	COMPLETION_SHELLS,
	completionScript,
	runCompletion,
} from "../../src/cli/cmd-completion.ts";
import { exitCodeForMcAssetError } from "../../src/cli/exit.ts";
import { buildProgram, runCli } from "../../src/cli/program.ts";
import { McAssetError } from "../../src/core/errors.ts";
import type { CaseCheck } from "./cli-cases.ts";

/** The CLI surface before completion landed; kept here so tests stay independent. */
const TOP_LEVEL_COMMANDS = [
	"analyze",
	"validate",
	"validate-pack",
	"import",
	"render",
	"transform",
	"gui-scale",
	"quantize",
	"cleanup",
	"palette",
	"material",
	"style",
	"pack",
	"recolor",
	"build",
	"pixelize",
	"variant",
	"tile",
	"generate",
	"preview",
	"animate",
	"inspect",
	"mcp",
	"optimize",
	"compare",
	"mcmeta",
	"particle",
	"model",
	"font",
	"entity",
	"equipment",
	"codegen",
	"studio",
] as const;

export interface CompletionCase {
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

function hasToken(text: string, token: string): boolean {
	const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	return new RegExp(`(?:^|[^\\w-])${escaped}(?=$|[^\\w-])`).test(text);
}

function expectInvalidShell(
	check: CaseCheck,
	shell: string,
	error: unknown,
): void {
	check.ok(error instanceof McAssetError, "throws McAssetError");
	if (!(error instanceof McAssetError)) return;
	check.equal(error.code, "INVALID_ARGUMENT", "unknown shell code");
	check.equal(exitCodeForMcAssetError(error), 2, "unknown shell exit code");
	const details = error.details as { shell?: unknown } | undefined;
	check.equal(details?.shell, shell, "details name the shell");
}

export const COMPLETION_CASES: CompletionCase[] = [
	{
		name: "completion command list covers all 33 top-level commands",
		run: (check) => {
			check.equal(TOP_LEVEL_COMMANDS.length, 33, "pre-existing surface size");
			check.equal(
				COMPLETION_COMMANDS.length,
				35,
				"existing commands plus completion and skills",
			);
			for (const shell of COMPLETION_SHELLS) {
				const script = completionScript(shell);
				for (const command of TOP_LEVEL_COMMANDS) {
					check.ok(
						hasToken(script, command),
						`${shell} script offers ${command}`,
					);
				}
				check.ok(hasToken(script, "completion"), `${shell} offers completion`);
				check.ok(hasToken(script, "skills"), `${shell} offers skills`);
			}
		},
	},
	{
		name: "every shell script exposes the main options",
		run: (check) => {
			check.equal(COMPLETION_OPTIONS.length, 9, "main option count");
			for (const shell of COMPLETION_SHELLS) {
				const script = completionScript(shell);
				for (const option of COMPLETION_OPTIONS) {
					check.ok(
						hasToken(script, option),
						`${shell} script offers ${option}`,
					);
				}
			}
		},
	},
	{
		name: "shell scripts use their native completion entry points",
		run: (check) => {
			const bash = completionScript("bash");
			check.ok(bash.startsWith("# mc-asset bash completion."), "bash header");
			check.ok(
				bash.includes("complete -F _mc_asset_completion mc-asset"),
				"bash complete registration",
			);
			check.ok(bash.includes("compgen -W"), "bash word generation");
			check.ok(
				bash.includes(
					`[[ "\${COMP_WORDS[1]}" == "completion" ]] && (( COMP_CWORD == 2 ))`,
				),
				"bash uses arithmetic comparison for the shell argument",
			);
			const zsh = completionScript("zsh");
			check.ok(zsh.startsWith("#compdef mc-asset\n"), "zsh compdef header");
			check.ok(zsh.includes("_arguments"), "zsh arguments");
			check.ok(zsh.includes("_values"), "zsh values");
			check.ok(
				zsh.includes("compdef _mc_asset_completion"),
				"zsh registration",
			);
			const fish = completionScript("fish");
			check.ok(fish.startsWith("# mc-asset fish completion."), "fish header");
			check.ok(
				fish.includes("complete -c mc-asset"),
				"fish complete registration",
			);
		},
	},
	{
		name: "each shell script is deterministic byte for byte",
		run: (check) => {
			const encoder = new TextEncoder();
			for (const shell of COMPLETION_SHELLS) {
				const first = encoder.encode(completionScript(shell));
				const second = encoder.encode(completionScript(shell));
				check.deepEqual([...first], [...second], `${shell} repeated bytes`);
				check.ok(first.length > 0, `${shell} is not empty`);
			}
		},
	},
	{
		name: "unknown shells raise INVALID_ARGUMENT with exit code 2",
		run: (check) => {
			for (const shell of ["powershell", "", "BASH"]) {
				let caught: unknown;
				try {
					completionScript(shell);
				} catch (error) {
					caught = error;
				}
				expectInvalidShell(check, shell, caught);
			}
		},
	},
	{
		name: "runner writes a directly sourceable script on stdout",
		run: async (check) => {
			const { streams, stdout, stderr } = memoryStreams();
			const code = await runCompletion("bash", false, streams);
			check.equal(code, 0, "success exit");
			check.equal(
				streamText(stdout),
				completionScript("bash"),
				"bare script payload",
			);
			check.equal(streamText(stderr), "", "no diagnostics on success");
		},
	},
	{
		name: "--json wraps the script in the standard success envelope",
		run: async (check) => {
			const { streams, stdout, stderr } = memoryStreams();
			const code = await runCompletion("zsh", true, streams);
			check.equal(code, 0, "success exit");
			check.equal(streamText(stderr), "", "envelope stays on stdout");
			const envelope = JSON.parse(streamText(stdout));
			check.equal(envelope.success, true, "success envelope");
			check.equal(envelope.result.shell, "zsh", "shell in result");
			check.equal(
				envelope.result.script,
				completionScript("zsh"),
				"script in result",
			);
		},
	},
	{
		name: "--json emits the standard error envelope for an unknown shell",
		run: async (check) => {
			const { streams, stdout } = memoryStreams();
			const code = await runCompletion("nu", true, streams);
			check.equal(code, 2, "invalid invocation exit");
			const envelope = JSON.parse(streamText(stdout));
			check.equal(envelope.success, false, "failure envelope");
			check.equal(envelope.error.code, "INVALID_ARGUMENT", "error code");
			check.ok(
				typeof envelope.error.message === "string" &&
					envelope.error.message.includes("nu"),
				"error names the shell",
			);
			check.equal(envelope.error.details.shell, "nu", "error details");
			check.ok(!streamText(stdout).includes("#compdef"), "no partial script");
		},
	},
	{
		name: "unknown shell without --json logs the error and exits 2",
		run: async (check) => {
			const { streams, stdout } = memoryStreams();
			const code = await runCompletion("tcsh", false, streams);
			check.equal(code, 2, "invalid invocation exit");
			check.ok(
				streamText(stdout).includes("error [INVALID_ARGUMENT]"),
				"human error line",
			);
			check.ok(!streamText(stdout).includes("complete -c"), "no script");
		},
	},
	{
		name: "completion is registered as a top-level CLI command",
		run: (check) => {
			const command = buildProgram().commands.find(
				(entry) => entry.name() === "completion",
			);
			check.ok(command !== undefined, "command is registered");
			check.ok(
				command?.description().includes("completion script"),
				"command is documented in help",
			);
		},
	},
	{
		name: "CLI entry runs completion and maps unknown shells to exit 2",
		run: async (check) => {
			const savedExitCode = process.exitCode;
			try {
				process.exitCode = undefined;
				const fish = memoryStreams();
				const fishCode = await runCli(
					["node", "mc-asset", "completion", "fish"],
					fish.streams,
				);
				check.equal(fishCode, 0, "fish exit");
				check.ok(
					streamText(fish.stdout).startsWith("# mc-asset fish completion."),
					"CLI prints the fish script",
				);
				process.exitCode = undefined;
				const bad = memoryStreams();
				const badCode = await runCli(
					["node", "mc-asset", "completion", "nu", "--json"],
					bad.streams,
				);
				check.equal(badCode, 2, "unknown shell exit");
				const envelope = JSON.parse(streamText(bad.stdout));
				check.equal(envelope.success, false, "unknown shell envelope");
				check.equal(
					envelope.error.code,
					"INVALID_ARGUMENT",
					"unknown shell code",
				);
			} finally {
				process.exitCode = savedExitCode;
			}
		},
	},
];
