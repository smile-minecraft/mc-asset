import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PNG } from "pngjs";
import { decodePng, flattenCanvas } from "../../src/io/png.ts";
import { executePackFix, planPackFix } from "../../src/pack/fix.ts";

/**
 * Shared safe-fix cases. Each repair is checked against the bytes on disk,
 * including an untouched sibling so an accidental broad rewrite is visible.
 */

interface Case {
	readonly name: string;
	run(): void | Promise<void>;
}

async function withPack(body: (root: string) => Promise<void>): Promise<void> {
	const root = await mkdtemp(join(tmpdir(), "mc-asset-fix-"));
	try {
		await body(root);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}

async function put(
	root: string,
	relative: string,
	data: string | Uint8Array,
): Promise<void> {
	const path = join(root, ...relative.split("/"));
	await mkdir(join(path, ".."), { recursive: true });
	await writeFile(path, data);
}

async function read(root: string, relative: string): Promise<string> {
	return readFile(join(root, ...relative.split("/")), "utf8");
}

const UNRELATED = `{
  "parent": "minecraft:item/generated",
  "marker": "untouched",
  "amount": 3.50
}
`;

export const FIX_CASES: readonly Case[] = [
	{
		name: "fix creates missing pack.mcmeta and pins a version only when asked",
		run: async () => {
			await withPack(async (root) => {
				const plan = await planPackFix({
					packRoot: root,
					categories: ["metadata"],
				});
				assert.equal(plan.writes.length, 1);
				assert.equal(plan.writes[0]?.path, "pack.mcmeta");
				const report = await executePackFix(plan);
				assert.deepEqual(report.written, ["pack.mcmeta"]);
				const text = await read(root, "pack.mcmeta");
				assert.match(text, /"description": "mc-asset-fix-[^"]+"/);
				assert.equal(text.includes("pack_format"), false);
			});
			await withPack(async (root) => {
				const plan = await planPackFix({
					packRoot: root,
					categories: ["metadata"],
					minecraftVersion: "1.21.4",
				});
				await executePackFix(plan);
				const text = await read(root, "pack.mcmeta");
				assert.match(text, /"min_format"/);
				assert.match(text, /"max_format"/);
				assert.match(text, /\[\n\s+46,\n\s+0\n\s+\]/);
			});
		},
	},
	{
		name: "fix lowercases only references that have an existing target",
		run: async () => {
			await withPack(async (root) => {
				await put(
					root,
					"assets/demo/models/item/ruby.json",
					`{
  "parent": "DEMO:ITEM/RUBY_PARENT",
  "textures": { "layer0": "DEMO:item/ruby", "layer1": "#ignore" },
  "unknownModelField": "keep",
  "scale": 2.50
}
`,
				);
				await put(root, "assets/demo/models/item/ruby_parent.json", VARIANT());
				await putPng(root, "assets/demo/textures/item/ruby.png");
				await put(root, "assets/demo/models/item/sibling.json", UNRELATED);
				const before = await read(root, "assets/demo/models/item/sibling.json");
				const plan = await planPackFix({
					packRoot: root,
					categories: ["naming"],
				});
				const paths = plan.writes.map((write) => write.path);
				assert.deepEqual(paths, ["assets/demo/models/item/ruby.json"]);
				const dryPlan = await planPackFix({
					packRoot: root,
					categories: ["naming"],
					dryRun: true,
				});
				const dry = await executePackFix(dryPlan);
				assert.deepEqual(dry.written, []);
				assert.match(
					await read(root, "assets/demo/models/item/ruby.json"),
					/DEMO:ITEM\/RUBY_PARENT/,
				);
				const report = await executePackFix(plan);
				assert.deepEqual(report.written, ["assets/demo/models/item/ruby.json"]);
				const text = await read(root, "assets/demo/models/item/ruby.json");
				assert.match(text, /"parent": "demo:item\/ruby_parent"/);
				assert.match(text, /"layer0": "demo:item\/ruby"/);
				assert.match(text, /"layer1": "#ignore"/);
				assert.match(text, /"unknownModelField": "keep"/);
				assert.match(text, /"scale": 2\.50/);
				assert.equal(
					await read(root, "assets/demo/models/item/sibling.json"),
					before,
				);
			});
		},
	},
	{
		name: "fix reports an uppercase reference with no lowercase target as manual work",
		run: async () => {
			await withPack(async (root) => {
				await put(
					root,
					"assets/demo/models/item/ghost.json",
					'{ "parent": "DEMO:item/missing" }\n',
				);
				const plan = await planPackFix({
					packRoot: root,
					categories: ["naming"],
				});
				assert.equal(plan.writes.length, 0);
				assert.ok(
					plan.manualActions.some(
						(action) =>
							action.reason === "missing-lowercase-target" &&
							action.path === "assets/demo/models/item/ghost.json",
					),
				);
			});
		},
	},
	{
		name: "fix --optimize rewrites a smaller lossless PNG and keeps pixels",
		run: async () => {
			await withPack(async (root) => {
				const width = 16;
				const height = 16;
				const png = {
					width,
					height,
					gamma: 0,
					data: Buffer.alloc(width * height * 4, 0),
				} as PNG;
				for (let index = 0; index < width * height; index += 1) {
					png.data.set([10, 20, 30, 255], index * 4);
				}
				const original = PNG.sync.write(png, { deflateLevel: 0 });
				await put(root, "assets/demo/textures/item/flat.png", original);
				await put(root, "assets/demo/models/item/sibling.json", UNRELATED);
				const siblingBefore = await read(
					root,
					"assets/demo/models/item/sibling.json",
				);
				const plan = await planPackFix({
					packRoot: root,
					categories: ["optimize"],
				});
				assert.equal(plan.writes.length, 1);
				const report = await executePackFix(plan);
				assert.deepEqual(report.written, [
					"assets/demo/textures/item/flat.png",
				]);
				const optimized = await readFile(
					join(root, "assets/demo/textures/item/flat.png"),
				);
				assert.ok(optimized.byteLength < original.byteLength);
				assert.deepEqual(
					flattenCanvas(decodePng(optimized).canvas),
					flattenCanvas(decodePng(original).canvas),
				);
				assert.equal(
					await read(root, "assets/demo/models/item/sibling.json"),
					siblingBefore,
				);
			});
		},
	},
	{
		name: "fix with no category flag applies metadata and naming but never optimize",
		run: async () => {
			await withPack(async (root) => {
				const plan = await planPackFix({ packRoot: root });
				assert.deepEqual(plan.categories, ["metadata", "naming"]);
				assert.equal(
					plan.writes.some((write) => write.kind === "optimize"),
					false,
				);
			});
		},
	},
];

function VARIANT(): string {
	return '{\n  "parent": "minecraft:item/generated"\n}\n';
}

async function putPng(root: string, relative: string): Promise<void> {
	const png = {
		width: 2,
		height: 2,
		gamma: 0,
		data: Buffer.from([
			10, 20, 30, 255, 10, 20, 30, 255, 10, 20, 30, 255, 10, 20, 30, 255,
		]),
	} as PNG;
	await put(root, relative, PNG.sync.write(png));
}
