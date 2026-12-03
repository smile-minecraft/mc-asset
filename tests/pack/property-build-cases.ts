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
import { join, relative, sep } from "node:path";
import { McAssetError } from "../../src/core/errors.ts";
import { executePackBuild, planPackBuild } from "../../src/pack/build.ts";
import { parseLockText } from "../../src/pack/lock.ts";
import {
	chance,
	createRng,
	forSeeds,
	nextInt,
	pick,
	type Rng,
	shuffle,
	string,
} from "../support/property.ts";

/**
 * Property coverage for the documented pack build state machine. Every case
 * derives its inputs from `forSeeds` through the shared xorshift helpers, keeps
 * at most three 8x8 targets, and writes only under a fresh os.tmpdir() entry
 * that is always removed in `finally`.
 *
 * Only the four public contracts are asserted: byte-identical output for the
 * same spec, idempotent rebuild, refusal-before-write for invalid specs, and a
 * lockfile that follows input bytes while every output stays in the pack root.
 */

export interface PackPropertyCheck {
	equal(actual: unknown, expected: unknown, message?: string): void;
	deepEqual(actual: unknown, expected: unknown, message?: string): void;
	ok(value: unknown, message?: string): void;
	fail(message: string): never;
}

export interface PackPropertyCase {
	readonly name: string;
	run(check: PackPropertyCheck): Promise<void>;
}

const PROJECT_FILE = "mc-asset.pack.json";
const LOCK_FILE = "mc-asset.lock.json";
const PACK_ROOT = "pack";
const NAMESPACE = "aurelian";
const IDS = ["alpha", "bravo", "charlie", "delta"] as const;
const FAMILIES = ["iron", "gold", "diamond", "copper"] as const;
const FOLDERS = ["item", "block"] as const;
const SEED_COUNT = 3;

/** A valid minimal project document; every omitted field has a documented default. */
const PROJECT_DOC = {
	formatVersion: 1,
	name: "properties",
	description: "pack build property fixtures",
	namespace: NAMESPACE,
	minecraftVersion: "1.21.9",
};

const GRID_HEADER = `[palette]
. = transparent
M = #C8C8C8FF
D = #6E6E6EFF
H = #8A5A2BFF

[grid]
`;

interface TargetSpec {
	readonly id: string;
	readonly output: string;
	readonly steps: Array<Record<string, unknown>>;
	readonly grid: string;
}

interface PackSpec {
	readonly targets: readonly TargetSpec[];
}

interface RecipeJson {
	formatVersion: number;
	id: string;
	style: string;
	sources: Record<string, { kind: string; path: string }>;
	targets: Array<{
		id: string;
		source: string;
		output: string;
		steps: Array<Record<string, unknown>>;
	}>;
}

type Snapshot = ReadonlyArray<readonly [string, string]>;

function compareText(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0;
}

function sha256Hex(bytes: Uint8Array): string {
	return createHash("sha256").update(bytes).digest("hex");
}

/** A small 8x8 grid with a guaranteed opaque pixel, drawn from the shared RNG. */
function makeGrid(rng: Rng): string {
	const rows: string[] = [];
	for (let row = 0; row < 8; row += 1)
		rows.push(`M${string(rng, 7, "MMDDHH..")}`);
	return `${GRID_HEADER}${rows.join("\n")}\n`;
}

function makeSpec(seed: number, minimumTargets = 1): PackSpec {
	const rng = createRng(seed);
	const count = nextInt(rng, minimumTargets, 3);
	return {
		targets: shuffle(rng, IDS)
			.slice(0, count)
			.map((id) => {
				const family = pick(rng, FAMILIES);
				const folder = pick(rng, FOLDERS);
				const steps: Array<Record<string, unknown>> = [
					{ type: "recolor", family },
				];
				if (chance(rng, 1, 2))
					steps.push({ type: "outline", mode: "tinted", position: "inside" });
				return {
					id,
					output: `assets/${NAMESPACE}/textures/${folder}/${id}.png`,
					steps,
					grid: makeGrid(rng),
				};
			}),
	};
}

