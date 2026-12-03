/**
 * Short, path-free suggestions shared by every MCP handler's errorResult.
 * `message` stays the authority on what happened; a hint only says what to
 * try next and never echoes a path or a CLI-only flag.
 */
export const ERROR_HINTS: Record<string, string> = {
	OUTPUT_EXISTS: "Use a different outputPath or remove the existing file.",
	EMPTY_SELECTION: "Widen the selection expression or omit it.",
	PACK_BUILD_CONFLICT: "Run pack check and resolve the conflicting paths.",
};

export function errorHint(code: string, message: string): string | undefined {
	const fixed = ERROR_HINTS[code];
	if (fixed !== undefined) {
		return fixed;
	}
	// Only a missing directory has a clear next step; other I/O failures
	// (unreadable input, symlinks, write errors) do not.
	if (
		code === "FILESYSTEM_ERROR" &&
		(message.startsWith("Parent directory is missing:") ||
			message.startsWith("Output directory is missing:"))
	) {
		return "Create the parent directory first.";
	}
	// The code also covers polygon budgets, pack budgets, and model limits;
	// crop/scale advice belongs only to the image edge-limit cases.
	if (
		code === "RESOURCE_LIMIT_EXCEEDED" &&
		(message.includes("edge limit") ||
			message.includes("longest edge must not exceed"))
	) {
		return "Use crop/scale, or a smaller preview size.";
	}
	return undefined;
}
