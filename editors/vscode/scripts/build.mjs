#!/usr/bin/env node
// Build the extension host bundle (Node, CommonJS, `vscode` external) and the
// webview bundle (browser). The webview imports the repository's browser-safe
// SDK directly, so the preview renders with the same engine as the CLI.
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

function bunBuild(args) {
	const result = spawnSync("bun", ["build", ...args], { cwd: ROOT, stdio: "inherit" });
	if ((result.status ?? 1) !== 0) process.exit(result.status ?? 1);
}

bunBuild([
	"src/extension.ts",
	"--outfile",
	"dist/extension.js",
	"--target",
	"node",
	"--format",
	"cjs",
	"--external",
	"vscode",
]);
bunBuild([
	"src/webview.ts",
	"--outfile",
	"dist/webview.js",
	"--target",
	"browser",
	"--format",
	"esm",
]);
