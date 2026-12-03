#!/usr/bin/env node
// Real-browser smoke test for the `mc-asset/browser` entry.
//
// Pure Node builtins only (no Playwright/Puppeteer, no new dependencies):
//   1. `bun run build` (skipped with --skip-build) so dist/browser.js exists.
//   2. A tiny static server on 127.0.0.1 serves the test page, the bundle and
//      one fixture PNG.
//   3. A headless Chromium is launched with --remote-debugging-port=0 and
//      driven over a minimal CDP client (Node's built-in WebSocket).
//   4. The page imports dist/browser.js and runs encodePng, decodePng (its own
//      encoded output plus the fixture PNG) and renderModelPreview. The Node
//      bundle (dist/index.js) runs the same calls; results are compared byte
//      for byte, and every page console error / uncaught exception is
//      reported.
//
// Chromium path: CHROME_PATH overrides the default Chrome for Testing build.
// When no Chromium binary exists the run prints SKIP and exits 0.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_CHROME =
	"/Users/smile/.agent-browser/browsers/chrome-155.0.8059.84/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing";
const CHROME_PATH = process.env.CHROME_PATH ?? DEFAULT_CHROME;
const FIXTURE = "tests/cli/fixtures/px-8x8.png";
const BUILD_TIMEOUT_MS = 180000;
const SMOKE_TIMEOUT_MS = 90000;

const skipBuild = process.argv.includes("--skip-build");

