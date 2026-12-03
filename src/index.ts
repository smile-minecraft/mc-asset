/** Programmatic library entry. CLI and MCP commands stay on their own entry. */
export * from "./sdk/index.ts";

/** Retained from the original skeleton; the library needs no startup work. */
export function main(): void {
	// Intentionally empty.
}
