import { spawn } from "node:child_process";
import process from "node:process";
import { McAssetError } from "../core/errors.ts";
import { resolveStudioTarget, StudioHttpError } from "../studio/paths.ts";
import { STUDIO_HOST, startStudioServer } from "../studio/server.ts";
import { emitLog, type OutputStreams, routeStreams } from "./channels.ts";
import { exitCodeForMcAssetError } from "./exit.ts";

export interface StudioOptions {
	port?: string | undefined;
	open?: boolean | undefined;
	allowWrite?: boolean | undefined;
}

/** Parse `--port`: an integer 0..65535, where 0 asks the OS for a free port. */
export function parseStudioPort(raw: string | undefined): number {
	if (raw === undefined || raw === "") return 0;
	if (!/^\d{1,5}$/.test(raw) || Number(raw) > 65535) {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			`--port must be an integer from 0 to 65535: ${raw}.`,
			{ port: raw },
		);
	}
	return Number(raw);
}

function openInBrowser(url: string): void {
	const command =
		process.platform === "darwin"
			? "open"
			: process.platform === "win32"
				? "explorer.exe"
				: "xdg-open";
	try {
		const child = spawn(command, [url], { detached: true, stdio: "ignore" });
		child.on("error", () => {});
		child.unref();
	} catch {
		// Opening a browser is a convenience; the URL is already printed.
	}
}

/**
 * Long-running local workbench: serve the target over 127.0.0.1 until
 * SIGINT/SIGTERM. Progress goes to stderr; no envelope is emitted because
 * the session outlives any single result (same contract as `pack dev`).
 */
export async function runStudio(
	target: string,
	options: StudioOptions,
	globalJson: boolean,
	streams: OutputStreams,
): Promise<number> {
	const route = routeStreams({ json: globalJson, stdoutArtifact: false });
	try {
		const port = parseStudioPort(options.port);
		let resolved: Awaited<ReturnType<typeof resolveStudioTarget>>;
		try {
			resolved = await resolveStudioTarget(target);
		} catch (error) {
			if (error instanceof StudioHttpError) {
				throw new McAssetError(
					error.status === 400 ? "INVALID_ARGUMENT" : "FILESYSTEM_ERROR",
					error.message,
				);
			}
			throw error;
		}
		const server = await startStudioServer({
			root: resolved.root,
			focus: resolved.focus,
			port,
			allowWrite: options.allowWrite === true,
			onLog: (message) => emitLog(message, streams, route),
		});
		emitLog(
			`studio: serving ${resolved.root} ${options.allowWrite === true ? "with editing enabled" : "read-only"} at ${server.url} (bound to ${STUDIO_HOST}; Ctrl+C to stop)`,
			streams,
			route,
		);
		if (options.open === true) openInBrowser(server.url);
		await new Promise<void>((resolveStop) => {
			const stop = (): void => {
				process.off("SIGINT", stop);
				process.off("SIGTERM", stop);
				resolveStop();
			};
			process.on("SIGINT", stop);
			process.on("SIGTERM", stop);
		});
		await server.close();
		emitLog("studio: stopped", streams, route);
		return 0;
	} catch (error) {
		if (error instanceof McAssetError) {
			emitLog(
				`error [${error.code}] ${error.message.replace(/^\[[A-Z_]+\] /, "")}`,
				streams,
				route,
			);
			return exitCodeForMcAssetError(error);
		}
		emitLog(
			`error [INTERNAL_ERROR] ${error instanceof Error ? error.message : String(error)}`,
			streams,
			route,
		);
		return 1;
	}
}
