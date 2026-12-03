import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import {
	createServer,
	type IncomingMessage,
	type Server,
	type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { basename, join } from "node:path";
import { McAssetError } from "../core/errors.ts";
import type { PixelCanvas } from "../core/types.ts";
import { decodePng, flattenCanvas } from "../io/png.ts";
import { createFsModelContext } from "../model/context.ts";
import { ISOMETRIC_DIRECTIONS } from "../model/geometry/index.ts";
import {
	PREVIEW_DISPLAY_SLOTS,
	type PreviewDisplaySlot,
} from "../model/preview/display.ts";
import { renderModelPreview } from "../model/preview/render.ts";
import type {
	ModelPreviewSize,
	ModelPreviewView,
} from "../model/preview/types.ts";
import { scanPack } from "../validate/pack.ts";
import { VERSION } from "../version.ts";
import { loadStudioClient } from "./client-asset.ts";
import {
	type BorderEditRequest,
	performBorderEdit,
	performSourceEdit,
	type SourceEditRequest,
	sha256Hex,
} from "./edit.ts";
import { missingClientHtml, studioPageHtml } from "./page.ts";
import { resolveInsideRoot, StudioHttpError } from "./paths.ts";
import { listStudioTree } from "./tree.ts";
import { type StudioWatcher, watchStudioRoot } from "./watcher.ts";

/** The only interface the studio ever binds. */
export const STUDIO_HOST = "127.0.0.1";

/** Largest file the read API returns; bigger files are not assets. */
export const STUDIO_MAX_FILE_BYTES = 32 * 1024 * 1024;

const SSE_HEARTBEAT_MS = 20000;

export interface StudioServerOptions {
	/** Real (already `realpath`-resolved) root directory. */
	readonly root: string;
	/** Root-relative file to open first. */
	readonly focus?: string | undefined;
	/** 0 picks a free port. */
	readonly port: number;
	/** Watch the root and push change events; default true. */
	readonly watch?: boolean | undefined;
	/** Client bundle override (tests): undefined loads the built bundle, null means none. */
	readonly clientScript?: string | null | undefined;
	readonly onLog?: ((message: string) => void) | undefined;
	/** Enable the write API (`--allow-write`); default false. */
	readonly allowWrite?: boolean | undefined;
	/** Fixed write token (tests); otherwise a random one per start. */
	readonly writeToken?: string | undefined;
}

export interface StudioServer {
	readonly url: string;
	readonly port: number;
	/** Push a change batch to every connected client (also used by the watcher). */
	notify(paths: readonly string[]): void;
	/** The per-start write token, or undefined when writing is off. */
	readonly writeToken: string | undefined;
	close(): Promise<void>;
}

const CONTENT_TYPES: Readonly<Record<string, string>> = {
	".png": "image/png",
	".json": "application/json; charset=utf-8",
	".mcmeta": "application/json; charset=utf-8",
	".mcpx": "text/plain; charset=utf-8",
	".grid": "text/plain; charset=utf-8",
	".txt": "text/plain; charset=utf-8",
	".md": "text/plain; charset=utf-8",
};

function contentTypeFor(path: string): string {
	const dot = path.lastIndexOf(".");
	const ext = dot < 0 ? "" : path.slice(dot).toLowerCase();
	return CONTENT_TYPES[ext] ?? "application/octet-stream";
}

const BASE_HEADERS: Readonly<Record<string, string>> = {
	"Cache-Control": "no-store",
	"X-Content-Type-Options": "nosniff",
	"Referrer-Policy": "no-referrer",
	"Cross-Origin-Resource-Policy": "same-origin",
	"X-Frame-Options": "DENY",
};

const PAGE_CSP =
	"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

function send(
	res: ServerResponse,
	status: number,
	body: string | Uint8Array,
	contentType: string,
	extra: Record<string, string> = {},
): void {
	res.writeHead(status, {
		...BASE_HEADERS,
		"Content-Type": contentType,
		"Content-Length": String(
			typeof body === "string" ? Buffer.byteLength(body) : body.byteLength,
		),
		...extra,
	});
	res.end(body);
}

function sendJson(res: ServerResponse, status: number, value: unknown): void {
	send(
		res,
		status,
		`${JSON.stringify(value)}\n`,
		"application/json; charset=utf-8",
	);
}

function sendError(res: ServerResponse, error: StudioHttpError): void {
	const currentHash = (error as StudioHttpError & { currentHash?: string })
		.currentHash;
	sendJson(res, error.status, {
		error: {
			code: error.code,
			message: error.message,
			...(currentHash === undefined ? {} : { currentHash }),
		},
	});
}

const WRITE_ROUTES = new Set(["/api/edit", "/api/mcmeta-border"]);
export const STUDIO_TOKEN_HEADER = "x-mc-asset-token";
const MAX_BODY_BYTES = 4 * 1024 * 1024;

/**
 * CSRF guard for the write API, on top of the Host/Origin check every
 * request passes: writing must be enabled, the Origin header must be
 * present and be the studio itself, the body must be JSON (a cross-site
 * form cannot send that without a CORS preflight the server never
 * answers), and the per-start token from the page must match.
 */
export function checkWriteRequest(
	headers: IncomingMessage["headers"],
	port: number,
	token: string | undefined,
): StudioHttpError | undefined {
	if (token === undefined) {
		return new StudioHttpError(
			403,
			"WRITE_DISABLED",
			"Read-only studio; start it with --allow-write to edit.",
		);
	}
	const origin = headers.origin;
	if (
		origin === undefined ||
		![`http://${STUDIO_HOST}:${port}`, `http://localhost:${port}`].includes(
			origin.toLowerCase(),
		)
	) {
		return new StudioHttpError(
			403,
			"FORBIDDEN_ORIGIN",
			"Writes need the studio Origin.",
		);
	}
	const site = headers["sec-fetch-site"];
	if (site !== undefined && site !== "same-origin") {
		return new StudioHttpError(
			403,
			"FORBIDDEN_ORIGIN",
			"Writes must be same-origin.",
		);
	}
	const type = String(headers["content-type"] ?? "")
		.split(";")[0]
		?.trim();
	if (type !== "application/json") {
		return new StudioHttpError(
			415,
			"UNSUPPORTED_MEDIA_TYPE",
			"Writes take application/json.",
		);
	}
	const given = headers[STUDIO_TOKEN_HEADER];
	const provided = Buffer.from(typeof given === "string" ? given : "");
	const expected = Buffer.from(token);
	if (
		provided.length !== expected.length ||
		!timingSafeEqual(provided, expected)
	) {
		return new StudioHttpError(
			403,
			"BAD_TOKEN",
			"Missing or wrong studio write token.",
		);
	}
	return undefined;
}

async function readJsonBody(
	req: IncomingMessage,
): Promise<Record<string, unknown>> {
	const chunks: Uint8Array[] = [];
	let size = 0;
	for await (const chunk of req) {
		const bytes = chunk as Uint8Array;
		size += bytes.byteLength;
		if (size > MAX_BODY_BYTES) {
			throw new StudioHttpError(
				413,
				"BODY_TOO_LARGE",
				"Request body is too large.",
			);
		}
		chunks.push(bytes);
	}
	let value: unknown;
	try {
		value = JSON.parse(Buffer.concat(chunks).toString("utf-8"));
	} catch {
		throw new StudioHttpError(400, "BAD_REQUEST", "Body is not valid JSON.");
	}
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new StudioHttpError(
			400,
			"BAD_REQUEST",
			"Body must be a JSON object.",
		);
	}
	return value as Record<string, unknown>;
}

