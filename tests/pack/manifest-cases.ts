import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rm,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { parseZipArchive } from "../../src/io/zip-read.ts";
import {
	buildPackManifest,
	computeSha1Hex,
	PACK_MANIFEST_FILE_NAME,
	type PackManifest,
	type PackManifestFile,
	serializePackManifest,
	validatePackManifest,
} from "../../src/pack/manifest.ts";
import { packageResourcePack } from "../../src/pack/package.ts";

/**
 * The standardized pack manifest: the schema it declares, the SHA-1 it
 * records of the zip that was actually written, the pack format it reads out
 * of `pack.mcmeta`, and the determinism of packaging the same pack twice.
 */

interface ManifestCase {
	name: string;
	run(): void | Promise<void>;
}

const TEXT_ENCODER = new TextEncoder();

function bytes(text: string): Uint8Array {
	return TEXT_ENCODER.encode(text);
}

function sha1Hex(data: Uint8Array): string {
	return createHash("sha1").update(data).digest("hex");
}

/** The asset documents one small pack holds, in pack-root relative paths. */
const PACK_FILES: Readonly<Record<string, string>> = {
	"pack.mcmeta": JSON.stringify({
		pack: { description: "manifest case pack", pack_format: 34 },
	}),
	"assets/aurelia/models/item/relic.json": JSON.stringify({
		parent: "minecraft:item/generated",
		textures: { layer0: "aurelia:item/relic" },
		overrides: [
			{
				predicate: { custom_model_data: 7 },
				model: "aurelia:item/relic_7",
			},
		],
	}),
	"assets/aurelia/items/relic.json": JSON.stringify({
		model: { type: "minecraft:model", model: "aurelia:item/relic" },
	}),
	"assets/aurelia/font/icons.json": JSON.stringify({
		providers: [
			{
				type: "bitmap",
				file: "aurelia:font/icons.png",
				ascent: 7,
				height: 8,
				chars: ["\u0000A"],
			},
		],
	}),
	"assets/aurelia/sounds.json": JSON.stringify({
		relic_cast: {
			sounds: [{ name: "aurelia:item/relic_cast", type: "file" }],
		},
	}),
	"assets/aurelia/textures/item/relic.png": "not-a-png",
};

/** Stage the pack directory plus a project document that names it. */
async function stagePack(dir: string): Promise<string> {
	await mkdir(join(dir, "pack"), { recursive: true });
	for (const [path, text] of Object.entries(PACK_FILES)) {
		const target = join(dir, "pack", ...path.split("/"));
		await mkdir(join(target, ".."), { recursive: true });
		await writeFile(target, text, "utf8");
	}
	const projectPath = join(dir, "mc-asset.pack.json");
	await writeFile(
		projectPath,
		JSON.stringify({ formatVersion: 1, outputDir: "pack" }),
		"utf8",
	);
	return projectPath;
}

/** Synthetic pack entries for the pure manifest builder. */
function manifestFiles(entries: Readonly<Record<string, string>>) {
	return Object.entries(entries).map(
		([path, text]): PackManifestFile => ({ path, data: bytes(text) }),
	);
}

/** A valid manifest document, parsed back from the serialized text. */
function sampleManifestText(): string {
	const manifest = buildPackManifest({
		zipBytes: bytes("PK-fake-zip"),
		zipPath: "/delivery/pack.zip",
		manifestPath: `/delivery/${PACK_MANIFEST_FILE_NAME}`,
		files: manifestFiles(PACK_FILES),
	});
	return serializePackManifest(manifest);
}

function parsedSample(): Record<string, unknown> {
	return JSON.parse(sampleManifestText()) as Record<string, unknown>;
}

/** Rejected field paths of one mutated manifest document. */
function rejectedPaths(mutate: (document: Record<string, unknown>) => void) {
	const document = parsedSample();
	mutate(document);
	return validatePackManifest(document);
}

