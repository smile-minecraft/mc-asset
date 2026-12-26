import { McAssetError } from "../core/errors.ts";
import { emitCommandFailure } from "./artifacts.ts";
import { emitEnvelope, type OutputStreams, routeStreams } from "./channels.ts";
import { successEnvelope } from "./envelope.ts";

/** Shell argument order is fixed so help and generated scripts stay stable. */
export const COMPLETION_SHELLS = ["bash", "zsh", "fish"] as const;
export type CompletionShell = (typeof COMPLETION_SHELLS)[number];

/**
 * The 33 pre-existing top-level commands plus completion and skills.
 * Hidden framework probes and commander's built-in `help` are deliberately
 * excluded: neither is part of the documented CLI surface.
 */
export const COMPLETION_COMMANDS = [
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
	"completion",
	"skills",
] as const;

/** File flags completion suggests for every command that accepts options. */
export const COMPLETION_OPTIONS = [
	"--json",
	"--profile",
	"--material",
	"--preset",
	"--minecraft-version",
	"--force",
	"--mkdir",
	"--output",
	"--output-dir",
] as const;

const commandWords = [...COMPLETION_COMMANDS].join(" ");
const optionWords = [...COMPLETION_OPTIONS, "--help", "--version"].join(" ");
const shellWords = [...COMPLETION_SHELLS].join(" ");

function bashScript(): string {
	return `# mc-asset bash completion. Source this file from your shell profile.
_mc_asset_completion() {
  local cur="\${COMP_WORDS[COMP_CWORD]}"
  local commands="${commandWords}"
  local options="${optionWords}"
  local shells="${shellWords}"
  COMPREPLY=()
  if (( COMP_CWORD == 1 )); then
    COMPREPLY=( $(compgen -W "\${commands} --json" -- "$cur") )
    return 0
  fi
  if [[ "\${COMP_WORDS[1]}" == "completion" ]] && (( COMP_CWORD == 2 )); then
    COMPREPLY=( $(compgen -W "\${shells}" -- "$cur") )
    return 0
  fi
  COMPREPLY=( $(compgen -W "\${options}" -- "$cur") )
}
complete -F _mc_asset_completion mc-asset
`;
}

function zshScript(): string {
	return `#compdef mc-asset
# mc-asset zsh completion. Put this file on your fpath as _mc-asset, or source
# it after compinit has run.
_mc_asset_completion() {
  local -a commands options shells
  commands=(${commandWords})
  options=(${optionWords})
  shells=(${shellWords})
  _arguments -C \\
    '1:command:->command' \\
    '*::arg:->args'
  case $state in
    command)
      _values 'mc-asset command' \${commands[@]}
      ;;
    args)
      if (( CURRENT == 2 )) && [[ $words[2] == completion ]]; then
        _values 'shell' \${shells[@]}
      else
        _values 'option' \${options[@]}
      fi
      ;;
  esac
}
compdef _mc_asset_completion mc-asset
`;
}

function fishScript(): string {
	const lines = [
		"# mc-asset fish completion. Save as ~/.config/fish/completions/mc-asset.fish.",
		`# Main flags: ${[...COMPLETION_OPTIONS].join(" ")}`,
		`complete -c mc-asset -n '__fish_use_subcommand' -f -a '${commandWords}' -d 'Command'`,
		"complete -c mc-asset -l json -d 'Emit a JSON envelope'",
		"complete -c mc-asset -l help -d 'Display help'",
		"complete -c mc-asset -l version -d 'Display version'",
		"complete -c mc-asset -l profile -r -d 'Asset profile'",
		"complete -c mc-asset -l material -r -d 'Builtin material'",
		"complete -c mc-asset -l preset -r -d 'Style preset'",
		"complete -c mc-asset -l minecraft-version -r -d 'Minecraft version'",
		"complete -c mc-asset -l force -d 'Allow overwriting existing outputs'",
		"complete -c mc-asset -l mkdir -d 'Create missing parent directories'",
		"complete -c mc-asset -l output -r -d 'Explicit output path'",
		"complete -c mc-asset -l output-dir -r -d 'Explicit output directory'",
		`complete -c mc-asset -n '__fish_seen_subcommand_from completion' -f -a '${shellWords}' -d 'Shell'`,
	];
	return `${lines.join("\n")}\n`;
}

/**
 * Pure script factory: the same shell always yields byte-identical text, with
 * no environment reads and no third-party completion dependency. An unknown
 * shell is an invalid invocation, not a silent empty script.
 */
export function completionScript(shell: string): string {
	switch (shell) {
		case "bash":
			return bashScript();
		case "zsh":
			return zshScript();
		case "fish":
			return fishScript();
		default:
			throw new McAssetError(
				"INVALID_ARGUMENT",
				`Unsupported shell "${shell}". Use bash, zsh, or fish.`,
				{ shell, supported: [...COMPLETION_SHELLS] },
			);
	}
}

/**
 * `mc-asset completion <shell>`: the script is the stdout payload, so --json
 * wraps it in the standard success envelope and failures use the shared
 * error envelope and exit-code path.
 */
export async function runCompletion(
	shell: string,
	globalJson: boolean,
	streams: OutputStreams,
): Promise<number> {
	const route = routeStreams({ json: globalJson, stdoutArtifact: false });
	try {
		const script = completionScript(shell);
		if (globalJson) {
			emitEnvelope(successEnvelope({ shell, script }), streams, route);
		} else {
			streams.stdout.write(script);
		}
		return 0;
	} catch (error) {
		return emitCommandFailure(streams, route, globalJson, error);
	}
}
