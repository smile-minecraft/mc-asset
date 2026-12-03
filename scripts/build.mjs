#!/usr/bin/env node
// Release build helper (runs under plain Node; Bun is only the bundler).
// Contract for downstream packaging consumers:
//   - dist/index.js      library bundle (keeps the existing CI dist check).
//   - dist/browser.js    browser-safe library bundle (no fs/path/os imports).
//   - dist/studio-client.js  studio workbench browser bundle (also embedded
//                        into dist/mc-asset.js).
//   - dist/mc-asset.js   CLI bundle, Node-runnable, directly executable.
//   - dist/types/**      ESM declarations for both library entries.
//   - bin/mc-asset.js    committed launcher handing off to dist/mc-asset.js.
// Re-run with `bun run build` (or `node scripts/build.mjs` with Bun on PATH).
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	readFileSync,
	readdirSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SHEBANG = "#!/usr/bin/env node\n";

function runBuild(args) {
	const result = spawnSync("bun", ["build", ...args], {
		cwd: ROOT,
		stdio: "inherit",
	});
	if ((result.status ?? 1) !== 0) {
		process.exit(result.status ?? 1);
	}
}

function addShebang(path) {
	const text = readFileSync(path, "utf-8");
	if (!text.startsWith(SHEBANG)) {
		writeFileSync(path, SHEBANG + text);
	}
	chmodSync(path, 0o755);
}

// Bun labels the Node builtins it inlines for a browser target with a
// `// node:<name>` source marker. There is no import left in the output,
// but relabel the marker so a dependency check can tell the two apart.
function relabelBrowserPolyfills(path) {
	const text = readFileSync(path, "utf-8");
	writeFileSync(path, text.replace(/^\/\/ node:[a-z/]+$/gm, "// bundled polyfill"));
}

// src/studio/client-asset.ts holds this exact string literal; replace it
// with the client bundle text. Exactly one occurrence must exist, so a
// bundler change that drops or duplicates the placeholder fails the build.
const STUDIO_PLACEHOLDER = '"__MC_ASSET_STUDIO_CLIENT_BUNDLE__"';
function embedStudioClient(cliPath, clientPath) {
	const cli = readFileSync(cliPath, "utf-8");
	const parts = cli.split(STUDIO_PLACEHOLDER);
	if (parts.length !== 2) {
		console.error(
			`build: expected one studio client placeholder in ${cliPath}, found ${parts.length - 1}.`,
		);
		process.exit(1);
	}
	const client = JSON.stringify(readFileSync(clientPath, "utf-8"));
	writeFileSync(cliPath, parts.join(client));
}

// The source tree imports with explicit `.ts` extensions (needed by Bun and
// by tsc's bundler resolution). Published declarations point at the emitted
// `.js` files instead, so consumers under Node's ESM resolver can follow them.
function rewriteDeclarationSpecifiers(dir) {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) {
			rewriteDeclarationSpecifiers(full);
			continue;
		}
		if (!entry.isFile() || !entry.name.endsWith(".d.ts")) {
			continue;
		}
		const original = readFileSync(full, "utf-8");
		const next = original.replace(
			/((?:\.\.?\/)[^"']+)\.ts(["'])/g,
			"$1.js$2",
		);
		if (next !== original) {
			writeFileSync(full, next);
		}
	}
}

runBuild(["src/index.ts", "--outdir", "dist", "--target", "node", "--format", "esm"]);
runBuild([
	"src/sdk/browser.ts",
	"--outfile",
	"dist/browser.js",
	"--target",
	"browser",
	"--format",
	"esm",
]);
// The studio workbench client: a browser bundle that reaches the engine only
// through the browser-safe SDK. It is written next to the other bundles and
// then embedded into the CLI bundle (see embedStudioClient), so every way the
// CLI ships carries the workbench without extra files or a CDN.
runBuild([
	"src/studio/client/main.ts",
	"--outfile",
	"dist/studio-client.js",
	"--target",
	"browser",
	"--format",
	"esm",
]);
relabelBrowserPolyfills(join(ROOT, "dist", "studio-client.js"));
runBuild([
	"src/cli/index.ts",
	"--outfile",
	"dist/mc-asset.js",
	"--target",
	"node",
	"--format",
	"esm",
]);
embedStudioClient(
	join(ROOT, "dist", "mc-asset.js"),
	join(ROOT, "dist", "studio-client.js"),
);
addShebang(join(ROOT, "dist", "mc-asset.js"));
relabelBrowserPolyfills(join(ROOT, "dist", "browser.js"));

const tsc = join(ROOT, "node_modules", "typescript", "bin", "tsc");
const declarations = spawnSync(
	process.execPath,
	[tsc, "-p", "src/sdk/tsconfig.build.json"],
	{ cwd: ROOT, stdio: "inherit" },
);
if ((declarations.status ?? 1) !== 0) {
	process.exit(declarations.status ?? 1);
}
rewriteDeclarationSpecifiers(join(ROOT, "dist", "types"));