export const MANIFEST_CASES: readonly ManifestCase[] = [
	{
		name: "a packaged pack writes a manifest that matches the zip bytes",
		async run() {
			const dir = await mkdtemp(join(tmpdir(), "mc-asset-manifest-"));
			try {
				const projectPath = await stagePack(dir);
				const zipPath = join(dir, "dist", "pack.zip");
				const report = await packageResourcePack({
					projectPath,
					outputPath: zipPath,
					mkdir: true,
				});
				const manifestPath = join(dir, "dist", PACK_MANIFEST_FILE_NAME);
				assert.equal(report.manifestPath, manifestPath);

				const zipBytes = new Uint8Array(await readFile(zipPath));
				const manifestText = await readFile(manifestPath, "utf8");
				const manifest = JSON.parse(manifestText) as PackManifest;

				const verdict = validatePackManifest(manifest);
				assert.deepEqual(verdict.problems, [], "the written manifest passes");
				assert.equal(verdict.ok, true);

				assert.equal(manifest.schemaVersion, 1);
				assert.equal(manifest.zipPath, "pack.zip", "relative to the manifest");
				assert.equal(manifest.zipAbsolutePath, resolve(zipPath));
				assert.ok(isAbsolute(manifest.zipAbsolutePath));
				assert.equal(manifest.sha1, sha1Hex(zipBytes), "SHA-1 of the zip");
				assert.equal(report.sha1, manifest.sha1, "the report agrees");
				assert.match(manifest.sha1, /^[0-9a-f]{40}$/);
				assert.equal(manifest.sizeBytes, zipBytes.length);
				assert.equal(manifest.fileCount, report.fileCount);
				assert.equal(manifest.fileCount, 6);
				assert.equal(manifest.packFormat, 34, "integer pack_format");
				assert.deepEqual(manifest.namespaces, ["aurelia"]);
				assert.deepEqual(manifest.assets, {
					totalFiles: 4,
					customModelData: 1,
					itemModels: 1,
					bitmapFonts: 1,
					soundEvents: 1,
				});

				assert.ok(manifestText.endsWith("\n"), "trailing newline");
				assert.ok(!manifestText.endsWith("\n\n"));
				assert.ok(
					manifestText.includes('\n  "schemaVersion": 1,'),
					"two-space indent",
				);
				const archive = parseZipArchive(zipBytes);
				assert.ok(
					!archive.entries.some(
						(entry) => entry.name === PACK_MANIFEST_FILE_NAME,
					),
					"the manifest never ships inside the zip",
				);
			} finally {
				await rm(dir, { recursive: true, force: true });
			}
		},
	},
	{
		name: "packaging one pack twice yields the same zip and manifest",
		async run() {
			const dir = await mkdtemp(join(tmpdir(), "mc-asset-manifest-twice-"));
			try {
				const projectPath = await stagePack(dir);
				const zipPath = join(dir, "dist", "pack.zip");
				const manifestPath = join(dir, "dist", PACK_MANIFEST_FILE_NAME);

				const first = await packageResourcePack({
					projectPath,
					outputPath: zipPath,
					mkdir: true,
				});
				const firstZip = new Uint8Array(await readFile(zipPath));
				const firstManifest = await readFile(manifestPath, "utf8");

				const second = await packageResourcePack({
					projectPath,
					outputPath: zipPath,
					mkdir: true,
					force: true,
				});
				const secondZip = new Uint8Array(await readFile(zipPath));
				const secondManifest = await readFile(manifestPath, "utf8");

				assert.deepEqual(
					Array.from(secondZip),
					Array.from(firstZip),
					"the zips match",
				);
				assert.equal(secondManifest, firstManifest, "the manifests match");
				assert.equal(second.sha1, first.sha1);
				assert.equal(second.totalBytes, first.totalBytes);
				assert.equal(first.sha1, sha1Hex(firstZip));
				assert.equal(computeSha1Hex(firstZip), first.sha1);
			} finally {
				await rm(dir, { recursive: true, force: true });
			}
		},
	},
	{
		name: "manifestPath false skips the manifest and a path moves it",
		async run() {
			const dir = await mkdtemp(join(tmpdir(), "mc-asset-manifest-path-"));
			try {
				const projectPath = await stagePack(dir);
				const bare = await packageResourcePack({
					projectPath,
					outputPath: join(dir, "bare", "pack.zip"),
					mkdir: true,
					manifestPath: false,
				});
				assert.equal(bare.manifestPath, undefined);
				await assert.rejects(
					readFile(join(dir, "bare", PACK_MANIFEST_FILE_NAME), "utf8"),
					"no manifest is written when it is switched off",
				);
				assert.match(bare.sha1, /^[0-9a-f]{40}$/);

				const customPath = join(dir, "pack-manifest.json");
				const custom = await packageResourcePack({
					projectPath,
					outputPath: join(dir, "bare", "pack.zip"),
					manifestPath: customPath,
					force: true,
				});
				assert.equal(custom.manifestPath, customPath);
				const manifest = JSON.parse(
					await readFile(customPath, "utf8"),
				) as PackManifest;
				assert.equal(
					manifest.zipPath,
					"bare/pack.zip",
					"relative to the manifest directory",
				);
				assert.equal(manifest.sha1, custom.sha1);
			} finally {
				await rm(dir, { recursive: true, force: true });
			}
		},
	},
	{
		name: "a manifest already in the pack directory never ships",
		async run() {
			const dir = await mkdtemp(join(tmpdir(), "mc-asset-manifest-pack-"));
			try {
				const projectPath = await stagePack(dir);
				await writeFile(
					join(dir, "pack", PACK_MANIFEST_FILE_NAME),
					'{"stale":true}',
					"utf8",
				);
				const zipPath = join(dir, "dist", "pack.zip");
				const report = await packageResourcePack({
					projectPath,
					outputPath: zipPath,
					mkdir: true,
				});
				assert.equal(report.fileCount, 6, "the stale manifest is excluded");
				const archive = parseZipArchive(
					new Uint8Array(await readFile(zipPath)),
				);
				assert.ok(
					!archive.entries.some(
						(entry) => entry.name === PACK_MANIFEST_FILE_NAME,
					),
				);
			} finally {
				await rm(dir, { recursive: true, force: true });
			}
		},
	},
	{
		name: "the manifest reads the pack format pack.mcmeta declares",
		async run() {
			const build = (mcmeta: string | undefined): PackManifest => {
				const files: Record<string, string> = { ...PACK_FILES };
				if (mcmeta === undefined) {
					delete files["pack.mcmeta"];
				} else {
					files["pack.mcmeta"] = mcmeta;
				}
				return buildPackManifest({
					zipBytes: bytes("PK-fake-zip"),
					zipPath: "/delivery/pack.zip",
					manifestPath: "/delivery/manifest.json",
					files: manifestFiles(files),
				});
			};

			assert.equal(build(undefined).packFormat, null, "no pack.mcmeta");
			assert.equal(
				build('{"pack":{"description":"x"}}').packFormat,
				null,
				"no declared format",
			);
			assert.equal(
				build("not json").packFormat,
				null,
				"unreadable pack.mcmeta",
			);
			assert.equal(
				build('{"pack":{"pack_format":46}}').packFormat,
				46,
				"integer pack_format",
			);
			assert.deepEqual(
				build('{"pack":{"min_format":[69,0],"max_format":[69,0]}}').packFormat,
				{ min: 69, max: 69 },
				"a declared range",
			);
			assert.deepEqual(
				build('{"pack":{"min_format":46,"max_format":69}}').packFormat,
				{ min: 46, max: 69 },
				"integer bounds",
			);
			assert.deepEqual(
				build(
					'{"pack":{"pack_format":34,"supported_formats":{"min_inclusive":22,"max_inclusive":34}}}',
				).packFormat,
				34,
				"the legacy integer wins over supported_formats",
			);
			assert.deepEqual(
				build(
					'{"pack":{"supported_formats":{"min_inclusive":22,"max_inclusive":34}}}',
				).packFormat,
				{ min: 22, max: 34 },
				"supported_formats alone",
			);
			assert.equal(
				build('{"pack":{"pack_format":0}}').packFormat,
				null,
				"a non-positive format is not a format",
			);
			assert.deepEqual(
				build('\uFEFF{"pack":{"pack_format":"46"}}').packFormat,
				46,
				"a byte order mark and a dotted string",
			);
		},
	},
	{
		name: "a rejected manifestPath leaves no zip behind",
		async run() {
			const dir = await mkdtemp(join(tmpdir(), "mc-asset-manifest-orphan-"));
			try {
				const projectPath = await stagePack(dir);
				const zipPath = join(dir, "dist", "pack.zip");
				const manifestPath = join(
					dir,
					"dist",
					"reports",
					PACK_MANIFEST_FILE_NAME,
				);
				// The manifest would sit below the zip, so it cannot express the
				// zip's path. The refusal comes before the zip is written: no
				// orphan archive and no created directory are left behind.
				await assert.rejects(
					() =>
						packageResourcePack({
							projectPath,
							outputPath: zipPath,
							manifestPath,
							mkdir: true,
						}),
					(error: unknown) =>
						(error as { code?: string }).code === "INVALID_ARGUMENT",
				);
				await assert.rejects(() => readFile(zipPath), "no orphan zip");
				await assert.rejects(() => readFile(manifestPath), "no manifest");
				await assert.rejects(
					() => readdir(join(dir, "dist")),
					"the output directory was never created",
				);
			} finally {
				await rm(dir, { recursive: true, force: true });
			}
		},
	},
	{
		name: "namespaces include one that holds only textures",
		run() {
			const manifest = buildPackManifest({
				zipBytes: bytes("PK-fake-zip"),
				zipPath: "/delivery/pack.zip",
				manifestPath: `/delivery/${PACK_MANIFEST_FILE_NAME}`,
				files: manifestFiles({
					"pack.mcmeta": JSON.stringify({ pack: { pack_format: 34 } }),
					"assets/borealis/textures/block/stone.png": "not-a-png",
					"assets/aurelia/textures/item/twig.png": "not-a-png",
				}),
			});
			assert.deepEqual(manifest.namespaces, ["aurelia", "borealis"]);
			assert.equal(
				manifest.assets.totalFiles,
				0,
				"no asset type the extractor reads",
			);
			assert.equal(validatePackManifest(manifest).ok, true);
		},
	},
	{
		name: "a manifest cannot describe a zip above its own directory",
		async run() {
			assert.throws(
				() =>
					buildPackManifest({
						zipBytes: bytes("PK-fake-zip"),
						zipPath: "/delivery/pack.zip",
						manifestPath: "/delivery/reports/manifest.json",
						files: manifestFiles(PACK_FILES),
					}),
				(error: unknown) =>
					(error as { code?: string }).code === "INVALID_ARGUMENT",
			);
		},
	},
	{
		name: "validatePackManifest accepts a good manifest and rejects broken ones",
		async run() {
			assert.deepEqual(validatePackManifest(parsedSample()), {
				ok: true,
				problems: [],
			});

			const cases: ReadonlyArray<{
				name: string;
				mutate: (document: Record<string, unknown>) => void;
				path: string;
			}> = [
				{
					name: "a newer schema version",
					mutate: (document) => {
						document.schemaVersion = 2;
					},
					path: "schemaVersion",
				},
				{
					name: "an absolute zip path",
					mutate: (document) => {
						document.zipPath = "/delivery/pack.zip";
					},
					path: "zipPath",
				},
				{
					name: "a climbing zip path",
					mutate: (document) => {
						document.zipPath = "../pack.zip";
					},
					path: "zipPath",
				},
				{
					name: "a Windows drive zip path",
					mutate: (document) => {
						document.zipPath = "C:/delivery/pack.zip";
					},
					path: "zipPath",
				},
				{
					name: "a relative absolute path",
					mutate: (document) => {
						document.zipAbsolutePath = "delivery/pack.zip";
					},
					path: "zipAbsolutePath",
				},
				{
					name: "an upper case SHA-1",
					mutate: (document) => {
						document.sha1 = (document.sha1 as string).toUpperCase();
					},
					path: "sha1",
				},
				{
					name: "a short SHA-1",
					mutate: (document) => {
						document.sha1 = "abc123";
					},
					path: "sha1",
				},
				{
					name: "a negative size",
					mutate: (document) => {
						document.sizeBytes = -1;
					},
					path: "sizeBytes",
				},
				{
					name: "a fractional file count",
					mutate: (document) => {
						document.fileCount = 1.5;
					},
					path: "fileCount",
				},
				{
					name: "a string pack format",
					mutate: (document) => {
						document.packFormat = "46";
					},
					path: "packFormat",
				},
				{
					name: "an inverted pack format range",
					mutate: (document) => {
						document.packFormat = { min: 69, max: 46 };
					},
					path: "packFormat",
				},
				{
					name: "a pack format range with an extra key",
					mutate: (document) => {
						document.packFormat = { min: 46, max: 69, extra: 1 };
					},
					path: "packFormat.extra",
				},
				{
					name: "unsorted namespaces",
					mutate: (document) => {
						document.namespaces = ["zulu", "aurelia"];
					},
					path: "namespaces[1]",
				},
				{
					name: "a duplicated namespace",
					mutate: (document) => {
						document.namespaces = ["aurelia", "aurelia"];
					},
					path: "namespaces[1]",
				},
				{
					name: "an empty namespace",
					mutate: (document) => {
						document.namespaces = [""];
					},
					path: "namespaces[0]",
				},
				{
					name: "a namespace outside the resource location pattern",
					mutate: (document) => {
						document.namespaces = ["Aurelia", "aurelia"];
					},
					path: "namespaces[0]",
				},
				{
					name: "an asset count of the wrong type",
					mutate: (document) => {
						(document.assets as Record<string, unknown>).soundEvents = "1";
					},
					path: "assets.soundEvents",
				},
				{
					name: "a missing asset count",
					mutate: (document) => {
						delete (document.assets as Record<string, unknown>).bitmapFonts;
					},
					path: "assets.bitmapFonts",
				},
				{
					name: "an unknown asset field",
					mutate: (document) => {
						(document.assets as Record<string, unknown>).extra = 0;
					},
					path: "assets.extra",
				},
				{
					name: "an unknown root field",
					mutate: (document) => {
						document.tool = "mc-asset";
					},
					path: "tool",
				},
			];

			for (const entry of cases) {
				const verdict = rejectedPaths(entry.mutate);
				assert.equal(verdict.ok, false, `${entry.name} is refused`);
				assert.ok(
					verdict.problems.some((problem) => problem.path === entry.path),
					`${entry.name} names ${entry.path}: ${JSON.stringify(verdict.problems)}`,
				);
			}

			assert.equal(
				validatePackManifest(null).ok,
				false,
				"a non-object document is refused",
			);
			assert.equal(
				validatePackManifest([]).ok,
				false,
				"an array is not a manifest",
			);
			assert.deepEqual(
				validatePackManifest(parsedSample()).problems,
				[],
				"a valid document reports no problem",
			);
		},
	},
];
