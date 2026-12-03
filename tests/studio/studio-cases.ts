import { mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseStudioPort } from "../../src/cli/cmd-studio.ts";
import {
	addLayer,
	createCanvas,
	replaceLayerPixels,
} from "../../src/core/canvas.ts";
import { McAssetError } from "../../src/core/errors.ts";
import { encodePng } from "../../src/io/png.ts";
import {
	parseRelativePath,
	resolveStudioTarget,
	StudioHttpError,
} from "../../src/studio/paths.ts";
import {
	STUDIO_HOST,
	type StudioServer,
	startStudioServer,
} from "../../src/studio/server.ts";
import { listStudioTree } from "../../src/studio/tree.ts";
import {
	collectEvents,
	http,
	type StudioCase,
	type StudioCheck,
	tempDir,
} from "./support.ts";

export type { StudioCheck } from "./support.ts";

const CRATE_MODEL = JSON.stringify({
	textures: { all: "minecraft:item/sword" },
	elements: [
		{
			from: [0, 0, 0],
			to: [16, 16, 16],
			faces: {
				north: { texture: "#all" },
				south: { texture: "#all" },
				east: { texture: "#all" },
				west: { texture: "#all" },
				up: { texture: "#all" },
				down: { texture: "#all" },
			},
		},
	],
});

const MCPX = `mcpx 1

[canvas]
width = 2
height = 1

[palette]
R = #FF0000FF

[layer base]
visible = true
opacity = 1.000

[grid]
RR
`;

function texture(): Uint8Array {
	const canvas = createCanvas(2, 2);
	const layer = addLayer(canvas, { id: "base" });
	replaceLayerPixels(
		canvas,
		layer.id,
		new Uint8Array([
			255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 128,
		]),
	);
	return encodePng(canvas);
}

interface Fixture {
	readonly base: string;
	readonly root: string;
	readonly outside: string;
}

/**
 * `<base>/root` is the studio root (a small pack); `<base>/outside` holds a
 * secret that must never be readable. Symbolic links inside the root point
 * outside (file and directory) and back inside.
 */
async function fixture(): Promise<Fixture> {
	const base = await tempDir("mc-asset-studio-");
	const root = join(base, "root");
	const outside = join(base, "outside");
	await mkdir(join(root, "assets", "minecraft", "models", "block"), {
		recursive: true,
	});
	await mkdir(join(root, "assets", "minecraft", "textures", "item"), {
		recursive: true,
	});
	await mkdir(join(root, "src"), { recursive: true });
	await mkdir(outside, { recursive: true });
	await writeFile(join(outside, "secret.txt"), "TOP-SECRET");
	await writeFile(
		join(root, "pack.mcmeta"),
		JSON.stringify({ pack: { pack_format: 46, description: "studio" } }),
	);
	await writeFile(join(root, "inside.txt"), "hello");
	await writeFile(join(root, "src", "sprite.mcpx"), MCPX);
	await writeFile(
		join(root, "assets", "minecraft", "models", "block", "crate.json"),
		CRATE_MODEL,
	);
	await writeFile(
		join(root, "assets", "minecraft", "textures", "item", "sword.png"),
		texture(),
	);
	await symlink(join(outside, "secret.txt"), join(root, "link-out.txt"));
	await symlink(outside, join(root, "link-dir"));
	await symlink(join(root, "inside.txt"), join(root, "link-in.txt"));
	return { base, root, outside };
}

async function withServer(
	run: (server: StudioServer, fx: Fixture) => Promise<void>,
	options: { watch?: boolean; clientScript?: string | null } = {},
): Promise<void> {
	const fx = await fixture();
	const server = await startStudioServer({
		root: fx.root,
		port: 0,
		watch: options.watch ?? false,
		clientScript:
			options.clientScript === undefined
				? "/* client */"
				: options.clientScript,
	});
	try {
		await run(server, fx);
	} finally {
		await server.close();
		await rm(fx.base, { recursive: true, force: true });
	}
}

function fileQuery(path: string): string {
	return `/api/file?path=${encodeURIComponent(path)}`;
}

async function expectRefused(
	check: StudioCheck,
	port: number,
	path: string,
	label: string,
): Promise<void> {
	const response = await http(port, path);
	check.ok(
		response.status === 403 || response.status === 404,
		`${label}: refused (status ${response.status})`,
	);
	check.ok(!response.text.includes("TOP-SECRET"), `${label}: no secret bytes`);
}