/**
 * DNS-rebinding and cross-site guard shared by every route: the Host header
 * must name the loopback listener exactly, and a present Origin must be the
 * studio's own origin. Browsers always send Origin on cross-origin fetches
 * and EventSource connections, so another site cannot read studio data.
 */
export function checkRequestOrigin(
	headers: IncomingMessage["headers"],
	port: number,
): StudioHttpError | undefined {
	const allowedHosts = [`${STUDIO_HOST}:${port}`, `localhost:${port}`];
	const host = headers.host;
	if (host === undefined || !allowedHosts.includes(host.toLowerCase())) {
		return new StudioHttpError(
			403,
			"FORBIDDEN_HOST",
			"Requests must address the studio on 127.0.0.1 or localhost.",
		);
	}
	const origin = headers.origin;
	if (
		origin !== undefined &&
		!allowedHosts.some(
			(allowed) => origin.toLowerCase() === `http://${allowed}`,
		)
	) {
		return new StudioHttpError(
			403,
			"FORBIDDEN_ORIGIN",
			"Cross-origin requests are refused.",
		);
	}
	const site = headers["sec-fetch-site"];
	if (site === "cross-site") {
		return new StudioHttpError(
			403,
			"FORBIDDEN_ORIGIN",
			"Cross-site requests are refused.",
		);
	}
	return undefined;
}

