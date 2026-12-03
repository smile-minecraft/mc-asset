import { createHash } from "node:crypto";
import {
	mkdir,
	readdir,
	readFile,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { parseGridFile } from "../../src/cli/grid.ts";
import { decodePng } from "../../src/io/png.ts";
import { parseMcpx } from "../../src/mcpx/index.ts";
import { gridTextFromMcpx } from "../../src/studio/edit.ts";
import {
	type StudioServer,
	startStudioServer,
} from "../../src/studio/server.ts";
import {
	applyEditSteps,
	cloneCanvas,
	hasNineBorderChanged,
	paletteRecolorOperations,
	parseEditSteps,
} from "../../src/studio/steps.ts";
import { http, type StudioCase, type StudioCheck, tempDir } from "./support.ts";

export type { StudioCheck } from "./support.ts";

const TOKEN = "test-token-0123456789abcdef";

const MCPX = `mcpx 1

[canvas]
width = 2
height = 1

[palette]
. = transparent
R = #FF0000FF role=base

[layer base]
visible = true
opacity = 1.000

[grid]
R.
`;

const GRID = `[palette]
. = transparent
R = #FF0000FF role=base

[grid]
R.
.R
`;

const NINE = JSON.stringify({
	gui: {
		scaling: {
			type: "nine_slice",
			width: 4,
			height: 4,
			border: { left: 1, top: 1, right: 1, bottom: 1 },
		},
	},
});

function sha(text: string | Uint8Array): string {
	return createHash("sha256").update(text).digest("hex");
}

interface Fixture {
	readonly base: string;
	readonly root: string;
}

async function fixture(): Promise<Fixture> {
	const base = await tempDir("mc-asset-studio-edit-");
	const root = join(base, "root");
	await mkdir(join(root, "src"), { recursive: true });
	await mkdir(join(root, "gui"), { recursive: true });
	await mkdir(join(base, "outside"), { recursive: true });
	await writeFile(join(root, "src", "a.mcpx"), MCPX);
	await writeFile(join(root, "src", "b.grid"), GRID);
	await writeFile(join(root, "gui", "panel.png.mcmeta"), NINE);
	await writeFile(join(base, "outside", "victim.mcpx"), MCPX);
	await symlink(
		join(base, "outside", "victim.mcpx"),
		join(root, "src", "link.mcpx"),
	);
	return { base, root };
}

async function withServer(
	run: (server: StudioServer, fx: Fixture) => Promise<void>,
	allowWrite = true,
): Promise<void> {
	const fx = await fixture();
	const server = await startStudioServer({
		root: fx.root,
		port: 0,
		watch: false,
		clientScript: "/* client */",
		allowWrite,
		writeToken: TOKEN,
	});
	try {
		await run(server, fx);
	} finally {
		await server.close();
		await rm(fx.base, { recursive: true, force: true });
	}
}

function writeHeaders(
	port: number,
	overrides: Record<string, string> = {},
): Record<string, string> {
	return {
		origin: `http://127.0.0.1:${port}`,
		"content-type": "application/json",
		"x-mc-asset-token": TOKEN,
		...overrides,
	};
}

function post(
	port: number,
	path: string,
	body: unknown,
	headers: Record<string, string>,
) {
	return http(port, path, {
		method: "POST",
		headers,
		body: JSON.stringify(body),
	});
}

const SET_GREEN = [
	{ operations: [{ type: "setPixel", x: 1, y: 0, color: "#00FF00FF" }] },
];

async function expectUnchanged(check: StudioCheck, fx: Fixture, label: string) {
	check.equal(
		await readFile(join(fx.root, "src", "a.mcpx"), "utf-8"),
		MCPX,
		`${label}: file untouched`,
	);
}

export const STUDIO_EDIT_CASES: StudioCase[] = [
	{
		name: "writes are disabled unless --allow-write, and the page carries no token",
		run: async (check) => {
			await withServer(async (server, fx) => {
				check.equal(server.writeToken, undefined);
				const page = await http(server.port, "/");
				check.ok(!page.text.includes("mc-asset-write-token"), "no token meta");
				const info = await http(server.port, "/api/info");
				check.equal(info.json<{ writable: boolean }>().writable, false);
				const response = await post(
					server.port,
					"/api/edit",
					{ path: "src/a.mcpx", baseHash: sha(MCPX), steps: SET_GREEN },
					writeHeaders(server.port),
				);
				check.equal(response.status, 403);
				check.equal(
					response.json<{ error: { code: string } }>().error.code,
					"WRITE_DISABLED",
				);
				await expectUnchanged(check, fx, "read-only");
			}, false);
		},
	},
	{
		name: "write API refuses missing or wrong token, Origin, Host, and content type",
		run: async (check) => {
			await withServer(async (server, fx) => {
				const body = {
					path: "src/a.mcpx",
					baseHash: sha(MCPX),
					steps: SET_GREEN,
				};
				const port = server.port;
				const cases: [string, Record<string, string>, number, string][] = [
					[
						"missing token",
						writeHeaders(port, { "x-mc-asset-token": "" }),
						403,
						"BAD_TOKEN",
					],
					[
						"wrong token",
						writeHeaders(port, {
							"x-mc-asset-token": `${TOKEN.slice(0, -1)}x`,
						}),
						403,
						"BAD_TOKEN",
					],
					[
						"foreign origin",
						writeHeaders(port, { origin: "http://evil.example" }),
						403,
						"FORBIDDEN_ORIGIN",
					],
					[
						"other port origin",
						writeHeaders(port, { origin: `http://127.0.0.1:${port + 1}` }),
						403,
						"FORBIDDEN_ORIGIN",
					],
					[
						"cross-site fetch",
						writeHeaders(port, { "sec-fetch-site": "same-site" }),
						403,
						"FORBIDDEN_ORIGIN",
					],
					[
						"non-loopback host",
						writeHeaders(port, { host: `evil.example:${port}` }),
						403,
						"FORBIDDEN_HOST",
					],
					[
						"form content type",
						writeHeaders(port, {
							"content-type": "application/x-www-form-urlencoded",
						}),
						415,
						"UNSUPPORTED_MEDIA_TYPE",
					],
					[
						"text content type",
						writeHeaders(port, { "content-type": "text/plain" }),
						415,
						"UNSUPPORTED_MEDIA_TYPE",
					],
				];
				for (const [label, headers, status, code] of cases) {
					const response = await post(port, "/api/edit", body, headers);
					check.equal(response.status, status, label);
					check.equal(
						response.json<{ error: { code: string } }>().error.code,
						code,
						label,
					);
				}
				const noOrigin = { ...writeHeaders(port) } as Record<string, string>;
				delete noOrigin.origin;
				const missingOrigin = await post(port, "/api/edit", body, noOrigin);
				check.equal(missingOrigin.status, 403, "missing Origin");
				await expectUnchanged(check, fx, "refused writes");
				const page = await http(port, "/");
				check.ok(
					page.text.includes(`content="${TOKEN}"`),
					"page embeds the token",
				);
			});
		},
	},
	{
		name: "hash conflict refuses the write and reports the current hash",
		run: async (check) => {
			await withServer(async (server, fx) => {
				const agentText = MCPX.replace("R.", "RR");
				await writeFile(join(fx.root, "src", "a.mcpx"), agentText);
				const response = await post(
					server.port,
					"/api/edit",
					{ path: "src/a.mcpx", baseHash: sha(MCPX), steps: SET_GREEN },
					writeHeaders(server.port),
				);
				check.equal(response.status, 409);
				const error = response.json<{
					error: { code: string; currentHash: string };
				}>().error;
				check.equal(error.code, "CONFLICT");
				check.equal(error.currentHash, sha(agentText));
				check.equal(
					await readFile(join(fx.root, "src", "a.mcpx"), "utf-8"),
					agentText,
					"agent version kept",
				);
				const badHash = await post(
					server.port,
					"/api/edit",
					{ path: "src/a.mcpx", baseHash: "nope", steps: SET_GREEN },
					writeHeaders(server.port),
				);
				check.equal(badHash.status, 400);
			});
		},
	},
	{
		name: "a write runs batch operations through the engine and replaces the file atomically",
		run: async (check) => {
			await withServer(async (server, fx) => {
				const response = await post(
					server.port,
					"/api/edit",
					{ path: "src/a.mcpx", baseHash: sha(MCPX), steps: SET_GREEN },
					writeHeaders(server.port),
				);
				check.equal(response.status, 200, response.text);
				const result = response.json<{
					hash: string;
					operations: number;
					path: string;
				}>();
				const written = await readFile(join(fx.root, "src", "a.mcpx"), "utf-8");
				check.equal(result.hash, sha(written), "hash of the written bytes");
				check.equal(result.operations, 1);
				const canvas = parseMcpx(written);
				check.deepEqual(
					[...(canvas.layers[0]?.pixels ?? [])],
					[255, 0, 0, 255, 0, 255, 0, 255],
				);
				check.ok(written.includes("role=base"), "role kept");
				const names = await readdir(join(fx.root, "src"));
				check.ok(
					!names.some((name) => name.endsWith(".tmp")),
					"no temp file left",
				);
				const second = await post(
					server.port,
					"/api/edit",
					{
						path: "src/a.mcpx",
						baseHash: result.hash,
						steps: [{ operations: [{ type: "clearPixel", x: 0, y: 0 }] }],
					},
					writeHeaders(server.port),
				);
				check.equal(second.status, 200, "chained write on the returned hash");
			});
		},
	},
	{
		name: "invalid operations are engine errors and leave the file untouched",
		run: async (check) => {
			await withServer(async (server, fx) => {
				for (const steps of [
					[
						{
							operations: [
								{ type: "setPixel", x: 9, y: 0, color: "#00FF00FF" },
							],
						},
					],
					[{ operations: [{ type: "explode" }] }],
					[
						{
							operations: [
								{ type: "setPixel", x: 0, y: 0, color: "#00FF00FF" },
							],
						},
						{
							operations: [
								{ type: "setPixel", x: 0, y: 9, color: "#00FF00FF" },
							],
						},
					],
					[{ palette: { id: "Q", color: "#123456FF" } }],
					{ not: "an array" },
				]) {
					const response = await post(
						server.port,
						"/api/edit",
						{ path: "src/a.mcpx", baseHash: sha(MCPX), steps },
						writeHeaders(server.port),
					);
					check.ok(
						response.status === 422 || response.status === 400,
						`refused ${JSON.stringify(steps)} (${response.status})`,
					);
				}
				await expectUnchanged(check, fx, "engine errors");
			});
		},
	},
	{
		name: "write paths keep the realpath boundary",
		run: async (check) => {
			await withServer(async (server, fx) => {
				for (const path of [
					"src/link.mcpx",
					"../outside/victim.mcpx",
					"/etc/hosts",
					"src/../../outside/victim.mcpx",
				]) {
					const response = await post(
						server.port,
						"/api/edit",
						{ path, baseHash: sha(MCPX), steps: SET_GREEN },
						writeHeaders(server.port),
					);
					check.equal(response.status, 403, path);
				}
				check.equal(
					await readFile(join(fx.base, "outside", "victim.mcpx"), "utf-8"),
					MCPX,
					"outside file untouched",
				);
				const png = await post(
					server.port,
					"/api/edit",
					{
						path: "gui/panel.png.mcmeta",
						baseHash: sha(NINE),
						steps: SET_GREEN,
					},
					writeHeaders(server.port),
				);
				check.equal(png.status, 400, "only sources are editable");
			});
		},
	},
	{
		name: ".grid writes stay in grid form and the optional PNG matches",
		run: async (check) => {
			await withServer(async (server, fx) => {
				const response = await post(
					server.port,
					"/api/edit",
					{
						path: "src/b.grid",
						baseHash: sha(GRID),
						steps: [
							{
								operations: [
									{ type: "setPixel", x: 1, y: 0, color: "#0000FFFF" },
								],
							},
						],
						writePng: true,
					},
					writeHeaders(server.port),
				);
				check.equal(response.status, 200, response.text);
				check.equal(response.json<{ png: string }>().png, "src/b.png");
				const text = await readFile(join(fx.root, "src", "b.grid"), "utf-8");
				check.ok(
					!text.includes("mcpx 1") && !text.includes("[canvas]"),
					"no mcpx header",
				);
				check.ok(
					text.startsWith("[palette]\n. = transparent\n"),
					"grid palette form",
				);
				const canvas = parseGridFile(text);
				const decoded = decodePng(
					new Uint8Array(await readFile(join(fx.root, "src", "b.png"))),
				).canvas;
				check.deepEqual(
					[...(decoded.layers[0]?.pixels ?? [])],
					[...(canvas.layers[0]?.pixels ?? [])],
					"PNG equals source",
				);
				check.deepEqual(
					[...(canvas.layers[0]?.pixels ?? []).subarray(4, 8)],
					[0, 0, 255, 255],
				);
				const layered = await post(
					server.port,
					"/api/edit",
					{
						path: "src/b.grid",
						baseHash: sha(text),
						steps: [
							{ operations: [{ type: "createLayer", layerId: "extra" }] },
						],
					},
					writeHeaders(server.port),
				);
				check.equal(layered.status, 422, "grid must stay single-layer");
			});
		},
	},
	{
		name: "palette recolor expands to batch operations and keeps symbol and role",
		run: async (check) => {
			const canvas = parseMcpx(MCPX);
			const recolor = paletteRecolorOperations(canvas, "R", "#3366CCFF");
			check.deepEqual(recolor.operations, [
				{
					type: "fillRect",
					layerId: "base",
					selection: "color:base:255,0,0,255",
					color: "#3366CCFF",
				},
			]);
			const work = cloneCanvas(canvas);
			applyEditSteps(
				work,
				parseEditSteps([{ palette: { id: "R", color: "#3366CCFF" } }]),
			);
			check.deepEqual(
				[...(canvas.layers[0]?.pixels ?? [])].slice(0, 4),
				[255, 0, 0, 255],
				"source canvas untouched",
			);
			check.deepEqual(
				[...(work.layers[0]?.pixels ?? [])].slice(0, 4),
				[0x33, 0x66, 0xcc, 255],
			);
			await withServer(async (server, fx) => {
				const response = await post(
					server.port,
					"/api/edit",
					{
						path: "src/a.mcpx",
						baseHash: sha(MCPX),
						steps: [{ palette: { id: "R", color: "#3366CCFF" } }],
					},
					writeHeaders(server.port),
				);
				check.equal(response.status, 200, response.text);
				const written = await readFile(join(fx.root, "src", "a.mcpx"), "utf-8");
				check.ok(
					written.includes("R = #3366CCFF role=base"),
					"entry recolored in place",
				);
				check.ok(!written.includes("#FF0000FF"), "old colour gone");
				const transparent = await post(
					server.port,
					"/api/edit",
					{
						path: "src/a.mcpx",
						baseHash: sha(written),
						steps: [{ palette: { id: ".", color: "#FFFFFFFF" } }],
					},
					writeHeaders(server.port),
				);
				check.equal(transparent.status, 422, "transparent entry is reserved");
			});
		},
	},
	{
		name: "nine-slice border writes back to .mcmeta with hash check and geometry validation",
		run: async (check) => {
			await withServer(async (server, fx) => {
				const target = join(fx.root, "gui", "panel.png.mcmeta");
				const border = { left: 2, top: 1, right: 1, bottom: 2 };
				const ok = await post(
					server.port,
					"/api/mcmeta-border",
					{ path: "gui/panel.png.mcmeta", baseHash: sha(NINE), border },
					writeHeaders(server.port),
				);
				check.equal(ok.status, 200, ok.text);
				const written = await readFile(target, "utf-8");
				const doc = JSON.parse(written) as {
					gui: { scaling: { border: unknown; width: number } };
				};
				check.deepEqual(doc.gui.scaling.border, border);
				check.equal(doc.gui.scaling.width, 4, "other fields kept");
				check.equal(ok.json<{ hash: string }>().hash, sha(written));
				const stale = await post(
					server.port,
					"/api/mcmeta-border",
					{ path: "gui/panel.png.mcmeta", baseHash: sha(NINE), border },
					writeHeaders(server.port),
				);
				check.equal(stale.status, 409, "stale hash");
				const overflow = await post(
					server.port,
					"/api/mcmeta-border",
					{
						path: "gui/panel.png.mcmeta",
						baseHash: sha(written),
						border: { left: 3, top: 0, right: 3, bottom: 0 },
					},
					writeHeaders(server.port),
				);
				check.equal(overflow.status, 422, "border wider than the sprite");
				const negative = await post(
					server.port,
					"/api/mcmeta-border",
					{
						path: "gui/panel.png.mcmeta",
						baseHash: sha(written),
						border: { left: -1, top: 0, right: 0, bottom: 0 },
					},
					writeHeaders(server.port),
				);
				check.equal(negative.status, 400);
				const noToken = await post(
					server.port,
					"/api/mcmeta-border",
					{ path: "gui/panel.png.mcmeta", baseHash: sha(written), border },
					writeHeaders(server.port, { "x-mc-asset-token": "" }),
				);
				check.equal(noToken.status, 403);
				check.equal(
					await readFile(target, "utf-8"),
					written,
					"refused writes left it alone",
				);
			});
		},
	},
	{
		name: "file API exposes the content hash used as the write base",
		run: async (check) => {
			await withServer(async (server) => {
				const response = await http(server.port, "/api/file?path=src%2Fa.mcpx");
				check.equal(response.headers["x-content-sha256"], sha(MCPX));
			});
		},
	},
	{
		name: "grid text extraction keeps tokenized grids",
		run: (check) => {
			const mcpx =
				"mcpx 1\n\n[canvas]\nwidth = 1\nheight = 1\n\n[palette]\n. = #00000000\nab = #FF0000FF\n\n[layer base]\nvisible = true\nopacity = 1.000\n\n[grid tokens]\nab\n";
			check.equal(
				gridTextFromMcpx(mcpx),
				"[palette]\n. = transparent\nab = #FF0000FF\n\n[grid tokens]\nab\n",
			);
		},
	},
	{
		name: "nine-slice change detection compares staged border against authored border",
		run: (check) => {
			const authored = { left: 2, top: 2, right: 2, bottom: 2 };
			check.equal(hasNineBorderChanged(authored, null), false);
			check.equal(hasNineBorderChanged(authored, { ...authored }), false);
			check.equal(
				hasNineBorderChanged(authored, {
					left: 3,
					top: 2,
					right: 2,
					bottom: 2,
				}),
				true,
			);
			check.equal(hasNineBorderChanged(undefined, authored), false);
		},
	},
];