function recipeText(
	spec: PackSpec,
	tweak?: (recipe: RecipeJson) => void,
): string {
	const recipe: RecipeJson = {
		formatVersion: 1,
		id: "properties",
		style: "vanilla",
		sources: {},
		targets: [],
	};
	for (const target of spec.targets) {
		recipe.sources[`${target.id}_grid`] = {
			kind: "grid",
			path: `sources/${target.id}.grid`,
		};
		recipe.targets.push({
			id: target.id,
			source: `${target.id}_grid`,
			output: target.output,
			steps: target.steps,
		});
	}
	if (tweak !== undefined) tweak(recipe);
	return `${JSON.stringify(recipe, null, 2)}\n`;
}

async function writeProject(
	projectDir: string,
	spec: PackSpec,
	text: string,
	skipSource?: string,
): Promise<void> {
	await mkdir(join(projectDir, "recipes", "sources"), { recursive: true });
	await writeFile(
		join(projectDir, PROJECT_FILE),
		`${JSON.stringify(PROJECT_DOC, null, 2)}\n`,
		"utf8",
	);
	await writeFile(join(projectDir, "recipes", "one.recipe.json"), text, "utf8");
	for (const target of spec.targets) {
		if (target.id === skipSource) continue;
		await writeFile(
			join(projectDir, "recipes", "sources", `${target.id}.grid`),
			target.grid,
			"utf8",
		);
	}
}

/** Relative path plus SHA-256 for every regular file below `root`, in byte order. */
async function snapshot(root: string): Promise<Snapshot> {
	const files: Array<[string, string]> = [];
	const walk = async (directory: string): Promise<void> => {
		const entries = (await readdir(directory, { withFileTypes: true })).sort(
			(left, right) => compareText(left.name, right.name),
		);
		for (const entry of entries) {
			const full = join(directory, entry.name);
			if (entry.isDirectory()) await walk(full);
			else if (entry.isFile()) {
				files.push([
					relative(root, full).split(sep).join("/"),
					sha256Hex(await readFile(full)),
				]);
			}
		}
	};
	await walk(root);
	return files.sort((left, right) => compareText(left[0], right[0]));
}

async function withTempDirs<T>(
	count: number,
	body: (dirs: readonly string[]) => Promise<T>,
): Promise<T> {
	const dirs: string[] = [];
	try {
		for (let index = 0; index < count; index += 1)
			dirs.push(await mkdtemp(join(tmpdir(), "mc-asset-pack-property-")));
		return await body(dirs);
	} finally {
		for (const dir of dirs) await rm(dir, { recursive: true, force: true });
	}
}

/** `forSeeds` is synchronous, so collect its seeds and await each body in turn. */
async function forSeedCases(
	body: (seed: number) => Promise<void>,
): Promise<void> {
	const seeds: number[] = [];
	forSeeds(SEED_COUNT, (seed) => {
		seeds.push(seed);
	});
	for (const seed of seeds) {
		try {
			await body(seed);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			throw new Error(`property failed at seed ${seed}: ${message}`, {
				cause: error,
			});
		}
	}
}

async function refusalOf(body: () => Promise<unknown>): Promise<unknown> {
	try {
		await body();
	} catch (error) {
		return error;
	}
	throw new Error("expected a refusal but the call succeeded");
}