/**
 * Parse the model view query: `view` is `three-view`, `iso:<direction>` or
 * `display:<slot>`; `size` is 64, 128 or 256; `lighting` is `true`/`false`.
 */
export function parseModelPreviewQuery(params: URLSearchParams): {
	size: ModelPreviewSize;
	view?: ModelPreviewView;
	display?: PreviewDisplaySlot;
	lighting?: boolean;
} {
	const sizeText = params.get("size") ?? "128";
	const size = Number(sizeText);
	if (size !== 64 && size !== 128 && size !== 256) {
		throw new StudioHttpError(400, "BAD_QUERY", "size must be 64, 128 or 256.");
	}
	const viewText = params.get("view") ?? "three-view";
	const lighting = params.get("lighting") === "true";
	const base = { size, ...(lighting ? { lighting: true } : {}) } as const;
	if (viewText === "three-view") return base;
	const direction = ISOMETRIC_DIRECTIONS.find(
		(candidate) => viewText === `iso:${candidate}`,
	);
	if (direction !== undefined) {
		return { ...base, view: { kind: "isometric", direction } };
	}
	const slot = PREVIEW_DISPLAY_SLOTS.find(
		(candidate) => viewText === `display:${candidate}`,
	);
	if (slot !== undefined) return { ...base, display: slot };
	throw new StudioHttpError(400, "BAD_QUERY", `Unknown view: ${viewText}.`);
}

async function isPackRoot(root: string): Promise<boolean> {
	for (const marker of ["pack.mcmeta", "assets"]) {
		try {
			await stat(join(root, marker));
			return true;
		} catch {
			// not this marker
		}
	}
	return false;
}

