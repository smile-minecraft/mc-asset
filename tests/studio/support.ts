import { mkdtemp, realpath } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Runner-agnostic assertion surface adapted by bun:test and node:test. */
export interface StudioCheck {
	equal(actual: unknown, expected: unknown, message?: string): void;
	deepEqual(actual: unknown, expected: unknown, message?: string): void;
	ok(value: unknown, message?: string): void;
	fail(message: string): never;
}

export interface StudioCase {
	readonly name: string;
	run(check: StudioCheck): void | Promise<void>;
}

export interface HttpResult {
	readonly status: number;
	readonly headers: Record<string, string | string[] | undefined>;
	readonly body: Uint8Array;
	readonly text: string;
	json<T = unknown>(): T;
}

/**
 * Raw HTTP through node:http so tests can forge Host / Origin headers that
 * `fetch` would refuse to send.
 */
export function http(
	port: number,
	path: string,
	options: {
		method?: string;
		headers?: Record<string, string>;
		body?: string | Uint8Array;
	} = {},
): Promise<HttpResult> {
	return new Promise((resolve, reject) => {
		const req = request(
			{
				host: "127.0.0.1",
				port,
				path,
				method: options.method ?? "GET",
				headers: { host: `127.0.0.1:${port}`, ...options.headers },
			},
			(res) => {
				const chunks: Uint8Array[] = [];
				res.on("data", (chunk: Uint8Array) => chunks.push(chunk));
				res.on("end", () => {
					const body = new Uint8Array(Buffer.concat(chunks));
					const text = new TextDecoder().decode(body);
					resolve({
						status: res.statusCode ?? 0,
						headers: res.headers,
						body,
						text,
						json: <T>() => JSON.parse(text) as T,
					});
				});
				res.on("error", reject);
			},
		);
		req.on("error", reject);
		if (options.body !== undefined) req.write(options.body);
		req.end();
	});
}

/** Open an SSE stream and collect events until `until` returns true or timeout. */
export function collectEvents(
	port: number,
	until: (events: { event: string; data: string }[]) => boolean,
	afterOpen: () => void | Promise<void>,
	timeoutMs = 6000,
): Promise<{ event: string; data: string }[]> {
	return new Promise((resolve, reject) => {
		const events: { event: string; data: string }[] = [];
		let buffer = "";
		let opened = false;
		const req = request(
			{
				host: "127.0.0.1",
				port,
				path: "/api/events",
				headers: { host: `127.0.0.1:${port}`, accept: "text/event-stream" },
			},
			(res) => {
				res.setEncoding("utf-8");
				res.on("data", (chunk: string) => {
					buffer += chunk;
					let split = buffer.indexOf("\n\n");
					while (split >= 0) {
						const frame = buffer.slice(0, split);
						buffer = buffer.slice(split + 2);
						let event = "message";
						let data = "";
						for (const line of frame.split("\n")) {
							if (line.startsWith("event: ")) event = line.slice(7);
							if (line.startsWith("data: ")) data += line.slice(6);
						}
						if (!frame.startsWith(":")) events.push({ event, data });
						split = buffer.indexOf("\n\n");
					}
					if (!opened && events.length > 0) {
						opened = true;
						Promise.resolve(afterOpen()).catch(reject);
					}
					if (until(events)) {
						clearTimeout(timer);
						req.destroy();
						resolve(events);
					}
				});
			},
		);
		const timer = setTimeout(() => {
			req.destroy();
			resolve(events);
		}, timeoutMs);
		req.on("error", (error) => {
			if ((error as NodeJS.ErrnoException).code !== "ECONNRESET") reject(error);
		});
		req.end();
	});
}

export async function tempDir(prefix: string): Promise<string> {
	return await realpath(await mkdtemp(join(tmpdir(), prefix)));
}