const MODEL_PATH = "assets/demo/models/item/probe.json";
const MODEL_ID = "demo:item/probe";
const TEXTURE_PATH = "assets/demo/textures/probe.png";
const MODEL_TEXT = JSON.stringify({
	textures: { all: "demo:probe" },
	elements: [
		{
			from: [0, 0, 0],
			to: [8, 8, 8],
			rotation: { origin: [0, 0, 0], axis: "y", angle: 22.5 },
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

function log(line) {
	process.stdout.write(`${line}\n`);
}

function sha256(bytes) {
	return createHash("sha256").update(bytes).digest("hex");
}

function toBase64(bytes) {
	return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString(
		"base64",
	);
}

function fromBase64(text) {
	return new Uint8Array(Buffer.from(text, "base64"));
}

/** Deterministic RGBA pattern: fixed integer math, A=0 pixels keep hidden RGB. */
function smokePixels(width, height) {
	const pixels = new Uint8Array(width * height * 4);
	for (let y = 0; y < height; y += 1) {
		for (let x = 0; x < width; x += 1) {
			const offset = (y * width + x) * 4;
			pixels[offset] = (x * 37 + y * 11 + 5) & 0xff;
			pixels[offset + 1] = (x * 13 + y * 29 + 61) & 0xff;
			pixels[offset + 2] = (x * y * 7 + 3) & 0xff;
			pixels[offset + 3] =
				(x + y) % 5 === 0 ? 0 : (x * 3 + y * 5 + 17) & 0xff;
		}
	}
	return pixels;
}

const WIDTH = 13;
const HEIGHT = 9;
const PIXELS = smokePixels(WIDTH, HEIGHT);

/** Deterministic 16x16 RGBA texture used by the model-preview check. */
function texturePixels(size) {
	const pixels = new Uint8Array(size * size * 4);
	for (let y = 0; y < size; y += 1) {
		for (let x = 0; x < size; x += 1) {
			const offset = (y * size + x) * 4;
			pixels[offset] = (x * 17 + y * 3) & 0xff;
			pixels[offset + 1] = (x * 5 + y * 23 + 40) & 0xff;
			pixels[offset + 2] = (x * x + y * 11) & 0xff;
			pixels[offset + 3] = x % 4 === 0 && y % 3 === 0 ? 0 : 255;
		}
	}
	return pixels;
}

function firstDifference(actual, expected) {
	const length = Math.min(actual.length, expected.length);
	for (let index = 0; index < length; index += 1) {
		if (actual[index] !== expected[index]) {
			return `byte ${index}: browser=${actual[index]} node=${expected[index]}`;
		}
	}
	if (actual.length !== expected.length) {
		return `length browser=${actual.length} node=${expected.length}`;
	}
	return "no difference";
}

const results = [];
function compare(name, browserBytes, nodeBytes) {
	const equal =
		browserBytes.length === nodeBytes.length &&
		Buffer.compare(
			Buffer.from(browserBytes.buffer, browserBytes.byteOffset, browserBytes.byteLength),
			Buffer.from(nodeBytes.buffer, nodeBytes.byteOffset, nodeBytes.byteLength),
		) === 0;
	results.push({ name, equal });
	if (equal) {
		log(
			`[ok] ${name} sha256=${sha256(browserBytes)} bytes=${browserBytes.length}`,
		);
	} else {
		log(
			`[fail] ${name} browser sha256=${sha256(browserBytes)} bytes=${browserBytes.length} node sha256=${sha256(nodeBytes)} bytes=${nodeBytes.length} (${firstDifference(browserBytes, nodeBytes)})`,
		);
	}
}

/**
 * The browser bundle must not carry the Node-only PNG code path. Package
 * metadata (version and dependency names) is embedded on purpose, so this
 * matches code markers rather than the bare `pngjs` word.
 */
function checkBrowserBundleDependencies() {
	const code = readFileSync(join(ROOT, "dist", "browser.js"), "utf-8");
	const forbidden = [
		["node:zlib", "node:zlib import"],
		["node:buffer", "node:buffer import"],
		["require_pngjs", "pngjs module code"],
		["zlib binding closed", "pngjs zlib binding"],
	];
	const found = forbidden
		.filter(([token]) => code.includes(token))
		.map(([, label]) => label);
	const equal = found.length === 0;
	results.push({ name: "browser bundle dependency surface", equal });
	if (equal) {
		log("[ok] browser bundle carries no node:zlib, node:buffer, or pngjs code");
	} else {
		fail(`browser bundle contains ${found.join(", ")}`);
	}
	return equal;
}

function compareJson(name, browserValue, nodeValue) {
	const browserText = JSON.stringify(browserValue);
	const nodeText = JSON.stringify(nodeValue);
	const equal = browserText === nodeText;
	results.push({ name, equal });
	if (equal) {
		log(`[ok] ${name} ${browserText}`);
	} else {
		log(`[fail] ${name} browser=${browserText} node=${nodeText}`);
	}
}

function fail(message) {
	log(`SMOKE FAIL: ${message}`);
	process.exitCode = 1;
}

// Minimal CDP client over Node's built-in WebSocket.
class CdpClient {
	constructor(url) {
		this.ws = new WebSocket(url);
		this.nextId = 1;
		this.pending = new Map();
		this.listeners = new Set();
		this.closed = false;
		this.ws.addEventListener("message", (event) => {
			const message = JSON.parse(event.data);
			if (message.id !== undefined) {
				const pending = this.pending.get(message.id);
				if (pending === undefined) {
					return;
				}
				this.pending.delete(message.id);
				if (message.error !== undefined) {
					pending.reject(
						new Error(`${message.error.message} (${message.error.code})`),
					);
				} else {
					pending.resolve(message.result);
				}
				return;
			}
			for (const listener of this.listeners) {
				listener(message);
			}
		});
		this.ws.addEventListener("close", () => {
			this.closed = true;
			for (const pending of this.pending.values()) {
				pending.reject(new Error("CDP connection closed"));
			}
			this.pending.clear();
		});
	}

	opened() {
		return new Promise((resolveOpen, rejectOpen) => {
			if (this.ws.readyState === WebSocket.OPEN) {
				resolveOpen();
				return;
			}
			this.ws.addEventListener("open", () => resolveOpen(), { once: true });
			this.ws.addEventListener(
				"error",
				() => rejectOpen(new Error("CDP WebSocket failed to open")),
				{ once: true },
			);
		});
	}

	send(method, params = {}, sessionId) {
		return new Promise((resolveSend, rejectSend) => {
			if (this.closed) {
				rejectSend(new Error("CDP connection closed"));
				return;
			}
			const id = this.nextId;
			this.nextId += 1;
			this.pending.set(id, { resolve: resolveSend, reject: rejectSend });
			const payload = { id, method, params };
			if (sessionId !== undefined) {
				payload.sessionId = sessionId;
			}
			this.ws.send(JSON.stringify(payload));
		});
	}

	onEvent(listener) {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	close() {
		try {
			this.ws.close();
		} catch {}
	}
}

function waitForEvent(client, method, sessionId) {
	return new Promise((resolveEvent, rejectEvent) => {
		const off = client.onEvent((message) => {
			if (message.method === method && message.sessionId === sessionId) {
				off();
				resolveEvent(message.params);
			}
		});
	});
}

function startServer() {
	const server = createServer((request, response) => {
		const url = new URL(request.url ?? "/", "http://127.0.0.1");
		if (url.pathname === "/" || url.pathname === "/index.html") {
			response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
			response.end(PAGE_HTML);
			return;
		}
		if (url.pathname === "/browser.js") {
			response.writeHead(200, { "content-type": "text/javascript" });
			response.end(readFileSync(join(ROOT, "dist", "browser.js")));
			return;
		}
		if (url.pathname === `/fixtures/${FIXTURE.split("/").at(-1)}`) {
			response.writeHead(200, { "content-type": "image/png" });
			response.end(readFileSync(join(ROOT, FIXTURE)));
			return;
		}
		response.writeHead(404, { "content-type": "text/plain" });
		response.end("not found");
	});
	return new Promise((resolveListen, rejectListen) => {
		server.on("error", rejectListen);
		server.listen(0, "127.0.0.1", () => {
			const address = server.address();
			if (address === null || typeof address === "string") {
				rejectListen(new Error("static server has no TCP address"));
				return;
			}
			resolveListen({ server, port: address.port });
		});
	});
}

function launchChrome(profileDir) {
	const child = spawn(
		CHROME_PATH,
		[
			"--headless=new",
			"--disable-gpu",
			"--disable-extensions",
			"--disable-background-networking",
			"--no-first-run",
			"--no-default-browser-check",
			`--user-data-dir=${profileDir}`,
			"--remote-debugging-port=0",
			"--window-size=1024,768",
			"about:blank",
		],
		{ stdio: ["ignore", "ignore", "pipe"] },
	);
	const endpoint = new Promise((resolveEndpoint, rejectEndpoint) => {
		let buffer = "";
		const timer = setTimeout(() => {
			rejectEndpoint(new Error("Chromium did not print a DevTools endpoint"));
		}, 30000);
		child.stderr.on("data", (chunk) => {
			buffer += chunk.toString("utf-8");
			const match = buffer.match(/DevTools listening on (ws:\/\/\S+)/);
			if (match !== null) {
				clearTimeout(timer);
				resolveEndpoint(match[1]);
			}
		});
		child.on("exit", (code) => {
			clearTimeout(timer);
			rejectEndpoint(
				new Error(`Chromium exited before CDP was ready (code ${code})`),
			);
		});
	});
	return { child, endpoint };
}

function buildTexturePng(sdk) {
	const canvas = sdk.createCanvas(16, 16);
	const layer = sdk.addLayer(canvas, { id: "base" });
	sdk.replaceLayerPixels(canvas, layer.id, texturePixels(16));
	return sdk.encodePng(canvas);
}

async function runNodeSide(sdk, payload) {
	const pixels = fromBase64(payload.pixels);
	const canvas = sdk.createCanvas(payload.width, payload.height);
	const layer = sdk.addLayer(canvas, { id: "base" });
	sdk.replaceLayerPixels(canvas, layer.id, pixels);
	const png = sdk.encodePng(canvas);
	const round = sdk.decodePng(png);
	const fixture = new Uint8Array(readFileSync(join(ROOT, FIXTURE)));
	const fixtureDecoded = sdk.decodePng(fixture);
	const preview = await sdk.renderModelPreview(payload.model, {
		path: payload.modelPath,
		modelId: payload.modelId,
		size: 64,
		view: { kind: "isometric", direction: "south-east" },
		context: sdk.createMemoryModelContext({
			[payload.texturePath]: fromBase64(payload.texture),
		}),
	});
	return {
		encodePng: png,
		round: {
			width: round.canvas.width,
			height: round.canvas.height,
			pixels: round.canvas.layers[0].pixels,
			warnings: round.warnings,
		},
		fixture: {
			width: fixtureDecoded.canvas.width,
			height: fixtureDecoded.canvas.height,
			pixels: fixtureDecoded.canvas.layers[0].pixels,
			warnings: fixtureDecoded.warnings,
		},
		preview: { png: preview.png, report: preview.report },
	};
}

const PAGE_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>mc-asset browser smoke</title><link rel="icon" href="data:,"></head>
<body>
<h1>mc-asset browser smoke</h1>
<script type="module">
function encodeBase64(bytes) {
	let binary = "";
	const chunk = 0x8000;
	for (let offset = 0; offset < bytes.length; offset += chunk) {
		binary += String.fromCharCode.apply(
			null,
			bytes.subarray(offset, offset + chunk),
		);
	}
	return btoa(binary);
}

function decodeBase64(text) {
	const binary = atob(text);
	const bytes = new Uint8Array(binary.length);
	for (let index = 0; index < binary.length; index += 1) {
		bytes[index] = binary.charCodeAt(index);
	}
	return bytes;
}

async function digest(bytes) {
	const hash = await crypto.subtle.digest("SHA-256", bytes);
	return Array.from(new Uint8Array(hash), (byte) =>
		byte.toString(16).padStart(2, "0"),
	).join("");
}

window.__smokeReady = (async () => {
	const api = await import("/browser.js");
	window.__smoke = async (payload) => {
		const pixels = decodeBase64(payload.pixels);
		const canvas = api.createCanvas(payload.width, payload.height);
		const layer = api.addLayer(canvas, { id: "base" });
		api.replaceLayerPixels(canvas, layer.id, pixels);
		const png = api.encodePng(canvas);
		const round = api.decodePng(png);
		const fixtureBytes = new Uint8Array(
			await (await fetch("/fixtures/${FIXTURE.split("/").at(-1)}")).arrayBuffer(),
		);
		const fixture = api.decodePng(fixtureBytes);
		const preview = await api.renderModelPreview(payload.model, {
			path: payload.modelPath,
			modelId: payload.modelId,
			size: 64,
			view: { kind: "isometric", direction: "south-east" },
			context: api.createMemoryModelContext({
				[payload.texturePath]: decodeBase64(payload.texture),
			}),
		});
		return {
			encodePng: { bytes: encodeBase64(png), sha256: await digest(png) },
			round: {
				width: round.canvas.width,
				height: round.canvas.height,
				pixels: encodeBase64(round.canvas.layers[0].pixels),
				warnings: round.warnings,
			},
			fixture: {
				width: fixture.canvas.width,
				height: fixture.canvas.height,
				pixels: encodeBase64(fixture.canvas.layers[0].pixels),
				warnings: fixture.warnings,
			},
			preview: {
				png: encodeBase64(preview.png),
				sha256: await digest(preview.png),
				report: preview.report,
			},
		};
	};
})();
window.__smokeReady.catch((error) => {
	window.__smokeLoadError = String(error && error.stack ? error.stack : error);
});
</script>
</body>
</html>`;

async function main() {
	if (!existsSync(CHROME_PATH)) {
		log(`SKIP: Chromium not found at ${CHROME_PATH}`);
		log("Set CHROME_PATH to a Chrome/Chromium binary to run this smoke test.");
		return;
	}
	if (!existsSync(join(ROOT, FIXTURE))) {
		fail(`fixture ${FIXTURE} is missing`);
		return;
	}
	if (!skipBuild) {
		log("running: bun run build");
		const build = spawnSync("bun", ["run", "build"], {
			cwd: ROOT,
			stdio: "inherit",
			timeout: BUILD_TIMEOUT_MS,
		});
		if (build.error !== undefined) {
			fail(`build could not start: ${build.error.message}`);
			return;
		}
		if ((build.status ?? 1) !== 0) {
			fail(`build failed with code ${build.status}`);
			return;
		}
	} else if (!existsSync(join(ROOT, "dist", "browser.js"))) {
		fail("dist/browser.js is missing; run without --skip-build");
		return;
	}

	const sdk = await import(pathToFileURL(join(ROOT, "dist", "index.js")).href);
	if (!checkBrowserBundleDependencies()) {
		return;
	}
	const payload = {
		width: WIDTH,
		height: HEIGHT,
		pixels: toBase64(PIXELS),
		model: MODEL_TEXT,
		modelPath: MODEL_PATH,
		modelId: MODEL_ID,
		texturePath: TEXTURE_PATH,
		texture: toBase64(buildTexturePng(sdk)),
	};
	const node = await runNodeSide(sdk, payload);

	const { server, port } = await startServer();
	const profileDir = mkdtempSync(join(tmpdir(), "mc-asset-chrome-"));
	const { child, endpoint } = launchChrome(profileDir);
	let client;
	const timeout = setTimeout(() => {
		fail(`timed out after ${SMOKE_TIMEOUT_MS / 1000}s`);
		process.exit(1);
	}, SMOKE_TIMEOUT_MS);

	const consoleErrors = [];
	try {
		const wsUrl = await endpoint;
		client = new CdpClient(wsUrl);
		await client.opened();
		const { targetId } = await client.send("Target.createTarget", {
			url: "about:blank",
		});
		const { sessionId } = await client.send("Target.attachToTarget", {
			targetId,
			flatten: true,
		});
		client.onEvent((message) => {
			if (message.sessionId !== sessionId) {
				return;
			}
			if (message.method === "Runtime.exceptionThrown") {
				const details = message.params.exceptionDetails;
				consoleErrors.push(
					`uncaught exception: ${details.exception?.description ?? details.text}`,
				);
			} else if (message.method === "Runtime.consoleAPICalled") {
				if (message.params.type === "error") {
					consoleErrors.push(
						`console.error: ${message.params.args
							.map((arg) => arg.value ?? arg.description ?? arg.type)
							.join(" ")}`,
					);
				}
			} else if (message.method === "Log.entryAdded") {
				if (message.params.entry.level === "error") {
					consoleErrors.push(
						`log error: ${message.params.entry.text} ${message.params.entry.url ?? ""}`,
					);
				}
			}
		});
		await client.send("Page.enable", {}, sessionId);
		await client.send("Runtime.enable", {}, sessionId);
		await client.send("Log.enable", {}, sessionId);
		const loaded = waitForEvent(client, "Page.loadEventFired", sessionId);
		await client.send(
			"Page.navigate",
			{ url: `http://127.0.0.1:${port}/` },
			sessionId,
		);
		await loaded;

		const evaluation = await client.send(
			"Runtime.evaluate",
			{
				expression: `__smokeReady.then(() => window.__smoke(${JSON.stringify(payload)}))`,
				awaitPromise: true,
				returnByValue: true,
			},
			sessionId,
		);
		if (evaluation.exceptionDetails !== undefined) {
			const description =
				evaluation.exceptionDetails.exception?.description ??
				evaluation.exceptionDetails.text;
			fail(`page evaluation threw: ${description}`);
			return;
		}
		const browser = evaluation.result.value;
		if (browser === undefined || browser === null) {
			fail("page evaluation returned no value");
			return;
		}

		const roundPixels = fromBase64(browser.round.pixels);
		const fixturePixels = fromBase64(browser.fixture.pixels);
		compare("encodePng", fromBase64(browser.encodePng.bytes), node.encodePng);
		compare(
			"decodePng(encodePng output) pixels",
			roundPixels,
			node.round.pixels,
		);
		compareJson("decodePng(encodePng output) size", {
			width: browser.round.width,
			height: browser.round.height,
		}, { width: node.round.width, height: node.round.height });
		compareJson(
			"decodePng(encodePng output) warnings",
			browser.round.warnings,
			node.round.warnings,
		);
		compare(
			`decodePng(${FIXTURE.split("/").at(-1)}) pixels`,
			fixturePixels,
			node.fixture.pixels,
		);
		compareJson("decodePng(fixture) size", {
			width: browser.fixture.width,
			height: browser.fixture.height,
		}, { width: node.fixture.width, height: node.fixture.height });
		compareJson(
			"decodePng(fixture) warnings",
			browser.fixture.warnings,
			node.fixture.warnings,
		);
		compare("renderModelPreview", fromBase64(browser.preview.png), node.preview.png);
		compareJson(
			"renderModelPreview report",
			browser.preview.report,
			node.preview.report,
		);
	} catch (error) {
		fail(error instanceof Error ? error.message : String(error));
	} finally {
		clearTimeout(timeout);
		client?.close();
		child.kill("SIGKILL");
		server.close();
		rmSync(profileDir, {
			recursive: true,
			force: true,
			maxRetries: 10,
			retryDelay: 100,
		});
	}

	if (consoleErrors.length > 0) {
		for (const message of consoleErrors) {
			log(`[console] ${message}`);
		}
		fail(`browser reported ${consoleErrors.length} console error(s)`);
		return;
	}
	log("browser console errors: 0");
	const failed = results.filter((result) => !result.equal);
	if (failed.length > 0) {
		fail(`${failed.length} of ${results.length} checks differ`);
		return;
	}
	log(`SMOKE PASS: ${results.length} checks byte-identical`);
}

main().catch((error) => {
	fail(error instanceof Error ? error.stack ?? error.message : String(error));
});
