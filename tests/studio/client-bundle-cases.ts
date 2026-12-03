import { mkdir, rm, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
	openSourceClient,
	type StudioClientSource,
} from "../../src/studio/client-asset.ts";
import { startStudioServer } from "../../src/studio/server.ts";
import { http, type StudioCase, tempDir } from "./support.ts";

export type { StudioCheck } from "./support.ts";

// Fixed whole-second timestamps keep the mtime ordering independent of the
// file system's clock resolution.
const OLDER = new Date("2026-01-01T00:00:00Z");
const NEWER = new Date("2026-01-01T00:01:00Z");

interface ClientFixture {
	readonly base: string;
	readonly bundle: string;
	readonly sourceDir: string;
	readonly nested: string;
}

async function clientFixture(): Promise<ClientFixture> {
	const base = await tempDir("mc-asset-studio-client-");
	const sourceDir = join(base, "client");
	await mkdir(join(sourceDir, "views"), { recursive: true });
	await writeFile(join(sourceDir, "main.ts"), "// main\n");
	const nested = join(sourceDir, "views", "editor.ts");
	await writeFile(nested, "// editor\n");
	await utimes(join(sourceDir, "main.ts"), OLDER, OLDER);
	await utimes(nested, OLDER, OLDER);
	return {
		base,
		bundle: join(base, "dist", "studio-client.js"),
		sourceDir,
		nested,
	};
}

async function writeBundle(
	fx: ClientFixture,
	text: string,
	time: Date,
): Promise<void> {
	await mkdir(join(fx.base, "dist"), { recursive: true });
	await writeFile(fx.bundle, text);
	await utimes(fx.bundle, time, time);
}

async function withClient(
	prepare: (fx: ClientFixture) => Promise<void>,
	run: (
		source: StudioClientSource,
		warnings: readonly string[],
		fx: ClientFixture,
	) => Promise<void>,
): Promise<void> {
	const fx = await clientFixture();
	try {
		await prepare(fx);
		const warnings: string[] = [];
		const source = await openSourceClient({
			bundlePaths: [fx.bundle],
			sourceDir: fx.sourceDir,
			warn: (line) => warnings.push(line),
		});
		await run(source, warnings, fx);
	} finally {
		await rm(fx.base, { recursive: true, force: true });
	}
}

export const CLIENT_BUNDLE_CASES: StudioCase[] = [
	{
		name: "source mode warns once when a client source is newer than the bundle",
		run: async (check) => {
			await withClient(
				async (fx) => {
					await writeBundle(fx, "/* old */", OLDER);
					await utimes(fx.nested, NEWER, NEWER);
				},
				async (source, warnings) => {
					check.equal(warnings.length, 1, "one stale-bundle warning");
					const line = warnings[0] ?? "";
					check.ok(!line.includes("\n"), "warning is a single line");
					check.ok(line.includes("bun run build"), "warning names the fix");
					check.ok(line.includes("out of date"), "warning says it is stale");
					check.ok(
						line.includes(join("views", "editor.ts")),
						"warning names the newer source",
					);
					check.equal(await source.read(), "/* old */", "stale bundle served");
				},
			);
		},
	},
	{
		name: "source mode stays quiet when the bundle is newer than every client source",
		run: async (check) => {
			await withClient(
				async (fx) => {
					await writeBundle(fx, "/* fresh */", NEWER);
				},
				async (source, warnings) => {
					check.deepEqual([...warnings], [], "no warning");
					check.equal(await source.read(), "/* fresh */");
				},
			);
		},
	},
	{
		name: "source mode warns when the bundle is missing",
		run: async (check) => {
			await withClient(
				async () => {},
				async (source, warnings) => {
					check.equal(warnings.length, 1, "one missing-bundle warning");
					const line = warnings[0] ?? "";
					check.ok(!line.includes("\n"), "warning is a single line");
					check.ok(line.includes("bun run build"), "warning names the fix");
					check.ok(line.includes("missing"), "warning says it is missing");
					check.equal(await source.read(), undefined, "nothing to serve");
				},
			);
		},
	},
	{
		name: "source mode re-reads the bundle so a rebuild needs only a page reload",
		run: async (check) => {
			await withClient(
				async () => {},
				async (source, _warnings, fx) => {
					const server = await startStudioServer({
						root: fx.base,
						port: 0,
						watch: false,
						clientSource: source,
					});
					try {
						const before = await http(server.port, "/client.js");
						check.equal(before.status, 503, "no bundle yet");
						const missingPage = await http(server.port, "/");
						check.ok(
							missingPage.text.includes("bun run build"),
							"page explains the missing bundle",
						);
						await writeBundle(fx, "/* build 1 */", NEWER);
						const first = await http(server.port, "/client.js");
						check.equal(first.status, 200);
						check.equal(first.text, "/* build 1 */", "first build served");
						const page = await http(server.port, "/");
						check.ok(
							page.text.includes('src="/client.js"'),
							"page loads the client after the build",
						);
						await writeBundle(fx, "/* build 2 */", NEWER);
						const second = await http(server.port, "/client.js");
						check.equal(second.text, "/* build 2 */", "rebuild served");
					} finally {
						await server.close();
					}
				},
			);
		},
	},
];