/** Start the studio HTTP server on 127.0.0.1. */
export async function startStudioServer(
	options: StudioServerOptions,
): Promise<StudioServer> {
	const root = options.root;
	const log = options.onLog ?? (() => {});
	const writeToken =
		options.allowWrite === true
			? (options.writeToken ?? randomBytes(32).toString("base64url"))
			: undefined;
	let writeQueue: Promise<unknown> = Promise.resolve();
	const clients = new Set<ServerResponse>();
	let validation: Promise<unknown> | undefined;
	let port = options.port;
	const client =
		options.clientScript === null
			? undefined
			: (options.clientScript ?? (await loadStudioClient()));

	const notify = (paths: readonly string[]): void => {
		validation = undefined;
		const frame = `event: change\ndata: ${JSON.stringify({ paths })}\n\n`;
		for (const res of clients) res.write(frame);
	};

	const validate = async (): Promise<unknown> => {
		if (!(await isPackRoot(root))) {
			return { available: false };
		}
		try {
			const report = await scanPack(root);
			return { available: true, report: { ...report, path: "." } };
		} catch (error) {
			const message =
				error instanceof McAssetError
					? error.message.replace(/^\[[A-Z_]+\] /, "")
					: error instanceof Error
						? error.message
						: String(error);
			return { available: true, error: message };
		}
	};

	const handle = async (
		req: IncomingMessage,
		res: ServerResponse,
	): Promise<void> => {
		const refused = checkRequestOrigin(req.headers, port);
		if (refused !== undefined) {
			sendError(res, refused);
			return;
		}
		const url = new URL(req.url ?? "/", `http://${STUDIO_HOST}:${port}`);
		if (req.method === "POST" && WRITE_ROUTES.has(url.pathname)) {
			const refusedWrite = checkWriteRequest(req.headers, port, writeToken);
			if (refusedWrite !== undefined) {
				sendError(res, refusedWrite);
				return;
			}
			const body = await readJsonBody(req);
			// One write at a time: the hash check and the rename of one
			// request never interleave with another request's.
			const run = writeQueue.then(async () => {
				if (url.pathname === "/api/edit") {
					return await performSourceEdit(
						root,
						body as unknown as SourceEditRequest,
					);
				}
				return await performBorderEdit(
					root,
					body as unknown as BorderEditRequest,
				);
			});
			writeQueue = run.catch(() => undefined);
			sendJson(res, 200, await run);
			return;
		}
		if (req.method !== "GET" && req.method !== "HEAD") {
			sendError(
				res,
				new StudioHttpError(
					405,
					"METHOD_NOT_ALLOWED",
					writeToken === undefined
						? "Read-only studio; start it with --allow-write to edit."
						: "Method not allowed.",
				),
			);
			return;
		}
		switch (url.pathname) {
			case "/":
			case "/index.html": {
				const html =
					client === undefined
						? missingClientHtml()
						: studioPageHtml(basename(root), writeToken);
				send(res, 200, html, "text/html; charset=utf-8", {
					"Content-Security-Policy": PAGE_CSP,
				});
				return;
			}
			case "/client.js": {
				if (client === undefined) {
					sendError(
						res,
						new StudioHttpError(
							503,
							"CLIENT_MISSING",
							"Run `bun run build` to produce the studio client.",
						),
					);
					return;
				}
				send(res, 200, client, "text/javascript; charset=utf-8");
				return;
			}
			case "/api/info": {
				sendJson(res, 200, {
					name: basename(root),
					version: VERSION,
					pack: await isPackRoot(root),
					focus: options.focus ?? null,
					writable: writeToken !== undefined,
				});
				return;
			}
			case "/api/tree": {
				sendJson(res, 200, await listStudioTree(root));
				return;
			}
			case "/api/file": {
				const target = await resolveInsideRoot(
					root,
					url.searchParams.get("path"),
				);
				const info = await stat(target.absolute);
				if (info.size > STUDIO_MAX_FILE_BYTES) {
					throw new StudioHttpError(
						413,
						"FILE_TOO_LARGE",
						`File is larger than ${STUDIO_MAX_FILE_BYTES} bytes.`,
					);
				}
				const bytes = await readFile(target.absolute);
				send(res, 200, bytes, contentTypeFor(target.rel), {
					"X-Content-SHA256": sha256Hex(new Uint8Array(bytes)),
				});
				return;
			}
			case "/api/pixels": {
				// Decode with the core PNG codec so the client computes with the
				// exact bytes the CLI sees (no browser colour management or
				// premultiplication): 8-byte big-endian width/height, then RGBA.
				const target = await resolveInsideRoot(
					root,
					url.searchParams.get("path"),
				);
				if (!target.rel.toLowerCase().endsWith(".png")) {
					throw new StudioHttpError(
						400,
						"NOT_A_PNG",
						"Pixels are available for .png files only.",
					);
				}
				const info = await stat(target.absolute);
				if (info.size > STUDIO_MAX_FILE_BYTES) {
					throw new StudioHttpError(
						413,
						"FILE_TOO_LARGE",
						`File is larger than ${STUDIO_MAX_FILE_BYTES} bytes.`,
					);
				}
				let canvas: PixelCanvas;
				try {
					canvas = decodePng(
						new Uint8Array(await readFile(target.absolute)),
					).canvas;
				} catch (error) {
					throw new StudioHttpError(
						422,
						"UNDECODABLE_PNG",
						error instanceof Error
							? error.message.replace(/^\[[A-Z_]+\] /, "")
							: String(error),
					);
				}
				const rgba = flattenCanvas(canvas);
				const body = new Uint8Array(8 + rgba.length);
				const view = new DataView(body.buffer);
				view.setUint32(0, canvas.width);
				view.setUint32(4, canvas.height);
				body.set(rgba, 8);
				send(res, 200, body, "application/octet-stream");
				return;
			}
			case "/api/model-preview": {
				const target = await resolveInsideRoot(
					root,
					url.searchParams.get("path"),
				);
				const options = parseModelPreviewQuery(url.searchParams);
				const text = await readFile(target.absolute, "utf-8");
				const context = (await isPackRoot(root))
					? await createFsModelContext({ packRoot: root })
					: undefined;
				try {
					const result = await renderModelPreview(text, {
						path: target.rel,
						...options,
						...(context === undefined ? {} : { context }),
					});
					sendJson(res, 200, {
						report: result.report,
						png: Buffer.from(result.png).toString("base64"),
					});
				} catch (error) {
					if (error instanceof McAssetError) {
						throw new StudioHttpError(
							422,
							error.code,
							error.message.replace(/^\[[A-Z_]+\] /, ""),
						);
					}
					throw error;
				}
				return;
			}
			case "/api/validate": {
				validation ??= validate();
				sendJson(res, 200, await validation);
				return;
			}
			case "/api/events": {
				res.writeHead(200, {
					...BASE_HEADERS,
					"Content-Type": "text/event-stream; charset=utf-8",
					Connection: "keep-alive",
				});
				res.write(
					`event: hello\ndata: ${JSON.stringify({ version: VERSION })}\n\n`,
				);
				clients.add(res);
				req.on("close", () => {
					clients.delete(res);
				});
				return;
			}
			default:
				sendError(res, new StudioHttpError(404, "NOT_FOUND", "No such route."));
		}
	};

	const server: Server = createServer((req, res) => {
		handle(req, res).catch((error: unknown) => {
			if (res.headersSent) {
				res.end();
				return;
			}
			if (error instanceof StudioHttpError) {
				sendError(res, error);
				return;
			}
			log(`studio: ${error instanceof Error ? error.message : String(error)}`);
			sendError(
				res,
				new StudioHttpError(500, "INTERNAL_ERROR", "Internal studio error."),
			);
		});
	});

	await new Promise<void>((resolveListen, rejectListen) => {
		const onError = (error: NodeJS.ErrnoException): void => {
			rejectListen(
				new McAssetError(
					"FILESYSTEM_ERROR",
					error.code === "EADDRINUSE"
						? `Port ${options.port} is already in use on ${STUDIO_HOST}.`
						: `Cannot start the studio server: ${error.message}.`,
				),
			);
		};
		server.once("error", onError);
		server.listen(options.port, STUDIO_HOST, () => {
			server.off("error", onError);
			resolveListen();
		});
	});
	port = (server.address() as AddressInfo).port;

	const heartbeat = setInterval(() => {
		for (const res of clients) res.write(": ping\n\n");
	}, SSE_HEARTBEAT_MS);
	heartbeat.unref?.();

	let watcher: StudioWatcher | undefined;
	if (options.watch !== false) {
		watcher = watchStudioRoot(root, notify, log);
	}

	return {
		url: `http://${STUDIO_HOST}:${port}/`,
		port,
		notify,
		writeToken,
		close: async () => {
			watcher?.close();
			clearInterval(heartbeat);
			for (const res of clients) res.end();
			clients.clear();
			await new Promise<void>((resolveClose) => {
				server.close(() => resolveClose());
				server.closeAllConnections?.();
			});
		},
	};
}
