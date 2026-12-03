import { McAssetError } from "../core/errors.ts";
import { emitCommandFailure } from "./artifacts.ts";
import { emitEnvelope, type OutputStreams, routeStreams } from "./channels.ts";
import { successEnvelope } from "./envelope.ts";

/** Client order follows the Configuration section of README.md. */
export const MCP_CONFIG_CLIENTS = [
	"claude-code",
	"claude-desktop",
	"cursor",
	"opencode",
] as const;
export type McpConfigClient = (typeof MCP_CONFIG_CLIENTS)[number];

const CLAUDE_CODE_SNIPPET = "claude mcp add mc-asset -- mc-asset mcp\n";

const MCP_SERVERS_SNIPPET = `{
  "mcpServers": {
    "mc-asset": {
      "command": "mc-asset",
      "args": ["mcp"]
    }
  }
}
`;

const OPENCODE_SNIPPET = `{
  "mcp": {
    "mc-asset": {
      "type": "local",
      "command": ["mc-asset", "mcp"],
      "enabled": true
    }
  }
}
`;

/**
 * Pure snippet factory: every client runs the local `mc-asset mcp` command
 * without relative paths or machine-specific state. No environment or home
 * directory is read and nothing is written, so the same client always yields
 * byte-identical text. An unknown client is an invalid invocation, not a
 * silent empty snippet.
 */
export function mcpConfigSnippet(client: string): string {
	switch (client) {
		case "claude-code":
			return CLAUDE_CODE_SNIPPET;
		case "claude-desktop":
		case "cursor":
			return MCP_SERVERS_SNIPPET;
		case "opencode":
			return OPENCODE_SNIPPET;
		default:
			throw new McAssetError(
				"INVALID_ARGUMENT",
				`Unsupported client "${client}". Use ${MCP_CONFIG_CLIENTS.join(", ")}.`,
				{ client, supported: [...MCP_CONFIG_CLIENTS] },
			);
	}
}

/**
 * `mc-asset mcp config <client>`: the snippet is the stdout payload, so --json
 * wraps it in the standard success envelope and failures use the shared error
 * envelope and exit-code path.
 */
export async function runMcpConfig(
	client: string,
	globalJson: boolean,
	streams: OutputStreams,
): Promise<number> {
	const route = routeStreams({ json: globalJson, stdoutArtifact: false });
	try {
		const snippet = mcpConfigSnippet(client);
		if (globalJson) {
			emitEnvelope(successEnvelope({ client, snippet }), streams, route);
		} else {
			streams.stdout.write(snippet);
		}
		return 0;
	} catch (error) {
		return emitCommandFailure(streams, route, globalJson, error);
	}
}