export const PACK_PROPERTY_CASES: readonly PackPropertyCase[] = [
	{
		name: "two independent directories build identical relative paths and SHA-256 bytes",
		async run(check) {
			await forSeedCases(async (seed) => {
				const spec = makeSpec(seed);
				const text = recipeText(spec);
				await withTempDirs(2, async (dirs) => {
					const results: Array<{
						paths: readonly string[];
						files: Snapshot;
						lock: string;
					}> = [];
					for (const dir of dirs) {
						const projectDir = join(dir, "project");
						await writeProject(projectDir, spec, text);
						const plan = await planPackBuild(join(projectDir, PROJECT_FILE));
						check.equal(
							plan.outputs.length,
							spec.targets.length,
							`one texture per target at seed ${seed}`,
						);
						const executed = await executePackBuild(plan);
						check.equal(
							executed.completed.length,
							spec.targets.length,
							`one written output per target at seed ${seed}`,
						);
						results.push({
							paths: plan.outputs
								.map((output) => output.path)
								.sort(compareText),
							files: await snapshot(join(projectDir, PACK_ROOT)),
							lock: await readFile(join(projectDir, LOCK_FILE), "utf8"),
						});
					}
					check.deepEqual(
						results[0]?.paths,
						results[1]?.paths,
						`relative output paths diverged at seed ${seed}`,
					);
					check.deepEqual(
						results[0]?.files,
						results[1]?.files,
						`output bytes or paths diverged at seed ${seed}`,
					);
					check.equal(
						results[0]?.lock,
						results[1]?.lock,
						`lockfile bytes diverged at seed ${seed}`,
					);
				});
			});
		},
	},
	{
		name: "an unchanged rebuild writes nothing and leaves outputs and lock byte-identical",
		async run(check) {
			await forSeedCases(async (seed) => {
				const spec = makeSpec(seed);
				await withTempDirs(1, async ([dir]) => {
					const projectDir = join(dir, "project");
					const project = join(projectDir, PROJECT_FILE);
					await writeProject(projectDir, spec, recipeText(spec));
					await executePackBuild(await planPackBuild(project));
					const before = await snapshot(join(projectDir, PACK_ROOT));
					const lockBefore = await readFile(
						join(projectDir, LOCK_FILE),
						"utf8",
					);
					const second = await planPackBuild(project);
					check.ok(
						second.outputs.every((output) => output.judgement === "own-clean"),
						`every output is own-clean on rerun at seed ${seed}`,
					);
					const executed = await executePackBuild(second);
					check.deepEqual(
						executed.completed,
						[],
						`the rerun rewrote a file at seed ${seed}`,
					);
					check.deepEqual(
						await snapshot(join(projectDir, PACK_ROOT)),
						before,
						`the rerun changed output bytes at seed ${seed}`,
					);
					check.equal(
						await readFile(join(projectDir, LOCK_FILE), "utf8"),
						lockBefore,
						`the rerun changed the lockfile at seed ${seed}`,
					);
				});
			});
		},
	},
	{
		name: "an invalid spec throws McAssetError before writing any file",
		async run(check) {
			await forSeedCases(async (seed) => {
				const spec = makeSpec(seed, 2);
				const variants = [
					{
						name: "missing source",
						code: "RECIPE_SOURCE_MISSING",
						text: () => recipeText(spec),
						skip: spec.targets[0]?.id,
					},
					{
						name: "invalid recipe id",
						code: "RECIPE_INVALID",
						text: () =>
							recipeText(spec, (recipe) => {
								recipe.id = "";
							}),
						skip: undefined,
					},
					{
						name: "duplicate output path",
						code: "RECIPE_OUTPUT_CONFLICT",
						text: () =>
							recipeText(spec, (recipe) => {
								const first = recipe.targets[0];
								const second = recipe.targets[1];
								if (first !== undefined && second !== undefined)
									second.output = first.output;
							}),
						skip: undefined,
					},
					{
						name: "output path outside the pack root",
						code: "RECIPE_INVALID",
						text: () =>
							recipeText(spec, (recipe) => {
								const first = recipe.targets[0];
								if (first !== undefined) first.output = "../../escape.png";
							}),
						skip: undefined,
					},
				] as const;
				for (const variant of variants) {
					await withTempDirs(1, async ([dir]) => {
						const projectDir = join(dir, "project");
						await writeProject(projectDir, spec, variant.text(), variant.skip);
						const before = await snapshot(dir);
						const error = await refusalOf(async () => {
							await executePackBuild(
								await planPackBuild(join(projectDir, PROJECT_FILE)),
							);
						});
						check.ok(
							error instanceof McAssetError,
							`${variant.name}: expected McAssetError at seed ${seed}, got ${String(error)}`,
						);
						check.equal(
							error instanceof McAssetError ? error.code : "",
							variant.code,
							`${variant.name}: wrong error code at seed ${seed}`,
						);
						check.deepEqual(
							await snapshot(dir),
							before,
							`${variant.name}: partial output was left at seed ${seed}`,
						);
					});
				}
			});
		},
	},
	{
		name: "the lock follows input bytes and no output escapes the pack root",
		async run(check) {
			await forSeedCases(async (seed) => {
				const spec = makeSpec(seed);
				await withTempDirs(1, async ([dir]) => {
					const projectDir = join(dir, "project");
					const project = join(projectDir, PROJECT_FILE);
					await writeProject(projectDir, spec, recipeText(spec));
					const inputs = await snapshot(projectDir);
					const plan = await planPackBuild(project);
					check.ok(
						plan.outputs.every((output) =>
							output.path.startsWith(`${PACK_ROOT}/`),
						),
						`a planned path escaped the pack root at seed ${seed}`,
					);
					await executePackBuild(plan);
					const lockBefore = await readFile(
						join(projectDir, LOCK_FILE),
						"utf8",
					);
					const after = await snapshot(projectDir);
					const outside = after
						.filter(([path]) => !path.startsWith(`${PACK_ROOT}/`))
						.map(([path]) => path);
					check.deepEqual(
						outside,
						[...inputs.map(([path]) => path), LOCK_FILE].sort(compareText),
						`the build wrote outside the pack root at seed ${seed}`,
					);
					const lock = parseLockText(lockBefore);
					check.deepEqual(
						Object.keys(lock.outputs).sort(compareText),
						plan.outputs.map((output) => output.path).sort(compareText),
						`the lock does not track every output at seed ${seed}`,
					);
					for (const [path, hash] of after) {
						if (!path.startsWith(`${PACK_ROOT}/`)) continue;
						const entry = lock.outputs[path];
						check.ok(
							entry !== undefined,
							`no lock entry for ${path} at seed ${seed}`,
						);
						if (entry !== undefined) {
							check.equal(
								entry.outputHash,
								hash,
								`output hash differs from disk bytes for ${path}`,
							);
							check.ok(
								/^[0-9a-f]{64}$/.test(entry.inputHash),
								`bad input hash shape for ${path}`,
							);
						}
					}

					const first = spec.targets[0];
					if (first === undefined) return;
					const source = join(
						projectDir,
						"recipes",
						"sources",
						`${first.id}.grid`,
					);
					await writeFile(source, first.grid, "utf8");
					const rerun = await executePackBuild(await planPackBuild(project));
					check.deepEqual(
						rerun.completed,
						[],
						`rewriting identical bytes triggered a rebuild at seed ${seed}`,
					);
					check.equal(
						await readFile(join(projectDir, LOCK_FILE), "utf8"),
						lockBefore,
						`rewriting identical bytes changed the lock at seed ${seed}`,
					);

					await writeFile(source, `${first.grid}\n; seed ${seed}\n`, "utf8");
					const changedRun = await executePackBuild(
						await planPackBuild(project),
					);
					check.ok(
						changedRun.completed.length > 0,
						`changed input did not rebuild at seed ${seed}`,
					);
					const lockAfter = await readFile(join(projectDir, LOCK_FILE), "utf8");
					check.ok(
						lockAfter !== lockBefore,
						`changed input left the lock untouched at seed ${seed}`,
					);
					const changedEntry =
						parseLockText(lockAfter).outputs[`${PACK_ROOT}/${first.output}`];
					const originalEntry = lock.outputs[`${PACK_ROOT}/${first.output}`];
					check.ok(
						changedEntry !== undefined &&
							originalEntry !== undefined &&
							changedEntry.inputHash !== originalEntry.inputHash,
						`input hash did not follow the source bytes at seed ${seed}`,
					);
				});
			});
		},
	},
];