export const STUDIO_CASES: StudioCase[] = [
	{
		name: "relative path parser refuses traversal, absolute and odd paths",
		run: (check) => {
			check.equal(parseRelativePath("a/b.png"), "a/b.png");
			for (const bad of [
				"../x",
				"a/../../x",
				"a/./b",
				"a//b",
				"/etc/passwd",
				"C:/Windows/x",
				"c:x",
				"a\\..\\b",
				"a\0b",
			]) {
				let error: unknown;
				try {
					parseRelativePath(bad);
				} catch (caught) {
					error = caught;
				}
				check.ok(error instanceof StudioHttpError, `${bad} refused`);
				check.equal((error as StudioHttpError).status, 403, `${bad} is 403`);
			}
			let empty: unknown;
			try {
				parseRelativePath("");
			} catch (caught) {
				empty = caught;
			}
			check.equal((empty as StudioHttpError).status, 400, "empty is 400");
		},
	},
	{
		name: "server binds 127.0.0.1 only and reports its URL",
		run: async (check) => {
			await withServer(async (server) => {
				check.equal(STUDIO_HOST, "127.0.0.1");
				check.ok(
					server.url.startsWith(`http://127.0.0.1:${server.port}/`),
					"loopback URL",
				);
				const info = await http(server.port, "/api/info");
				check.equal(info.status, 200);
				const body = info.json<{ pack: boolean; writable: boolean }>();
				check.equal(body.pack, true, "pack root detected");
				check.equal(body.writable, false, "read-only");
			});
		},
	},
	{
		name: "file API serves files inside the root and refuses every escape",
		run: async (check) => {
			await withServer(async (server) => {
				const ok = await http(server.port, fileQuery("inside.txt"));
				check.equal(ok.status, 200);
				check.equal(ok.text, "hello");
				const viaLink = await http(server.port, fileQuery("link-in.txt"));
				check.equal(viaLink.status, 200, "symlink to an inside file is fine");
				check.equal(viaLink.text, "hello");
				await expectRefused(
					check,
					server.port,
					fileQuery("../outside/secret.txt"),
					"dot-dot",
				);
				await expectRefused(
					check,
					server.port,
					fileQuery("src/../../outside/secret.txt"),
					"nested dot-dot",
				);
				await expectRefused(
					check,
					server.port,
					"/api/file?path=%2e%2e%2foutside%2fsecret.txt",
					"encoded dot-dot",
				);
				await expectRefused(
					check,
					server.port,
					fileQuery("/etc/passwd"),
					"absolute",
				);
				await expectRefused(
					check,
					server.port,
					fileQuery("..\\outside\\secret.txt"),
					"backslash",
				);
				await expectRefused(
					check,
					server.port,
					fileQuery("link-out.txt"),
					"symlinked file escape",
				);
				await expectRefused(
					check,
					server.port,
					fileQuery("link-dir/secret.txt"),
					"symlinked directory escape",
				);
				const noPath = await http(server.port, "/api/file");
				check.equal(noPath.status, 400, "missing path parameter");
				const missing = await http(server.port, fileQuery("nope.png"));
				check.equal(missing.status, 404, "missing file");
				const dir = await http(server.port, fileQuery("src"));
				check.equal(dir.status, 404, "directory is not a file");
			});
		},
	},
	{
		name: "pixel and model APIs apply the same path boundary",
		run: async (check) => {
			await withServer(async (server) => {
				await expectRefused(
					check,
					server.port,
					"/api/pixels?path=..%2Foutside%2Fsecret.txt",
					"pixels dot-dot",
				);
				await expectRefused(
					check,
					server.port,
					"/api/pixels?path=link-dir%2Fsecret.txt",
					"pixels symlink",
				);
				await expectRefused(
					check,
					server.port,
					"/api/model-preview?path=link-out.txt",
					"model symlink",
				);
				await expectRefused(
					check,
					server.port,
					"/api/model-preview?path=%2Fetc%2Fpasswd",
					"model absolute",
				);
			});
		},
	},
	{
		name: "non-loopback Host headers are refused (DNS rebinding)",
		run: async (check) => {
			await withServer(async (server) => {
				for (const host of [
					"evil.example",
					`evil.example:${server.port}`,
					`0.0.0.0:${server.port}`,
					`192.168.1.2:${server.port}`,
					"127.0.0.1",
					`127.0.0.1:${server.port + 1}`,
				]) {
					const response = await http(server.port, fileQuery("inside.txt"), {
						headers: { host },
					});
					check.equal(response.status, 403, `host ${host}`);
					check.equal(
						response.json<{ error: { code: string } }>().error.code,
						"FORBIDDEN_HOST",
					);
				}
				const local = await http(server.port, fileQuery("inside.txt"), {
					headers: { host: `localhost:${server.port}` },
				});
				check.equal(local.status, 200, "localhost:<port> allowed");
			});
		},
	},
	{
		name: "cross-origin requests are refused, same origin is allowed",
		run: async (check) => {
			await withServer(async (server) => {
				for (const origin of [
					"http://evil.example",
					`http://127.0.0.1:${server.port + 1}`,
					`https://127.0.0.1:${server.port}`,
					"null",
				]) {
					const response = await http(server.port, "/api/tree", {
						headers: { origin },
					});
					check.equal(response.status, 403, `origin ${origin}`);
					check.equal(
						response.json<{ error: { code: string } }>().error.code,
						"FORBIDDEN_ORIGIN",
					);
				}
				const site = await http(server.port, "/api/tree", {
					headers: { "sec-fetch-site": "cross-site" },
				});
				check.equal(site.status, 403, "Sec-Fetch-Site cross-site");
				const same = await http(server.port, "/api/tree", {
					headers: { origin: `http://127.0.0.1:${server.port}` },
				});
				check.equal(same.status, 200, "same origin");
			});
		},
	},
	{
		name: "read-only server refuses writes",
		run: async (check) => {
			await withServer(async (server) => {
				for (const method of ["POST", "PUT", "DELETE"]) {
					const response = await http(
						server.port,
						"/api/file?path=inside.txt",
						{
							method,
							body: "x",
						},
					);
					check.equal(response.status, 405, `${method} refused`);
				}
			});
		},
	},
	{
		name: "tree lists root files and skips links that leave the root",
		run: async (check) => {
			const fx = await fixture();
			try {
				const tree = await listStudioTree(fx.root);
				const paths = tree.files.map((file) => file.path);
				check.ok(paths.includes("inside.txt"), "plain file");
				check.ok(paths.includes("link-in.txt"), "inside symlink");
				check.ok(paths.includes("src/sprite.mcpx"), "nested file");
				check.ok(!paths.includes("link-out.txt"), "escaping file link hidden");
				check.ok(
					!paths.some((path) => path.startsWith("link-dir")),
					"directory link not followed",
				);
				check.deepEqual(paths, [...paths].sort(), "bytewise order");
				check.equal(tree.truncated, false);
				const limited = await listStudioTree(fx.root, 2);
				check.equal(limited.files.length, 2);
				check.equal(limited.truncated, true);
			} finally {
				await rm(fx.base, { recursive: true, force: true });
			}
		},
	},
	{
		name: "pixels API decodes PNG with the core codec",
		run: async (check) => {
			await withServer(async (server) => {
				const response = await http(
					server.port,
					"/api/pixels?path=assets%2Fminecraft%2Ftextures%2Fitem%2Fsword.png",
				);
				check.equal(response.status, 200);
				const view = new DataView(
					response.body.buffer,
					response.body.byteOffset,
					response.body.byteLength,
				);
				check.equal(view.getUint32(0), 2, "width");
				check.equal(view.getUint32(4), 2, "height");
				check.deepEqual(
					[...response.body.subarray(8)],
					[255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 128],
					"exact RGBA, no premultiplication",
				);
				const notPng = await http(server.port, "/api/pixels?path=inside.txt");
				check.equal(notPng.status, 400);
			});
		},
	},
	{
		name: "model preview renders through the pack context",
		run: async (check) => {
			await withServer(async (server) => {
				const path = encodeURIComponent(
					"assets/minecraft/models/block/crate.json",
				);
				const three = await http(
					server.port,
					`/api/model-preview?path=${path}`,
				);
				check.equal(three.status, 200);
				const body = three.json<{
					report: { panels: { name: string }[]; warnings: unknown[] };
					png: string;
				}>();
				check.deepEqual(
					body.report.panels.map((panel) => panel.name),
					["front", "right", "top"],
				);
				check.equal(body.report.warnings.length, 0, "texture resolved");
				check.ok(
					Buffer.from(body.png, "base64").subarray(1, 4).toString() === "PNG",
					"png payload",
				);
				const display = await http(
					server.port,
					`/api/model-preview?path=${path}&view=display:gui&size=64&lighting=true`,
				);
				check.equal(display.status, 200);
				const report = display.json<{
					report: { display?: { slot: string }; size: number };
				}>().report;
				check.equal(report.display?.slot, "gui");
				check.equal(report.size, 64);
				const iso = await http(
					server.port,
					`/api/model-preview?path=${path}&view=iso:north-west`,
				);
				check.equal(iso.status, 200);
				const bad = await http(
					server.port,
					`/api/model-preview?path=${path}&view=sideways`,
				);
				check.equal(bad.status, 400);
				const badSize = await http(
					server.port,
					`/api/model-preview?path=${path}&size=100`,
				);
				check.equal(badSize.status, 400);
			});
		},
	},
	{
		name: "validate API reports validate-pack findings with root-relative paths",
		run: async (check) => {
			await withServer(async (server) => {
				const response = await http(server.port, "/api/validate");
				check.equal(response.status, 200);
				const body = response.json<{
					available: boolean;
					report: {
						command: string;
						path: string;
						findings: { path?: string }[];
					};
				}>();
				check.equal(body.available, true);
				check.equal(body.report.command, "validate-pack");
				check.equal(body.report.path, ".", "absolute root never leaks");
				check.ok(
					body.report.findings.every(
						(finding) =>
							finding.path === undefined || !finding.path.startsWith("/"),
					),
					"finding paths are relative",
				);
			});
		},
	},
	{
		name: "SSE stream says hello and pushes notified and watched changes",
		run: async (check) => {
			await withServer(
				async (server, fx) => {
					const pushed = await collectEvents(
						server.port,
						(events) => events.some((event) => event.event === "change"),
						() => server.notify(["src/sprite.mcpx"]),
					);
					check.equal(pushed[0]?.event, "hello");
					const change = pushed.find((event) => event.event === "change");
					check.deepEqual(JSON.parse(change?.data ?? "{}"), {
						paths: ["src/sprite.mcpx"],
					});
					const watched = await collectEvents(
						server.port,
						(events) =>
							events.some(
								(event) =>
									event.event === "change" &&
									event.data.includes("src/sprite.mcpx"),
							),
						async () => {
							// Give the recursive watcher a moment to arm on slow CI.
							await new Promise((resolve) => setTimeout(resolve, 150));
							await writeFile(
								join(fx.root, "src", "sprite.mcpx"),
								MCPX.replace("RR", "R."),
							);
						},
					);
					check.ok(
						watched.some(
							(event) =>
								event.event === "change" &&
								event.data.includes("src/sprite.mcpx"),
						),
						"file write reaches the stream",
					);
				},
				{ watch: true },
			);
		},
	},
	{
		name: "page and client are served with a strict CSP; a missing client explains itself",
		run: async (check) => {
			await withServer(async (server) => {
				const page = await http(server.port, "/");
				check.equal(page.status, 200);
				check.ok(page.text.includes('src="/client.js"'), "client script tag");
				const csp = String(page.headers["content-security-policy"] ?? "");
				check.ok(csp.includes("default-src 'none'"), "default-src none");
				check.ok(csp.includes("script-src 'self'"), "script-src self");
				const client = await http(server.port, "/client.js");
				check.equal(client.text, "/* client */");
			});
			await withServer(
				async (server) => {
					const page = await http(server.port, "/");
					check.ok(page.text.includes("bun run build"), "build hint");
					const client = await http(server.port, "/client.js");
					check.equal(client.status, 503);
				},
				{ clientScript: null },
			);
		},
	},
	{
		name: "studio target resolves directories and files; --port is validated",
		run: async (check) => {
			const fx = await fixture();
			try {
				const dir = await resolveStudioTarget(fx.root);
				check.equal(dir.root, fx.root);
				check.equal(dir.focus, undefined);
				const file = await resolveStudioTarget(
					join(fx.root, "src", "sprite.mcpx"),
				);
				check.equal(file.root, join(fx.root, "src"));
				check.equal(file.focus, "sprite.mcpx");
				check.equal(parseStudioPort(undefined), 0);
				check.equal(parseStudioPort("4310"), 4310);
				for (const bad of ["-1", "65536", "abc", "1.5"]) {
					let error: unknown;
					try {
						parseStudioPort(bad);
					} catch (caught) {
						error = caught;
					}
					check.ok(error instanceof McAssetError, `${bad} rejected`);
				}
			} finally {
				await rm(fx.base, { recursive: true, force: true });
			}
		},
	},
];
