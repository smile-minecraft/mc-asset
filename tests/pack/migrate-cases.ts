import assert from "node:assert/strict";
import {
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rm,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	addLayer,
	createCanvas,
	replaceLayerPixels,
} from "../../src/core/canvas.ts";
import { encodePng } from "../../src/io/png.ts";
import {
	executePackMigration,
	planPackMigration,
} from "../../src/pack/migrate.ts";
import { scanPack } from "../../src/validate/pack.ts";

/**
 * Shared migration cases. The Bun and Node entries both run this module, so
 * every claim about the writer is checked under both runtimes.
 */

interface Case {
	readonly name: string;
	run(): void | Promise<void>;
}

async function withPack(body: (root: string) => Promise<void>): Promise<void> {
	const root = await mkdtemp(join(tmpdir(), "mc-asset-migrate-"));
	try {
		await body(root);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}

async function put(
	root: string,
	relative: string,
	text: string,
): Promise<void> {
	const path = join(root, ...relative.split("/"));
	await mkdir(join(path, ".."), { recursive: true });
	await writeFile(path, text, "utf8");
}

async function putPng(root: string, relative: string): Promise<void> {
	const width = 16;
	const height = 16;
	const canvas = createCanvas(width, height);
	const layer = addLayer(canvas, { id: "base" });
	const pixels = new Uint8Array(width * height * 4);
	for (let index = 0; index < width * height; index += 1) {
		pixels.set([200, 30, 30, 255], index * 4);
	}
	replaceLayerPixels(canvas, layer.id, pixels);
	const path = join(root, ...relative.split("/"));
	await mkdir(join(path, ".."), { recursive: true });
	await writeFile(path, encodePng(canvas));
}

async function exists(root: string, relative: string): Promise<boolean> {
	try {
		await readFile(join(root, ...relative.split("/")));
		return true;
	} catch {
		return false;
	}
}

const LEGACY_MCMETA = `{
  "pack": {
    "description": "Legacy Pack",
    "pack_format": 42,
    "customLegacyField": "keep me",
    "ratio": 1e2
  },
  "customTop": { "n": 2.50 }
}
`;

const LEGACY_MODEL = `{
  "parent": "minecraft:item/generated",
  "textures": { "layer0": "demo:item/ruby" },
  "unknownModelField": "keep",
  "scale": 1.50,
  "overrides": [
    { "predicate": { "custom_model_data": 1 }, "model": "demo:item/ruby_var1" },
    { "predicate": { "custom_model_data": 2 }, "model": "demo:item/ruby_var2" }
  ]
}
`;

const VARIANT_MODEL = `{
  "parent": "minecraft:item/generated",
  "textures": { "layer0": "demo:item/ruby" }
}
`;

async function legacyPack(root: string): Promise<void> {
	await put(root, "pack.mcmeta", LEGACY_MCMETA);
	await put(root, "assets/demo/models/item/ruby.json", LEGACY_MODEL);
	await put(root, "assets/demo/models/item/ruby_var1.json", VARIANT_MODEL);
	await put(root, "assets/demo/models/item/ruby_var2.json", VARIANT_MODEL);
	await putPng(root, "assets/demo/textures/item/ruby.png");
}

export const MIGRATE_CASES: readonly Case[] = [
	{
		name: "migrate plans overrides, metadata and a dry run writes nothing",
		run: async () => {
			await withPack(async (root) => {
				await legacyPack(root);
				const before = await readFile(join(root, "pack.mcmeta"), "utf8");
				const plan = await planPackMigration({
					packRoot: root,
					fromVersion: "1.21.3",
					toVersion: "1.21.4",
					dryRun: true,
				});
				const paths = plan.changes.map((change) => change.path).sort();
				assert.deepEqual(paths, [
					"assets/demo/items/ruby.json",
					"assets/demo/models/item/ruby.json",
					"pack.mcmeta",
				]);
				assert.equal(plan.fromPackFormat, "42.0");
				assert.equal(plan.toPackFormat, "46.0");
				const report = await executePackMigration(plan);
				assert.deepEqual(report.written, []);
				assert.equal(report.dryRun, true);
				assert.equal(await readFile(join(root, "pack.mcmeta"), "utf8"), before);
				assert.equal(await exists(root, "assets/demo/items/ruby.json"), false);
			});
		},
	},
	{
		name: "migrate converts custom_model_data overrides to an items definition",
		run: async () => {
			await withPack(async (root) => {
				await legacyPack(root);
				const plan = await planPackMigration({
					packRoot: root,
					fromVersion: "1.21.3",
					toVersion: "1.21.4",
				});
				const report = await executePackMigration(plan);
				assert.deepEqual([...report.written].sort(), [
					"assets/demo/items/ruby.json",
					"assets/demo/models/item/ruby.json",
					"pack.mcmeta",
				]);
				const definition = await readFile(
					join(root, "assets/demo/items/ruby.json"),
					"utf8",
				);
				assert.match(definition, /"type": "minecraft:select"/);
				assert.match(definition, /"property": "minecraft:custom_model_data"/);
				assert.match(definition, /"when": 1/);
				assert.match(definition, /"when": 2/);
				assert.match(definition, /"model": "demo:item\/ruby_var1"/);
				assert.match(definition, /"fallback": "demo:item\/ruby"/);
				const model = await readFile(
					join(root, "assets/demo/models/item/ruby.json"),
					"utf8",
				);
				assert.equal(model.includes("overrides"), false);
				assert.match(model, /"unknownModelField": "keep"/);
				assert.match(model, /"scale": 1\.50/);
				const mcmeta = await readFile(join(root, "pack.mcmeta"), "utf8");
				assert.match(mcmeta, /"pack_format": 46/);
				assert.equal(mcmeta.includes("min_format"), false);
				assert.match(mcmeta, /"customLegacyField": "keep me"/);
				assert.match(mcmeta, /"ratio": 1e2/);
				assert.match(mcmeta, /"n": 2\.50/);
				const verdict = await scanPack(root, { packFormat: "46.0" });
				assert.notEqual(verdict.verdict, "fail");
				assert.equal(
					verdict.findings.filter(
						(finding) =>
							finding.level === "error" &&
							(finding.code === "PACK_BROKEN_REFERENCE" ||
								finding.code === "PACK_MCMETA_INVALID"),
					).length,
					0,
				);
			});
		},
	},
	{
		name: "migrate pins a modern pack.mcmeta range and preserves unknown fields",
		run: async () => {
			await withPack(async (root) => {
				await legacyPack(root);
				await put(
					root,
					"pack.mcmeta",
					LEGACY_MCMETA.replace('"pack_format": 42', '"pack_format": 64'),
				);
				const plan = await planPackMigration({
					packRoot: root,
					fromVersion: "1.21.8",
					toVersion: "1.21.11",
				});
				await executePackMigration(plan);
				const mcmeta = await readFile(join(root, "pack.mcmeta"), "utf8");
				assert.match(mcmeta, /"min_format"/);
				assert.match(mcmeta, /"max_format"/);
				assert.match(mcmeta, /75,\n\s+0/);
				assert.equal(mcmeta.includes("pack_format"), false);
				assert.match(mcmeta, /"customLegacyField": "keep me"/);
				assert.match(mcmeta, /"ratio": 1e2/);
				assert.match(mcmeta, /"n": 2\.50/);
				const verdict = await scanPack(root, { packFormat: "75.0" });
				assert.notEqual(verdict.verdict, "fail");
			});
		},
	},
	{
		name: "migrate leaves unconvertible predicates alone and reports manual work",
		run: async () => {
			await withPack(async (root) => {
				await legacyPack(root);
				await put(
					root,
					"assets/demo/models/item/gem.json",
					`{
  "parent": "minecraft:item/generated",
  "overrides": [
    { "predicate": { "damaged": true }, "model": "demo:item/gem_broken" }
  ]
}
`,
				);
				const plan = await planPackMigration({
					packRoot: root,
					fromVersion: "1.21.3",
					toVersion: "1.21.4",
				});
				const manual = plan.manualActions.find(
					(action) =>
						action.path === "assets/demo/models/item/gem.json" &&
						action.reason === "unconvertible-overrides",
				);
				assert.ok(manual !== undefined);
				assert.equal(
					plan.changes.some(
						(change) => change.path === "assets/demo/items/gem.json",
					),
					false,
				);
				const before = await readFile(
					join(root, "assets/demo/models/item/gem.json"),
					"utf8",
				);
				await executePackMigration(plan);
				assert.equal(
					await readFile(
						join(root, "assets/demo/models/item/gem.json"),
						"utf8",
					),
					before,
				);
			});
		},
	},
	{
		name: "migrate relocates legacy equipment definitions and flags custom shaders",
		run: async () => {
			await withPack(async (root) => {
				await put(root, "pack.mcmeta", LEGACY_MCMETA);
				await put(
					root,
					"assets/demo/models/equipment/set.json",
					'{ "layers": {} }\n',
				);
				await put(root, "assets/demo/shaders/custom.json", "{}\n");
				const plan = await planPackMigration({
					packRoot: root,
					fromVersion: "1.21.3",
					toVersion: "1.21.4",
				});
				assert.ok(
					plan.changes.some(
						(change) =>
							change.kind === "equipment-move" &&
							change.path === "assets/demo/equipment/set.json" &&
							change.from === "assets/demo/models/equipment/set.json",
					),
				);
				assert.ok(
					plan.manualActions.some(
						(action) => action.reason === "custom-shader",
					),
				);
				await executePackMigration(plan);
				assert.equal(
					await exists(root, "assets/demo/equipment/set.json"),
					true,
				);
				assert.equal(
					await exists(root, "assets/demo/models/equipment/set.json"),
					false,
				);
			});
		},
	},
	{
		name: "migrate refuses a downgrade before staging any change",
		run: async () => {
			await withPack(async (root) => {
				await legacyPack(root);
				const before = await readFile(join(root, "pack.mcmeta"), "utf8");
				await assert.rejects(
					planPackMigration({
						packRoot: root,
						fromVersion: "1.21.11",
						toVersion: "1.21.4",
					}),
					(error: unknown) =>
						(error as { code?: string }).code === "INVALID_ARGUMENT",
				);
				assert.equal(await readFile(join(root, "pack.mcmeta"), "utf8"), before);
				assert.deepEqual(
					(await readdir(join(root, "assets/demo/models/item"))).sort(),
					["ruby.json", "ruby_var1.json", "ruby_var2.json"],
				);
			});
		},
	},
];
