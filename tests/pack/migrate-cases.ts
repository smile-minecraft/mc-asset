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

interface RangeDispatchNode {
	readonly type: string;
	readonly property: string;
	readonly entries: ReadonlyArray<{
		readonly threshold: number;
		readonly model: { readonly type: string; readonly model: string };
	}>;
	readonly fallback: { readonly type: string; readonly model: string };
}

async function readDefinition(
	root: string,
	relative: string,
): Promise<{ readonly model: RangeDispatchNode }> {
	const text = await readFile(join(root, ...relative.split("/")), "utf8");
	return JSON.parse(text) as { model: RangeDispatchNode };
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
				const parsed = await readDefinition(
					root,
					"assets/demo/items/ruby.json",
				);
				assert.equal(parsed.model.type, "minecraft:range_dispatch");
				assert.equal(parsed.model.property, "minecraft:custom_model_data");
				assert.deepEqual(
					parsed.model.entries.map((entry) => entry.threshold),
					[1, 2],
				);
				assert.deepEqual(
					parsed.model.entries.map((entry) => entry.model),
					[
						{ type: "minecraft:model", model: "demo:item/ruby_var1" },
						{ type: "minecraft:model", model: "demo:item/ruby_var2" },
					],
				);
				assert.deepEqual(parsed.model.fallback, {
					type: "minecraft:model",
					model: "demo:item/ruby",
				});
				assert.equal(definition.includes("minecraft:select"), false);
				assert.equal(definition.includes('"when"'), false);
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
	{
		name: "migrate sorts range_dispatch entries and the last duplicate wins",
		run: async () => {
			await withPack(async (root) => {
				await put(root, "pack.mcmeta", LEGACY_MCMETA);
				await put(
					root,
					"assets/demo/models/item/dup.json",
					`{
  "parent": "minecraft:item/generated",
  "overrides": [
    { "predicate": { "custom_model_data": 9 }, "model": "demo:item/nine_old" },
    { "predicate": { "custom_model_data": 2 }, "model": "demo:item/two" },
    { "predicate": { "custom_model_data": 9 }, "model": "demo:item/nine_new" },
    { "predicate": { "custom_model_data": 5 }, "model": "demo:item/five" }
  ]
}
`,
				);
				const plan = await planPackMigration({
					packRoot: root,
					fromVersion: "1.21.3",
					toVersion: "1.21.4",
				});
				await executePackMigration(plan);
				const text = await readFile(
					join(root, "assets/demo/items/dup.json"),
					"utf8",
				);
				const parsed = await readDefinition(root, "assets/demo/items/dup.json");
				assert.deepEqual(
					parsed.model.entries.map((entry) => entry.threshold),
					[2, 5, 9],
				);
				assert.deepEqual(
					parsed.model.entries.map((entry) => entry.model.model),
					["demo:item/two", "demo:item/five", "demo:item/nine_new"],
				);
				assert.equal(text.match(/"threshold": 9/g)?.length, 1);
				assert.equal(text.includes("demo:item/nine_old"), false);
			});
		},
	},
	{
		name: "migrate reports overrides on non-item models as manual work",
		run: async () => {
			await withPack(async (root) => {
				await put(root, "pack.mcmeta", LEGACY_MCMETA);
				const relative = "assets/demo/models/block/special.json";
				const before = `{
  "parent": "minecraft:block/cube_all",
  "overrides": [
    { "predicate": { "custom_model_data": 1 }, "model": "demo:block/special_var" }
  ]
}
`;
				await put(root, relative, before);
				const plan = await planPackMigration({
					packRoot: root,
					fromVersion: "1.21.3",
					toVersion: "1.21.4",
				});
				assert.ok(
					plan.manualActions.some(
						(action) =>
							action.path === relative &&
							action.reason === "overrides-outside-item-model",
					),
				);
				assert.equal(
					plan.changes.some(
						(change) => change.path === "assets/demo/items/special.json",
					),
					false,
				);
				await executePackMigration(plan);
				assert.equal(
					await readFile(join(root, ...relative.split("/")), "utf8"),
					before,
				);
			});
		},
	},
	{
		name: "migrate flags trim overrides without an item or equipment crossing",
		run: async () => {
			await withPack(async (root) => {
				await put(
					root,
					"pack.mcmeta",
					'{ "pack": { "description": "Modern", "pack_format": 64 } }\n',
				);
				await put(
					root,
					"assets/demo/equipment/armor.json",
					'{ "layers": {}, "trim_overrides": {} }\n',
				);
				const plan = await planPackMigration({
					packRoot: root,
					fromVersion: "1.21.8",
					toVersion: "26.3",
				});
				assert.ok(
					plan.manualActions.some(
						(action) =>
							action.path === "assets/demo/equipment/armor.json" &&
							action.reason === "trim-overrides",
					),
				);
			});
		},
	},
	{
		name: "migrate skips an unreadable JSON file and migrates the rest",
		run: async () => {
			await withPack(async (root) => {
				await legacyPack(root);
				const broken = "assets/demo/models/item/broken.json";
				const before = "{ not json\n";
				await put(root, broken, before);
				const plan = await planPackMigration({
					packRoot: root,
					fromVersion: "1.21.3",
					toVersion: "1.21.4",
				});
				assert.ok(
					plan.manualActions.some(
						(action) =>
							action.path === broken && action.reason === "unreadable-json",
					),
				);
				assert.ok(
					plan.changes.some(
						(change) => change.path === "assets/demo/items/ruby.json",
					),
				);
				await executePackMigration(plan);
				assert.equal(
					await readFile(join(root, ...broken.split("/")), "utf8"),
					before,
				);
			});
		},
	},
	{
		name: "migrate preserves pack.mcmeta field order at top level and inside pack",
		run: async () => {
			await withPack(async (root) => {
				await legacyPack(root);
				const planLegacy = await planPackMigration({
					packRoot: root,
					fromVersion: "1.21.3",
					toVersion: "1.21.4",
				});
				await executePackMigration(planLegacy);
				const mcmeta46 = await readFile(join(root, "pack.mcmeta"), "utf8");
				const topPack = mcmeta46.indexOf('"pack"');
				const topCustom = mcmeta46.indexOf('"customTop"');
				assert.ok(
					topPack >= 0 && topCustom > topPack,
					"pack stays before customTop",
				);
				const descPos = mcmeta46.indexOf('"description"');
				const fmtPos = mcmeta46.indexOf('"pack_format"');
				const legacyFieldPos = mcmeta46.indexOf('"customLegacyField"');
				assert.ok(
					descPos >= 0 && fmtPos > descPos && legacyFieldPos > fmtPos,
					"pack_format stays in place between description and customLegacyField",
				);

				await put(
					root,
					"pack.mcmeta",
					LEGACY_MCMETA.replace('"pack_format": 42', '"pack_format": 64'),
				);
				const planModern = await planPackMigration({
					packRoot: root,
					fromVersion: "1.21.8",
					toVersion: "1.21.11",
				});
				await executePackMigration(planModern);
				const mcmeta75 = await readFile(join(root, "pack.mcmeta"), "utf8");
				assert.ok(
					mcmeta75.indexOf('"pack"') < mcmeta75.indexOf('"customTop"'),
					"pack stays before customTop when migrating to min_format/max_format",
				);
				const minPos = mcmeta75.indexOf('"min_format"');
				const maxPos = mcmeta75.indexOf('"max_format"');
				assert.ok(
					mcmeta75.indexOf('"description"') < minPos &&
						minPos < maxPos &&
						maxPos < mcmeta75.indexOf('"customLegacyField"'),
					"min_format/max_format replace pack_format in place before customLegacyField",
				);
			});
		},
	},
];
