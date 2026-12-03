import { readdir, readFile } from "node:fs/promises";
import { McAssetError } from "../core/errors.ts";
import {
	checkAnimationFrameIndices,
	deriveAnimationGeometry,
	extractAnimationSection,
	extractGuiScaling,
	nineSliceGeometryError,
} from "../core/mcmeta.ts";
import { decodePng } from "../io/png.ts";
import { validateBlockstateStructure } from "../model/blockstate-structure.ts";
import { type JsonNode, parseJsonDocument } from "../model/json-document.ts";
import { MODEL_LIMITS } from "../model/limits.ts";
import { validateModelStructure } from "../model/structure.ts";
import { type ModelRules, resolveModelRules } from "../model/versions.ts";
import {
	ITEM_ATLAS_PLACEMENT_FACT,
	ITEM_MODEL_DEFINITIONS_FACT,
	ITEMS_ATLAS_FACT,
	normalizePackFormat,
	resolveVersionedFact,
} from "../profiles/versions.ts";
import {
	type AtlasLayerInput,
	type AtlasSkip,
	atlasCandidatesForUsage,
	atlasCoverageDetail,
	atlasNameOf,
	palettedSpriteStatusFor,
	parseAtlasLayers,
	spriteIdForTextureValue,
} from "./atlas.ts";
import type { ValidateFindingLevel } from "./checks.ts";
import {
	checkPackMcmeta,
	overlayDirectoriesForTarget,
	type PackMcmetaCheckResult,
} from "./pack-mcmeta.ts";
import {
	collectBlockstateModelRefs,
	collectItemModelRefs,
	computeModelReachability,
	decideUnresolvedVariable,
	diagnoseTextureVariableExternal,
	findParentCycles,
	type ModelDocView,
	type ModelUsage,
	modelRelForValue,
	parentRelForValue,
	resolveTextureVariable,
	type UnresolvedVariableContext,
} from "./reference-graph.ts";
import {
	buildLayerIndex,
	createResourceContext,
	findCaseVariant,
	type LayerIndex,
	layerIndexFromRels,
	type ResourceContext,
	resolveModelReference,
	resolveTextureReference,
} from "./resource-context.ts";
import {
	classifyResourceKind,
	findUninterpretedResources,
} from "./resource-kinds.ts";
import {
	parseResourceLocation,
	validateDiskFilename,
	validateResourceLocation,
} from "./resource-location.ts";
import {
	checkEquipmentReferences,
	checkFontReferences,
	checkParticleReferences,
	checkPostEffectReferences,
	checkSoundReferences,
	checkWaypointStyleReferences,
	isLegacyEquipmentLocation,
	type ReferenceSink,
	type ResourceReferenceInput,
} from "./resource-references.ts";

/**
 * validate-pack scan engine. Read-only end to end: the
 * pack tree is enumerated and parsed, never written. One bad file never
 * stops the scan; every defect becomes a finding and an error-level
 * finding fails the verdict.
 *
 * Starter coverage (the full matrix lives in the step handoff): model JSON
 * `parent` and `textures` references, texture PNG decode and dimensions,
 * sibling `.png.mcmeta` animation geometry, disk filename and namespace
 * checks through the shared resource-location engine. Atlas sources
 * (`assets/<namespace>/atlases/*.json`) distinguish "texture exists but
 * never entered the required atlas" (PACK_TEXTURE_NOT_IN_ATLAS, error)
 * from "texture file missing" (PACK_MISSING_TEXTURE): the atlas verdicts
 * only run while the items/split facts resolve for the effective
 * packFormat, and an undefined or partially understood atlas always skips
 * instead of accusing. The root pack.mcmeta parses for INVALID_JSON and,
 * with no version flag, lends its resolved resource-pack format
 * (max_format, then min_format, then legacy pack_format) as the scan
 * target (read-only, no default).
 */

export interface PackFinding {
	code: string;
	level: ValidateFindingLevel;
	message: string;
	path?: string | undefined;
}

export interface PackReport {
	command: "validate-pack";
	path: string;
	target: string;
	verdict: "pass" | "fail";
	findings: PackFinding[];
	coverage: PackCoverage;
}

export interface PackCoverageSkip {
	kind: string;
	reason: string;
	target: string;
	detail?: string | undefined;
}

export interface PackCoverage {
	status: "complete" | "partial";
	skipped: PackCoverageSkip[];
}

export interface PackScanOptions {
	packFormat?: string | undefined;
	target?: string | undefined;
	vanillaPath?: string | undefined;
	dependencyPaths?: string[] | undefined;
}

/** Guard before any parsing starts: an absurd tree is exit 5, not a verdict. */
const MAX_PACK_FILES = 50000;

/** Canonical finding order inside one file. */
const FINDING_ORDER: Readonly<Record<string, number>> = {
	PACK_INVALID_JSON: 0,
	PACK_INVALID_FILENAME: 1,
	PACK_NAMESPACE_PROBLEM: 2,
	PACK_CASE_MISMATCH: 3,
	PACK_WRONG_PATH: 4,
	PENDING_SOURCE_PNG_ONLY: 5,
	PACK_INVALID_IMAGE_DATA: 6,
	PACK_INVALID_IMAGE_DIMENSION: 7,
	PACK_INVALID_ANIMATION_SHEET: 8,
	PACK_GUI_SCALING_BORDER: 9,
	PACK_REFERENCE_CYCLE: 10,
	PACK_BROKEN_REFERENCE: 11,
	PACK_MISSING_TEXTURE: 12,
	PACK_MISSING_ASSET: 13,
	PACK_ORPHAN_TEXTURE: 14,
	PACK_VERSION_UNDETERMINED: 15,
	PACK_TEXTURE_NOT_IN_ATLAS: 16,
	PACK_UNRESOLVED_EXTERNAL: 17,
	PACK_UNRESOLVED_VARIABLE: 18,
	PACK_COVERAGE_SKIPPED: 19,
	MODEL_INVALID_STRUCTURE: 20,
	MODEL_INVALID_UV: 21,
	MODEL_INVALID_ROTATION: 22,
	MODEL_INVALID_DISPLAY: 23,
	MODEL_VERSION_FEATURE: 24,
	MODEL_SUSPICIOUS_VALUE: 25,
	// pack.mcmeta structure findings read one whole file rather than a
	// per-file rule, so they sort after the per-file codes; the two keep a
	// fixed order against each other.
	PACK_MCMETA_INVALID: 26,
	PACK_MCMETA_SUSPICIOUS: 27,
};

const IMAGE_EXTENSIONS: ReadonlySet<string> = new Set([
	"png",
	"webp",
	"jpg",
	"jpeg",
]);

const encoder = new TextEncoder();

/** Frozen PACK_VERSION_UNDETERMINED wording: no default is ever applied. */
const VERSION_UNDETERMINED_MESSAGE =
	"no version flag was given and pack.mcmeta carries no usable min_format/max_format or pack_format; version-dependent checks were skipped with no default applied.";

/** Byte-lexicographic string order, identical on every runtime. */
function compareBytes(a: string, b: string): number {
	const ab = encoder.encode(a);
	const bb = encoder.encode(b);
	const end = ab.length < bb.length ? ab.length : bb.length;
	for (let i = 0; i < end; i += 1) {
		const x = ab[i] as number;
		const y = bb[i] as number;
		if (x !== y) {
			return x - y;
		}
	}
	return ab.length - bb.length;
}

function orderOf(code: string): number {
	return FINDING_ORDER[code] ?? 999;
}

function basenameOf(rel: string): string {
	const cut = rel.lastIndexOf("/");
	return cut < 0 ? rel : rel.slice(cut + 1);
}

function extensionOf(filename: string): string {
	const dot = filename.lastIndexOf(".");
	return dot < 0 ? "" : filename.slice(dot + 1);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Read-only resource-pack format lookup over an already-parsed pack.mcmeta.
 * Resolution order is max_format, then min_format, then legacy pack_format;
 * legacy supported_formats is accepted but never selects the target. Each
 * candidate accepts a positive integer (to "N.0"), an exact [major, minor]
 * pair (to "N.M"), or a dotted string via normalizePackFormat. A malformed
 * value is ignored and resolution falls through to the next field, never
 * throwing, so only a dotted major.minor string ever returns.
 */
function resourcePackFormatFromMcmeta(doc: unknown): string | undefined {
	if (!isRecord(doc)) {
		return undefined;
	}
	const pack = doc.pack;
	if (!isRecord(pack)) {
		return undefined;
	}
	for (const key of ["max_format", "min_format", "pack_format"] as const) {
		const dotted = normalizeMcmetaFormatValue(pack[key]);
		if (dotted !== undefined) {
			return dotted;
		}
	}
	return undefined;
}

/**
 * Normalize one pack.mcmeta format value to dotted major.minor.
 * Anything malformed (wrong type, non-positive major, ragged array,
 * unparsable string) returns undefined so the caller falls through.
 */
function normalizeMcmetaFormatValue(value: unknown): string | undefined {
	if (typeof value === "number") {
		if (!Number.isInteger(value) || value < 1) {
			return undefined;
		}
		return `${value}.0`;
	}
	if (Array.isArray(value)) {
		if (value.length !== 2) {
			return undefined;
		}
		const [major, minor] = value;
		if (
			typeof major !== "number" ||
			typeof minor !== "number" ||
			!Number.isInteger(major) ||
			!Number.isInteger(minor) ||
			major < 1 ||
			minor < 0
		) {
			return undefined;
		}
		return `${major}.${minor}`;
	}
	if (typeof value === "string") {
		try {
			return normalizePackFormat(value);
		} catch {
			return undefined;
		}
	}
	return undefined;
}

/**
 * Checks whether a path or path segment matches excluded system artifacts
 * (.DS_Store, Thumbs.db, desktop.ini, ._* prefix, __MACOSX directory).
 */
export function isIgnoredSystemPath(rel: string): boolean {
	const parts = rel.split("/");
	for (const part of parts) {
		if (part === "__MACOSX") {
			return true;
		}
	}
	const base = parts[parts.length - 1] ?? "";
	if (base === ".DS_Store" || base === "Thumbs.db" || base === "desktop.ini") {
		return true;
	}
	if (base.startsWith("._")) {
		return true;
	}
	return false;
}

/** Whether a file sits inside an uninterpreted top-level resource type directory. */
function isUninterpretedDirectoryFile(rel: string): boolean {
	const parts = rel.split("/");
	if (parts[0] !== "assets") {
		return false;
	}
	if (parts.length < 4) {
		return false;
	}
	return classifyResourceKind(parts[2] as string) === "uninterpreted";
}

/**
 * Walk `assets/` under one tree root. The base pack must hold it; an
 * overlay directory may not, because an overlay can carry data-only
 * content. A missing `assets/` on a required root is FILESYSTEM_ERROR.
 */
async function collectAssetFiles(
	root: string,
	required: boolean,
): Promise<string[]> {
	try {
		await readdir(`${root}/assets`);
	} catch {
		if (!required) {
			return [];
		}
		throw new McAssetError(
			"FILESYSTEM_ERROR",
			`Cannot read pack root: ${root}.`,
			{ path: root },
		);
	}
	const out: string[] = [];
	async function walk(dirRel: string): Promise<void> {
		const entries = (await readdir(`${root}/${dirRel}`)).sort(compareBytes);
		for (const entry of entries) {
			const rel = dirRel === "" ? entry : `${dirRel}/${entry}`;
			if (isIgnoredSystemPath(rel)) {
				continue;
			}
			let children: string[] | undefined;
			try {
				children = (await readdir(`${root}/${rel}`)).sort(compareBytes);
			} catch {
				children = undefined;
			}
			if (children !== undefined) {
				await walk(rel);
			} else {
				out.push(rel);
			}
		}
	}
	await walk("assets");
	out.sort(compareBytes);
	return out;
}

async function collectPackFiles(packRoot: string): Promise<string[]> {
	const out = await collectAssetFiles(packRoot, true);
	// The root pack.mcmeta joins the scan when present; anything else at
	// the root (pack.png and friends) stays out of the starter's scope.
	try {
		const probe = await readFile(`${packRoot}/pack.mcmeta`);
		void probe;
		out.push("pack.mcmeta");
	} catch {
		// No pack.mcmeta: version-dependent checks simply stay skipped.
	}
	out.sort(compareBytes);
	return out;
}

/**
 * Merge the base pack with every effective overlay. Overlays apply in
 * declaration order and later entries override earlier ones; every overlay
 * overrides the base pack at the same relative path. The map keeps the
 * absolute source path for each surviving rel, so a shadowed base file is
 * never read and a model check sees exactly the bytes the game loads.
 */
async function collectEffectivePackTree(
	packRoot: string,
	baseRels: readonly string[],
	overlayDirectories: readonly string[],
): Promise<{ rels: string[]; sources: Map<string, string> }> {
	const sources = new Map<string, string>();
	for (const rel of baseRels) {
		sources.set(rel, `${packRoot}/${rel}`);
	}
	for (const directory of overlayDirectories) {
		const overlayRoot = `${packRoot}/${directory}`;
		for (const rel of await collectAssetFiles(overlayRoot, false)) {
			sources.set(rel, `${overlayRoot}/${rel}`);
		}
	}
	const rels = [...sources.keys()].sort(compareBytes);
	if (rels.length > MAX_PACK_FILES) {
		throw new McAssetError(
			"RESOURCE_LIMIT_EXCEEDED",
			`Pack holds ${rels.length} files, above the scan limit of ${MAX_PACK_FILES}.`,
			{ files: rels.length, limit: MAX_PACK_FILES },
		);
	}
	return { rels, sources };
}

/**
 * Top-level directory names in the pack root. Overlay directories sit
 * beside assets/, never under it, so collectPackFiles never sees them and
 * the pack.mcmeta check needs this separate listing to tell a declared
 * overlay from one the pack root does not hold. Only directories count:
 * a file with that name leaves the overlay without a directory.
 */
async function collectRootDirectories(
	packRoot: string,
): Promise<ReadonlySet<string>> {
	try {
		const entries = await readdir(packRoot, { withFileTypes: true });
		return new Set(
			entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name),
		);
	} catch {
		throw new McAssetError(
			"FILESYSTEM_ERROR",
			`Cannot read pack root: ${packRoot}.`,
			{ path: packRoot },
		);
	}
}

/** Split assets/<namespace>/<rest>; anything else has no namespace. */
function splitNamespace(
	rel: string,
): { namespace: string; rest: string } | undefined {
	if (!rel.startsWith("assets/")) {
		return undefined;
	}
	const inner = rel.slice("assets/".length);
	const cut = inner.indexOf("/");
	if (cut < 0) {
		return undefined;
	}
	return {
		namespace: inner.slice(0, cut),
		rest: inner.slice(cut + 1),
	};
}

function push(
	findings: PackFinding[],
	code: string,
	level: ValidateFindingLevel,
	message: string,
	path: string | undefined,
): void {
	if (path === undefined) {
		findings.push({ code, level, message });
	} else {
		findings.push({ code, level, message, path });
	}
}

/**
 * Reference strings go through the shared resource-location engine, minus
 * the extension rule: references omit extensions by convention, so only
 * real files on disk may warn about them (caller decision).
 */
function referenceLocationProblems(value: string): PackFinding[] {
	return validateResourceLocation(value).filter(
		(finding) => finding.code !== "PENDING_SOURCE_PNG_ONLY",
	);
}

function resolveTextureRel(value: string): string {
	const parsed = parseResourceLocation(value);
	const leaf = parsed.path.endsWith(".png")
		? parsed.path
		: `${parsed.path}.png`;
	return `assets/${parsed.namespace}/textures/${leaf}`;
}

function resolveParentRel(value: string): string {
	const parsed = parseResourceLocation(value);
	const leaf =
		parsed.path.endsWith(".json") === true
			? parsed.path
			: `${parsed.path}.json`;
	return `assets/${parsed.namespace}/models/${leaf}`;
}

interface ScanState {
	findings: PackFinding[];
	docs: Map<string, unknown>;
	dims: Map<string, { width: number; height: number }>;
	errorFiles: Set<string>;
	referencedTextures: Set<string>;
	modelRels: string[];
	itemRels: string[];
	blockstateRels: string[];
	cycleFiles: Set<string>;
	itemSkips: PackCoverageSkip[];
	itemSkipKeys: Set<string>;
	blockEntries: string[];
	itemEntries: string[];
	atlasRefs: Array<{
		modelRel: string;
		field: string;
		value: string;
		target: string;
	}>;
	atlasLayers?: AtlasLayerInput[];
	atlasPackFormat?: string | undefined;
	unresolvedVariables: Array<{
		rel: string;
		field: string;
		variable: string;
		value: string;
	}>;
	unresolved: Map<
		string,
		{
			kind:
				| "parent"
				| "texture"
				| "item-model"
				| "blockstate"
				| "texture-variable-external"
				| "resource-file";
			field: string;
			value: string;
			firstRel: string;
		}
	>;
	modelTexts: Map<string, string>;
	blockstateTexts: Map<string, string>;
	modelSkips: PackCoverageSkip[];
	referenceSkips: PackCoverageSkip[];
}

/** Per-file checks that need no cross-file view. Order matches FINDING_ORDER. */
async function checkSingleFile(
	rel: string,
	bytes: Uint8Array,
	state: ScanState,
): Promise<void> {
	const base = basenameOf(rel);
	const split = splitNamespace(rel);
	const lowerBase = base.toLowerCase();
	const isJson = lowerBase.endsWith(".json") || lowerBase.endsWith(".mcmeta");
	if (isJson) {
		let text: string;
		try {
			text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
		} catch {
			push(
				state.findings,
				"PACK_INVALID_JSON",
				"error",
				`"${rel}" is not valid UTF-8 JSON.`,
				rel,
			);
			state.errorFiles.add(rel);
			return await checkDiskName(rel, state);
		}
		try {
			state.docs.set(rel, JSON.parse(text) as unknown);
		} catch {
			push(
				state.findings,
				"PACK_INVALID_JSON",
				"error",
				`"${rel}" is not valid JSON.`,
				rel,
			);
			state.errorFiles.add(rel);
		}
		const lowRel = rel.toLowerCase();
		if (
			rel.startsWith("assets/") &&
			lowRel.endsWith(".json") &&
			lowRel.includes("/models/")
		) {
			state.modelTexts.set(rel, text);
		}
		if (
			split?.rest.toLowerCase().startsWith("blockstates/") &&
			lowRel.endsWith(".json")
		) {
			state.blockstateTexts.set(rel, text);
		}
		await checkDiskName(rel, state);
		return;
	}
	await checkDiskName(rel, state);
	if (split === undefined) {
		return;
	}
	const ext = extensionOf(base);
	if (
		split.rest.startsWith("textures/") &&
		ext !== "png" &&
		IMAGE_EXTENSIONS.has(ext.toLowerCase())
	) {
		push(
			state.findings,
			"PENDING_SOURCE_PNG_ONLY",
			"warning",
			`extension of "${rel}" is not .png; Minecraft 1.20.3 (resource-pack format 22.0) requires textures to be .png; reported as warning only.`,
			rel,
		);
		return;
	}
	if (ext !== "png") {
		return;
	}
	let decoded: { width: number; height: number };
	try {
		const result = decodePng(bytes);
		decoded = {
			width: result.canvas.width,
			height: result.canvas.height,
		};
	} catch (error) {
		if (error instanceof McAssetError) {
			if (error.code === "RESOURCE_LIMIT_EXCEEDED") {
				throw error;
			}
			if (error.code === "INVALID_DIMENSION") {
				push(
					state.findings,
					"PACK_INVALID_IMAGE_DIMENSION",
					"error",
					`"${rel}" has out-of-range image dimensions.`,
					rel,
				);
				state.errorFiles.add(rel);
				return;
			}
			push(
				state.findings,
				"PACK_INVALID_IMAGE_DATA",
				"error",
				`"${rel}" cannot be decoded as a PNG image.`,
				rel,
			);
			state.errorFiles.add(rel);
			return;
		}
		throw error;
	}
	state.dims.set(rel, decoded);
}

/** Disk filename, namespace, and layout checks shared by every file. */
async function checkDiskName(rel: string, state: ScanState): Promise<void> {
	const base = basenameOf(rel);
	for (const finding of validateDiskFilename(base)) {
		push(state.findings, finding.code, finding.level, finding.message, rel);
		state.errorFiles.add(rel);
	}
	const split = splitNamespace(rel);
	if (split === undefined) {
		if (rel.startsWith("assets/")) {
			push(
				state.findings,
				"PACK_NAMESPACE_PROBLEM",
				"error",
				`"${rel}" sits directly under assets/ with no namespace directory.`,
				rel,
			);
			state.errorFiles.add(rel);
		}
		return;
	}
	if (split.namespace === "" || split.rest === "") {
		push(
			state.findings,
			"PACK_NAMESPACE_PROBLEM",
			"error",
			`"${rel}" has a missing namespace or path.`,
			rel,
		);
		state.errorFiles.add(rel);
		return;
	}
	const namespaceProbe = validateResourceLocation(
		`${split.namespace}:dummy.png`,
	);
	for (const finding of namespaceProbe) {
		if (
			finding.code === "PACK_NAMESPACE_PROBLEM" ||
			finding.code === "PACK_CASE_MISMATCH"
		) {
			push(state.findings, finding.code, finding.level, finding.message, rel);
			state.errorFiles.add(rel);
		}
	}
	const pathProbe = validateResourceLocation(
		`${split.namespace}:${split.rest}`,
	);
	for (const finding of pathProbe) {
		if (finding.code === "PACK_WRONG_PATH") {
			push(state.findings, finding.code, finding.level, finding.message, rel);
			state.errorFiles.add(rel);
		}
	}
	// Layout rule with an official source: textures live under textures/.
	// Other asset kinds have no frozen layout, so only image files outside
	// textures/ are wrong paths here.
	const ext = extensionOf(base).toLowerCase();
	if (
		IMAGE_EXTENSIONS.has(ext) &&
		!split.rest.startsWith("textures/") &&
		!split.rest.startsWith("atlases/")
	) {
		push(
			state.findings,
			"PACK_WRONG_PATH",
			"error",
			`"${rel}" is an image outside textures/; textures live under assets/<namespace>/textures/.`,
			rel,
		);
		state.errorFiles.add(rel);
	}
}

/** Sibling .png.mcmeta animation geometry over an already-decoded sheet. */
function checkAnimationSheet(rel: string, state: ScanState): void {
	const dims = state.dims.get(rel);
	const doc = state.docs.get(`${rel}.mcmeta`);
	if (dims === undefined || doc === undefined || !isRecord(doc)) {
		return;
	}
	const animation = (doc as Record<string, unknown>).animation;
	if (animation === undefined || !isRecord(animation)) {
		return;
	}
	try {
		const info = extractAnimationSection(doc);
		const geometry = deriveAnimationGeometry(dims.width, dims.height, info);
		checkAnimationFrameIndices(info, geometry.frameCount);
	} catch (error) {
		if (error instanceof McAssetError) {
			push(
				state.findings,
				"PACK_INVALID_ANIMATION_SHEET",
				"error",
				`"${rel}" with "${rel}.mcmeta" cannot form a legal animation: ${error.message.replace(/^\[[A-Z_]+\] /, "")}`,
				rel,
			);
			state.errorFiles.add(rel);
			return;
		}
		throw error;
	}
}

/** Sibling .png.mcmeta GUI scaling border over the declared design size. */
function checkGuiScalingBorder(rel: string, state: ScanState): void {
	const dims = state.dims.get(rel);
	const doc = state.docs.get(`${rel}.mcmeta`);
	if (dims === undefined || doc === undefined || !isRecord(doc)) {
		return;
	}
	try {
		const scaling = extractGuiScaling(doc);
		if (scaling.kind !== "nine_slice") {
			return;
		}
		const geometry = nineSliceGeometryError(
			scaling.width,
			scaling.height,
			scaling.border,
		);
		if (geometry !== undefined) {
			push(
				state.findings,
				"PACK_GUI_SCALING_BORDER",
				"error",
				`"${rel}" with "${rel}.mcmeta" has an illegal nine_slice border: ${geometry.replace(/^\[[A-Z_]+\] /, "")}`,
				rel,
			);
			state.errorFiles.add(rel);
		}
	} catch (error) {
		if (error instanceof McAssetError) {
			push(
				state.findings,
				"PACK_GUI_SCALING_BORDER",
				"error",
				`"${rel}" with "${rel}.mcmeta" cannot form legal gui scaling: ${error.message.replace(/^\[[A-Z_]+\] /, "")}`,
				rel,
			);
			state.errorFiles.add(rel);
			return;
		}
		throw error;
	}
}

/** Known model docs for variable and cycle analysis (current pack only). */
function modelDocViews(
	state: ScanState,
	rules?: ModelRules,
): Map<string, ModelDocView> {
	const views = new Map<string, ModelDocView>();
	const hasObjectForm = rules?.has("texturesObjectForm");
	for (const rel of state.modelRels) {
		const doc = state.docs.get(rel);
		if (doc === undefined || !isRecord(doc)) {
			continue;
		}
		let textures = isRecord(doc.textures)
			? (doc.textures as Record<string, unknown>)
			: {};
		if (isRecord(doc.textures)) {
			textures = { ...textures };
			for (const [k, v] of Object.entries(textures)) {
				if (
					isRecord(v) &&
					typeof v.sprite === "string" &&
					(hasObjectForm === true || hasObjectForm === undefined)
				) {
					textures[k] = v.sprite;
				}
			}
		}
		views.set(rel, { textures, parent: doc.parent });
	}
	return views;
}

/** Parent target rels over known model docs for cycle and reachability. */
function parentOfModels(state: ScanState): Map<string, string | undefined> {
	const out = new Map<string, string | undefined>();
	for (const rel of state.modelRels) {
		const doc = state.docs.get(rel);
		if (doc === undefined || !isRecord(doc)) {
			continue;
		}
		out.set(rel, parentRelForValue(doc.parent));
	}
	return out;
}

/** Emit one PACK_REFERENCE_CYCLE finding per file in a parent cycle. */
function emitParentCycles(
	parentOf: Map<string, string | undefined>,
	state: ScanState,
): void {
	const known = new Map<string, string | undefined>();
	for (const [rel, target] of parentOf) {
		if (target !== undefined && parentOf.has(target)) {
			known.set(rel, target);
		} else {
			known.set(rel, undefined);
		}
	}
	for (const cycle of findParentCycles(known)) {
		const chain = cycle.join(" -> ");
		const members = [...new Set(cycle)];
		for (const rel of members) {
			push(
				state.findings,
				"PACK_REFERENCE_CYCLE",
				"error",
				`parent chain of "${rel}" forms a cycle: ${chain}.`,
				rel,
			);
			state.errorFiles.add(rel);
			state.cycleFiles.add(rel);
		}
	}
}

/** Model parent and textures references; missing targets stay distinct. */
function checkModelReferences(
	rel: string,
	context: ResourceContext,
	state: ScanState,
	views: Map<string, ModelDocView>,
	rules?: ModelRules,
): void {
	const doc = state.docs.get(rel);
	if (doc === undefined || !isRecord(doc)) {
		return;
	}
	const parent = doc.parent;
	if (parent !== undefined && !state.cycleFiles.has(rel)) {
		checkParentReference(rel, parent, context, state);
	}
	checkLegacyOverrideReferences(rel, doc, context, state, rules);
	const textures = doc.textures;
	if (textures === undefined) {
		return;
	}
	if (!isRecord(textures)) {
		push(
			state.findings,
			"PACK_BROKEN_REFERENCE",
			"error",
			`"${rel}" has a "textures" section that is not an object.`,
			rel,
		);
		state.errorFiles.add(rel);
		return;
	}
	const keys = Object.keys(textures).sort(compareBytes);
	for (const key of keys) {
		checkTextureReference(
			rel,
			`textures.${key}`,
			textures[key],
			context,
			state,
			views,
			rules,
		);
	}
}

/**
 * One unresolved minecraft reference, remembered by its computed rel path
 * so every referrer of the same target yields a single warning and a
 * single coverage skip. The first referrer lends the finding its path.
 */
function recordUnresolved(
	kind:
		| "parent"
		| "texture"
		| "item-model"
		| "blockstate"
		| "texture-variable-external"
		| "resource-file",
	field: string,
	value: string,
	target: string,
	rel: string,
	state: ScanState,
): void {
	if (!state.unresolved.has(target)) {
		state.unresolved.set(target, { kind, field, value, firstRel: rel });
	}
}

function checkParentReference(
	rel: string,
	value: unknown,
	context: ResourceContext,
	state: ScanState,
): void {
	if (typeof value !== "string" || value.trim() === "") {
		push(
			state.findings,
			"PACK_BROKEN_REFERENCE",
			"error",
			`"${rel}" has a "parent" reference that is not a usable resource location.`,
			rel,
		);
		state.errorFiles.add(rel);
		return;
	}
	if (value.toLowerCase().endsWith(".png")) {
		push(
			state.findings,
			"PACK_BROKEN_REFERENCE",
			"error",
			`"${rel}" points its parent at an image ("${value}"); parents must be models.`,
			rel,
		);
		state.errorFiles.add(rel);
		return;
	}
	const problems = referenceLocationProblems(value);
	if (problems.length > 0) {
		for (const finding of problems) {
			push(state.findings, finding.code, finding.level, finding.message, rel);
			state.errorFiles.add(rel);
		}
		return;
	}
	const target = resolveParentRel(value);
	const resolved = resolveModelReference(context, value);
	if (resolved.status === "resolved") {
		return;
	}
	const folded = findCaseVariant(context, "model", value);
	if (folded !== undefined) {
		push(
			state.findings,
			"PACK_CASE_MISMATCH",
			"error",
			`parent "${value}" in "${rel}" differs from "${folded.target}" by case only.`,
			rel,
		);
		state.errorFiles.add(rel);
		return;
	}
	if (resolved.status === "unresolved") {
		recordUnresolved("parent", "", value, target, rel, state);
		return;
	}
	push(
		state.findings,
		"PACK_MISSING_ASSET",
		"error",
		`parent "${value}" in "${rel}" has no model at "${target}".`,
		rel,
	);
	state.errorFiles.add(rel);
}

function checkTextureReference(
	rel: string,
	field: string,
	value: unknown,
	context: ResourceContext,
	state: ScanState,
	views: Map<string, ModelDocView>,
	rules?: ModelRules,
): void {
	const hasObjectForm = rules?.has("texturesObjectForm");
	if (
		isRecord(value) &&
		typeof value.sprite === "string" &&
		(hasObjectForm === true || hasObjectForm === undefined)
	) {
		if (hasObjectForm === undefined) {
			state.itemSkips.push({
				kind: "model-version-rules",
				reason: "feature-version-unknown",
				target: `${rel}#/${field.replace(/\./g, "/")}`,
				detail: "texturesObjectForm",
			});
		}
		value = value.sprite;
	}
	if (typeof value !== "string" || value.trim() === "") {
		push(
			state.findings,
			"PACK_BROKEN_REFERENCE",
			"error",
			`"${rel}" has a "${field}" reference that is not a usable resource location.`,
			rel,
		);
		state.errorFiles.add(rel);
		return;
	}
	// Texture variables resolve through the model's own definitions first,
	// then up the parent chain. A `#` value is never a raw resource
	// location, so it must not reach the location engine.
	if (value.startsWith("#")) {
		const variable = value.slice(1);
		if (variable === "") {
			push(
				state.findings,
				"PACK_BROKEN_REFERENCE",
				"error",
				`"${rel}" has a "${field}" reference ("${value}") that names no texture variable.`,
				rel,
			);
			state.errorFiles.add(rel);
			return;
		}
		const outcome = resolveTextureVariable(views, rel, variable);
		if (outcome.status === "cycle") {
			push(
				state.findings,
				"PACK_REFERENCE_CYCLE",
				"error",
				`"${field}" "${value}" in "${rel}" forms a texture variable cycle: ${outcome.chain.join(" -> ")}.`,
				rel,
			);
			state.errorFiles.add(rel);
			return;
		}
		if (outcome.status === "resolved") {
			checkTextureValue(rel, field, outcome.value, context, state);
			return;
		}
		if (outcome.status === "external") {
			// The bare exit rel would collide with the parent/model record
			// for the same target, so the variable value joins the dedup
			// key; the reported skip target stays the bare exit rel.
			recordUnresolved(
				"texture-variable-external",
				field,
				value,
				`${outcome.exitRel}\u0000${value}`,
				rel,
				state,
			);
			return;
		}
		state.unresolvedVariables.push({
			rel,
			field,
			variable,
			value,
		});
		return;
	}
	checkTextureValue(rel, field, value, context, state);
}

function checkTextureValue(
	rel: string,
	field: string,
	value: string,
	context: ResourceContext,
	state: ScanState,
): void {
	if (value.toLowerCase().endsWith(".json")) {
		push(
			state.findings,
			"PACK_BROKEN_REFERENCE",
			"error",
			`"${rel}" points "${field}" at a JSON document ("${value}"); textures must be images.`,
			rel,
		);
		state.errorFiles.add(rel);
		return;
	}
	const problems = referenceLocationProblems(value);
	if (problems.length > 0) {
		for (const finding of problems) {
			push(state.findings, finding.code, finding.level, finding.message, rel);
			state.errorFiles.add(rel);
		}
		return;
	}
	const target = resolveTextureRel(value);
	const resolved = resolveTextureReference(context, value);
	if (resolved.status === "resolved") {
		if (resolved.source === "current") {
			state.referencedTextures.add(target);
			state.atlasRefs.push({ modelRel: rel, field, value, target });
		}
		return;
	}
	const folded = findCaseVariant(context, "texture", value);
	if (folded !== undefined) {
		push(
			state.findings,
			"PACK_CASE_MISMATCH",
			"error",
			`"${field}" "${value}" in "${rel}" differs from "${folded.target}" by case only.`,
			rel,
		);
		state.errorFiles.add(rel);
		if (folded.source === "current") {
			state.referencedTextures.add(folded.target);
		}
		return;
	}
	if (resolved.status === "unresolved") {
		recordUnresolved("texture", field, value, target, rel, state);
		return;
	}
	const layers = state.atlasLayers;
	if (layers !== undefined) {
		const paletted = palettedSpriteStatusFor(value, {
			layers,
			packFormat: state.atlasPackFormat,
			hasVanilla: context.hasVanilla,
		});
		if (paletted.status === "generatable") {
			return;
		}
	}
	push(
		state.findings,
		"PACK_MISSING_TEXTURE",
		"error",
		`"${field}" "${value}" in "${rel}" has no texture at "${target}".`,
		rel,
	);
	state.errorFiles.add(rel);
}

/** Legacy overrides are only read by clients before item definitions. */
function checkLegacyOverrideReferences(
	rel: string,
	doc: Record<string, unknown>,
	context: ResourceContext,
	state: ScanState,
	rules?: ModelRules,
): void {
	const hasItemDefinitions = rules?.has("itemDefinitions");
	if (doc.overrides === undefined || hasItemDefinitions === true) {
		return;
	}
	const skip = (field: string, reason: string): void => {
		state.modelSkips.push({
			kind: "model-version-rules",
			reason,
			target: `${rel}#/${field}`,
			detail: "overrides",
		});
		push(
			state.findings,
			"PACK_COVERAGE_SKIPPED",
			"warning",
			`"${field}" in "${rel}" is not interpreted (${reason}); coverage recorded as skipped.`,
			rel,
		);
	};
	if (hasItemDefinitions === undefined) {
		skip("overrides", "feature-version-unknown");
		return;
	}
	if (!Array.isArray(doc.overrides)) {
		skip("overrides", "unexpected-shape");
		return;
	}
	for (const [index, entry] of doc.overrides.entries()) {
		const field = `overrides[${index}].model`;
		if (!isRecord(entry) || typeof entry.model !== "string") {
			skip(`overrides/${index}/model`, "unexpected-shape");
			continue;
		}
		checkModelRefValue(rel, field, entry.model, context, state, "item-model");
	}
}

/** Shared model reference check for blockstate and item entries. */
function checkModelRefValue(
	rel: string,
	fieldPath: string,
	value: unknown,
	context: ResourceContext,
	state: ScanState,
	kind: "blockstate" | "item-model",
): boolean {
	if (typeof value !== "string" || value.trim() === "") {
		push(
			state.findings,
			"PACK_BROKEN_REFERENCE",
			"error",
			`"${rel}" has a "${fieldPath}" reference that is not a usable resource location.`,
			rel,
		);
		state.errorFiles.add(rel);
		return false;
	}
	if (value.toLowerCase().endsWith(".png")) {
		push(
			state.findings,
			"PACK_BROKEN_REFERENCE",
			"error",
			`"${rel}" points "${fieldPath}" at an image ("${value}"); models must be JSON.`,
			rel,
		);
		state.errorFiles.add(rel);
		return false;
	}
	const problems = referenceLocationProblems(value);
	if (problems.length > 0) {
		for (const finding of problems) {
			push(state.findings, finding.code, finding.level, finding.message, rel);
			state.errorFiles.add(rel);
		}
		return false;
	}
	const target = resolveParentRel(value);
	const resolved = resolveModelReference(context, value);
	if (resolved.status === "resolved") {
		return true;
	}
	const folded = findCaseVariant(context, "model", value);
	if (folded !== undefined) {
		push(
			state.findings,
			"PACK_CASE_MISMATCH",
			"error",
			`model "${value}" at "${fieldPath}" in "${rel}" differs from "${folded.target}" by case only.`,
			rel,
		);
		state.errorFiles.add(rel);
		return false;
	}
	if (resolved.status === "unresolved") {
		recordUnresolved(kind, fieldPath, value, target, rel, state);
		return true;
	}
	push(
		state.findings,
		"PACK_BROKEN_REFERENCE",
		"error",
		`model "${value}" at "${fieldPath}" in "${rel}" has no model at "${target}".`,
		rel,
	);
	state.errorFiles.add(rel);
	return false;
}

/**
 * Blockstate references (`assets/<namespace>/blockstates/*.json`).
 * Every `variants` and `multipart` model entry names a model file through
 * the shared resolver; malformed shapes are PACK_BROKEN_REFERENCE. Format
 * checks run for every file, reachable or not; reachability only gates
 * atlas demand and orphan conclusions downstream.
 */
function checkBlockstateReferences(
	state: ScanState,
	context: ResourceContext,
): void {
	for (const rel of state.blockstateRels) {
		const doc = state.docs.get(rel);
		if (doc === undefined || !isRecord(doc)) {
			continue;
		}
		const { refs, broken } = collectBlockstateModelRefs(doc);
		for (const entry of broken) {
			const where = entry.fieldPath === "" ? "(root)" : `"${entry.fieldPath}"`;
			push(
				state.findings,
				"PACK_BROKEN_REFERENCE",
				"error",
				`"${rel}" has a broken blockstates entry at ${where}: ${entry.reason}.`,
				rel,
			);
			state.errorFiles.add(rel);
		}
		for (const ref of refs) {
			const ok = checkModelRefValue(
				rel,
				ref.fieldPath,
				ref.value,
				context,
				state,
				"blockstate",
			);
			if (typeof ref.value === "string" && ref.value.trim() !== "") {
				const target = modelRelForValue(ref.value);
				if (target !== undefined) {
					state.blockEntries.push(target);
				}
			}
			void ok;
		}
	}
}

function pushItemSkip(
	rel: string,
	kind: "item-model-node" | "item-model-special",
	reason: "unknown-node-type" | "renderer-fields-not-interpreted",
	fieldPath: string,
	rawType: string,
	state: ScanState,
): void {
	const detail =
		kind === "item-model-node"
			? `type "${rawType}" at "${fieldPath}" is not interpreted`
			: `renderer fields at "${fieldPath}" are not interpreted`;
	const key = `${kind}\u0000${reason}\u0000${rel}\u0000${detail}`;
	if (state.itemSkipKeys.has(key)) {
		return;
	}
	state.itemSkipKeys.add(key);
	state.itemSkips.push({ kind, reason, target: rel, detail });
	const message =
		kind === "item-model-node"
			? `item model node type "${rawType}" at "${fieldPath}" in "${rel}" is not interpreted; coverage recorded as skipped.`
			: `item model special at "${fieldPath}" in "${rel}" leaves renderer fields uninterpreted; coverage recorded as skipped.`;
	push(state.findings, "PACK_COVERAGE_SKIPPED", "warning", message, rel);
}

/**
 * Item model definition check, gated on the item-model-definitions fact
 * (since 46.0): below the gate, or with no determinable version, every
 * definition skips. Only `minecraft` (or missing) namespaces run vanilla
 * node semantics; foreign namespaces and unknown types become coverage
 * skips, never accusations. `special.base` names a model file through the
 * shared resolver; nested renderer fields stay uninterpreted with one
 * coverage skip each. A model node position holding a bare string is a
 * broken reference: the client decodes those positions with a dispatch
 * codec and cannot read a string as a node. The string still resolves as a
 * reference, so a missing target is reported in the same pass.
 */
function checkItemModelDefinitions(
	state: ScanState,
	context: ResourceContext,
	options: PackScanOptions | undefined,
	mcmetaDoc: unknown,
): void {
	const packFormat =
		options?.packFormat ?? resourcePackFormatFromMcmeta(mcmetaDoc);
	if (packFormat === undefined) {
		return;
	}
	if (
		resolveVersionedFact(ITEM_MODEL_DEFINITIONS_FACT, packFormat) === undefined
	) {
		return;
	}
	for (const rel of state.itemRels) {
		if (state.errorFiles.has(rel)) {
			continue;
		}
		const doc = state.docs.get(rel);
		if (doc === undefined || !isRecord(doc)) {
			continue;
		}
		const { refs, skips, broken } = collectItemModelRefs(doc.model);
		for (const skip of skips) {
			pushItemSkip(
				rel,
				skip.kind,
				skip.reason,
				skip.fieldPath,
				skip.rawType,
				state,
			);
		}
		for (const ref of refs) {
			if (state.errorFiles.has(rel)) {
				break;
			}
			if (typeof ref.value === "string" && ref.value.startsWith("#")) {
				continue;
			}
			const ok = checkModelRefValue(
				rel,
				ref.fieldPath,
				ref.value,
				context,
				state,
				"item-model",
			);
			if (typeof ref.value === "string" && ref.value.trim() !== "") {
				const target = modelRelForValue(ref.value);
				if (target !== undefined) {
					state.itemEntries.push(target);
				}
			}
			if (!ok && state.errorFiles.has(rel)) {
				break;
			}
		}
		for (const entry of broken) {
			push(
				state.findings,
				"PACK_BROKEN_REFERENCE",
				"error",
				`"${rel}" has a broken item model node at "${entry.fieldPath}": ${entry.reason}.`,
				rel,
			);
			state.errorFiles.add(rel);
		}
	}
}

/**
 * Equipment, particle, font, sound, post-effect and waypoint-style
 * references. The checkers report through a sink that feeds the same
 * finding, error and unresolved bookkeeping as every other reference
 * source.
 */
function checkResourceTypeReferences(
	rels: {
		equipmentRels: string[];
		particleRels: string[];
		fontRels: string[];
		soundRels: string[];
		postEffectRels: string[];
		waypointStyleRels: string[];
	},
	state: ScanState,
	context: ResourceContext,
	packFormat: string | undefined,
): void {
	const seenSkips = new Set<string>();
	const sink: ReferenceSink = {
		problem(code, message, rel) {
			push(state.findings, code, "error", message, rel);
			state.errorFiles.add(rel);
		},
		unresolved(entry) {
			recordUnresolved(
				entry.kind,
				entry.field,
				entry.value,
				entry.target,
				entry.rel,
				state,
			);
		},
		referencedTexture(rel) {
			state.referencedTextures.add(rel);
		},
		skip(skip) {
			const key = `${skip.kind}\u0000${skip.reason}\u0000${skip.target}\u0000${skip.detail ?? ""}`;
			if (seenSkips.has(key)) {
				return;
			}
			seenSkips.add(key);
			state.referenceSkips.push(skip);
			const detail = skip.detail === undefined ? "" : `: ${skip.detail}`;
			push(
				state.findings,
				"PACK_COVERAGE_SKIPPED",
				"warning",
				`resource reference at "${skip.target}" was not checked (${skip.reason}${detail}); coverage recorded as skipped.`,
				skip.target.split("#")[0] ?? skip.target,
			);
		},
	};
	const groups: Array<[string[], (input: ResourceReferenceInput) => void]> = [
		[rels.equipmentRels, checkEquipmentReferences],
		[rels.particleRels, checkParticleReferences],
		[rels.fontRels, checkFontReferences],
		[rels.soundRels, checkSoundReferences],
		[rels.postEffectRels, checkPostEffectReferences],
		[rels.waypointStyleRels, checkWaypointStyleReferences],
	];
	for (const [group, check] of groups) {
		for (const rel of group) {
			if (!state.docs.has(rel)) {
				continue;
			}
			check({ rel, doc: state.docs.get(rel), context, packFormat, sink });
		}
	}
}

/** Entry reachability over parent edges for atlas demand. */
function computeReachability(
	parentOf: Map<string, string | undefined>,
	state: ScanState,
): Map<string, ModelUsage> {
	return computeModelReachability(
		parentOf,
		state.blockEntries,
		state.itemEntries,
	);
}

/**
 * Atlas verdicts over texture references that resolved to real files.
 * Missing files already carry PACK_MISSING_TEXTURE and never reach this
 * pass, so the two §53 errors stay mutually exclusive. The candidate
 * atlases and the version gate both come from the items/split facts: a
 * blockstate-reached model uses the blocks atlas, an item-only model may
 * use either atlas as long as all its textures share one, and unreachable
 * models get no verdict. Below the split, or with no determinable version,
 * every verdict skips. Model
 * texture references resolve onto atlas sprite ids (the resource location
 * without its trailing `.png`), never onto same-named PNG paths. Atlas
 * definitions merge every visible layer in load order (vanilla, reversed
 * dependencies, current pack); without the vanilla tree the merged atlas
 * is unknowable, so every query skips instead of accusing. An undefined
 * or partially understood atlas answers `unknown` and records one
 * PACK_COVERAGE_SKIPPED warning plus one coverage skip each, and
 * PACK_TEXTURE_NOT_IN_ATLAS only fires on a complete atlas with a
 * confirmed miss. A defective texture file never drags a second code
 * along.
 */
async function checkAtlasCoverage(
	state: ScanState,
	context: ResourceContext,
	options: PackScanOptions | undefined,
	mcmetaDoc: unknown,
	reachability: Map<string, ModelUsage>,
): Promise<PackCoverageSkip[]> {
	const packFormat =
		options?.packFormat ?? resourcePackFormatFromMcmeta(mcmetaDoc);
	if (packFormat === undefined) {
		// Version skips reuse the undetermined warning, never a second one.
		if (state.atlasRefs.length === 0) {
			return [];
		}
		return [
			{
				kind: "version",
				reason: "version-undetermined",
				target: "atlas",
			},
		];
	}
	const itemsAtlas = resolveVersionedFact(ITEMS_ATLAS_FACT, packFormat);
	const placement = resolveVersionedFact(ITEM_ATLAS_PLACEMENT_FACT, packFormat);
	if (itemsAtlas === undefined || placement === undefined) {
		return [];
	}
	if (placement.itemSameAtlas !== true) {
		return [];
	}
	const layers =
		state.atlasLayers ?? (await collectAtlasLayers(state, context, options));
	const parsed = parseAtlasLayers(layers, {
		packFormat,
		hasVanilla: context.hasVanilla,
	});
	const skipped: PackCoverageSkip[] = [];
	const seen = new Set<string>();
	const pushSkip = (
		kind: string,
		reason: string,
		target: string,
		path: string | undefined,
		message: string,
		detail?: string | undefined,
	): void => {
		const key = `${kind}${reason}${target}${detail ?? ""}`;
		if (seen.has(key)) {
			return;
		}
		seen.add(key);
		if (detail === undefined) {
			skipped.push({ kind, reason, target });
		} else {
			skipped.push({ kind, reason, target, detail });
		}
		push(state.findings, "PACK_COVERAGE_SKIPPED", "warning", message, path);
	};
	const skipKey = (skip: AtlasSkip): string =>
		`${skip.kind}${skip.reason}${skip.target}${skip.detail ?? ""}`;
	for (const skip of parsed.skips) {
		if (seen.has(skipKey(skip))) {
			continue;
		}
		seen.add(skipKey(skip));
		if (skip.detail === undefined) {
			skipped.push({
				kind: skip.kind,
				reason: skip.reason,
				target: skip.target,
			});
		} else {
			skipped.push({
				kind: skip.kind,
				reason: skip.reason,
				target: skip.target,
				detail: skip.detail,
			});
		}
		push(
			state.findings,
			"PACK_COVERAGE_SKIPPED",
			"warning",
			`atlas "${skip.atlas}" from "${skip.target}" is incomplete (${skip.reason}${skip.detail === undefined ? "" : `: ${skip.detail}`}); coverage recorded as skipped.`,
			skip.target,
		);
	}
	const refsByModel = new Map<
		string,
		Array<{ ref: (typeof state.atlasRefs)[number]; sprite: string }>
	>();
	for (const ref of state.atlasRefs) {
		if (state.errorFiles.has(ref.target)) {
			continue;
		}
		const sprite = spriteIdForTextureValue(ref.value);
		if (sprite === undefined) {
			continue;
		}
		// A particle texture may come from a different atlas than the model's
		// other textures; vanilla ships block models whose particle sprite lives
		// in the item atlas, so no atlas verdict is possible for this field.
		if (ref.field === "textures.particle") {
			continue;
		}
		const entry = { ref, sprite };
		const group = refsByModel.get(ref.modelRel);
		if (group === undefined) {
			refsByModel.set(ref.modelRel, [entry]);
		} else {
			group.push(entry);
		}
	}
	for (const [modelRel, entries] of refsByModel) {
		// Atlas demand follows entry reachability, never the models/ path:
		// unreachable models carry no atlas verdict at all.
		const candidates = atlasCandidatesForUsage(reachability.get(modelRel), {
			itemAtlas: itemsAtlas.atlas,
			blockAtlas: placement.blockAtlas,
		});
		if (candidates.length === 0) {
			continue;
		}
		if (!context.hasVanilla) {
			// Without the vanilla tree the merged atlas is unknowable:
			// vanilla sources could add or remove any sprite, so every
			// query skips instead of accusing.
			const atlas = candidates[0];
			const rules = parsed.atlases.get(atlas);
			const definition =
				rules === undefined || rules.definitionFiles.length === 0
					? undefined
					: rules.definitionFiles[0];
			for (const { sprite } of entries) {
				pushSkip(
					"atlas-source",
					"vanilla-not-provided",
					definition ?? atlas,
					modelRel,
					`atlas "${atlas}" for sprite "${sprite}" in "${modelRel}" cannot be completed without the vanilla resource tree; coverage recorded as skipped.`,
					`sprite "${sprite}" needs the vanilla atlas sources`,
				);
			}
			continue;
		}
		const evaluated = candidates.map((atlas) => {
			const diagnoses = entries.map(({ ref, sprite }) => ({
				ref,
				sprite,
				diagnosis: atlasCoverageDetail(parsed, atlas, sprite),
			}));
			return {
				atlas,
				diagnoses,
				hasDefinitions: diagnoses[0]?.diagnosis.hasDefinitions === true,
				misses: diagnoses.filter(
					(entry) => entry.diagnosis.status === "not-covered",
				).length,
			};
		});
		const available = evaluated.filter((candidate) => candidate.hasDefinitions);
		if (available.length === 0) {
			const atlas = candidates[0];
			for (const { sprite } of entries) {
				pushSkip(
					"atlas-source",
					"missing-atlas-definition",
					atlas,
					modelRel,
					`atlas "${atlas}" for sprite "${sprite}" in "${modelRel}" has no definition in any visible layer; coverage recorded as skipped.`,
					`sprite "${sprite}" has no atlas definition`,
				);
			}
			continue;
		}
		if (available.some((candidate) => candidate.misses === 0)) {
			continue;
		}
		// A candidate with only covered and unknown sprites cannot accuse;
		// its gaps already carry parse skips, so the group ends here.
		const unresolved = available.find((candidate) =>
			candidate.diagnoses.every(
				(entry) => entry.diagnosis.status !== "not-covered",
			),
		);
		if (unresolved !== undefined) {
			for (const { sprite, diagnosis } of unresolved.diagnoses) {
				if (diagnosis.status !== "unknown") {
					continue;
				}
				if (!diagnosis.hasDefinitions) {
					pushSkip(
						"atlas-source",
						"missing-atlas-definition",
						unresolved.atlas,
						modelRel,
						`atlas "${unresolved.atlas}" for sprite "${sprite}" in "${modelRel}" has no definition in any visible layer; coverage recorded as skipped.`,
						`sprite "${sprite}" has no atlas definition`,
					);
				}
			}
			continue;
		}
		// Every available candidate misses at least one sprite: prefer the
		// closest one, keeping candidate order on ties (items before blocks).
		const chosen = available.reduce((best, candidate) =>
			candidate.misses < best.misses ? candidate : best,
		);
		const suffix =
			candidates.length > 1
				? " An item model needs all its textures in one atlas."
				: "";
		for (const { ref, sprite, diagnosis } of chosen.diagnoses) {
			if (diagnosis.status !== "not-covered") {
				continue;
			}
			push(
				state.findings,
				"PACK_TEXTURE_NOT_IN_ATLAS",
				"error",
				`"${ref.field}" "${ref.value}" in "${modelRel}" resolves to "${ref.target}" (sprite "${sprite}") which is not stitched into the "${chosen.atlas}" atlas.${suffix}`,
				modelRel,
			);
			state.errorFiles.add(modelRel);
		}
	}
	return skipped;
}

/**
 * Ordered atlas inputs in load order: the vanilla layer first, then
 * dependencies from the lowest priority up, then the current pack. Depot
 * and vanilla atlas documents are read off disk through their layer roots;
 * an unreadable or unparseable depot document marks its atlas incomplete
 * instead of failing the scan.
 */
async function collectAtlasLayers(
	state: ScanState,
	context: ResourceContext,
	options: PackScanOptions | undefined,
): Promise<AtlasLayerInput[]> {
	const layers: AtlasLayerInput[] = [];
	const dependencyPaths = options?.dependencyPaths ?? [];
	if (context.vanilla !== undefined && options?.vanillaPath !== undefined) {
		layers.push({
			docs: await readLayerAtlasDocs(options.vanillaPath, context.vanilla),
			files: context.vanilla.files,
		});
	}
	for (let index = context.dependencies.length - 1; index >= 0; index -= 1) {
		const layerIndex = context.dependencies[index] as LayerIndex;
		layers.push({
			docs: await readLayerAtlasDocs(
				dependencyPaths[index] as string,
				layerIndex,
			),
			files: layerIndex.files,
		});
	}
	const currentDocs = new Map<string, unknown>();
	for (const [rel, doc] of state.docs) {
		if (atlasNameOf(rel) !== undefined) {
			currentDocs.set(rel, doc);
		}
	}
	layers.push({ docs: currentDocs, files: context.current.files });
	return layers;
}

async function readLayerAtlasDocs(
	root: string,
	index: LayerIndex,
): Promise<Map<string, unknown>> {
	const docs = new Map<string, unknown>();
	const rels = [...index.files].sort(compareBytes);
	for (const rel of rels) {
		if (atlasNameOf(rel) === undefined) {
			continue;
		}
		try {
			const bytes = await readFile(`${root}/${rel}`);
			const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
			docs.set(rel, JSON.parse(text) as unknown);
		} catch {
			// Unreadable or unparseable depot documents stay in the map as
			// unusable so the atlas they name still reads incomplete.
			docs.set(rel, undefined);
		}
	}
	return docs;
}

/**
 * Scan one pack root. Findings sort by relative-path bytes, then the fixed
 * per-file check order, then message; reruns over the same tree are
 * byte-identical and the input tree is never written.
 */
export async function scanPack(
	packRoot: string,
	options?: PackScanOptions,
): Promise<PackReport> {
	const baseRels = await collectPackFiles(packRoot);
	const rootDirectories = await collectRootDirectories(packRoot);
	const dependencyPaths = options?.dependencyPaths ?? [];
	const dependencies: LayerIndex[] = [];
	for (const dependency of dependencyPaths) {
		dependencies.push(await buildLayerIndex(dependency));
	}
	const vanilla =
		options?.vanillaPath === undefined
			? undefined
			: await buildLayerIndex(options.vanillaPath);
	const state: ScanState = {
		findings: [],
		docs: new Map(),
		dims: new Map(),
		errorFiles: new Set(),
		referencedTextures: new Set(),
		modelRels: [],
		itemRels: [],
		blockstateRels: [],
		cycleFiles: new Set(),
		itemSkips: [],
		itemSkipKeys: new Set(),
		blockEntries: [],
		itemEntries: [],
		atlasRefs: [],
		unresolvedVariables: [],
		unresolved: new Map(),
		modelTexts: new Map(),
		blockstateTexts: new Map(),
		modelSkips: [],
		referenceSkips: [],
	};
	const equipmentRels: string[] = [];
	const particleRels: string[] = [];
	const fontRels: string[] = [];
	const soundRels: string[] = [];
	const postEffectRels: string[] = [];
	const waypointStyleRels: string[] = [];
	// The root pack.mcmeta parses for INVALID_JSON and, with no version
	// flag, lends its resolved resource-pack format (max_format, then
	// min_format, then legacy pack_format) as the scan target. The file is
	// only read, never written; an unusable value keeps the version
	// undetermined with no default applied.
	let mcmetaDoc: unknown;
	let mcmetaParsed = false;
	if (baseRels.includes("pack.mcmeta")) {
		try {
			const bytes = new Uint8Array(await readFile(`${packRoot}/pack.mcmeta`));
			const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
			mcmetaDoc = JSON.parse(text) as unknown;
			mcmetaParsed = true;
		} catch {
			push(
				state.findings,
				"PACK_INVALID_JSON",
				"error",
				`"pack.mcmeta" is not valid JSON.`,
				"pack.mcmeta",
			);
			state.errorFiles.add("pack.mcmeta");
		}
		await checkDiskName("pack.mcmeta", state);
	}
	let effectiveTarget = options?.target ?? "default (engine defaults)";
	let effectivePackFormat = options?.packFormat;
	if (effectivePackFormat === undefined) {
		const fromMcmeta = resourcePackFormatFromMcmeta(mcmetaDoc);
		if (fromMcmeta !== undefined) {
			effectivePackFormat = fromMcmeta;
			effectiveTarget = `pack.mcmeta resource-pack ${fromMcmeta}`;
		} else {
			push(
				state.findings,
				"PACK_VERSION_UNDETERMINED",
				"warning",
				VERSION_UNDETERMINED_MESSAGE,
				undefined,
			);
		}
	}
	// Effective overlays are merged over the base pack before any file is
	// read, so every check sees the content the game would load for the
	// target. A shadowed base file is not read at all.
	const overlayDirectories = overlayDirectoriesForTarget(
		mcmetaDoc,
		effectivePackFormat,
		rootDirectories,
	);
	const { rels, sources } = await collectEffectivePackTree(
		packRoot,
		baseRels,
		overlayDirectories,
	);
	const context = createResourceContext(
		layerIndexFromRels(rels),
		dependencies,
		vanilla,
	);
	for (const rel of rels) {
		if (rel === "pack.mcmeta") {
			continue;
		}
		if (isUninterpretedDirectoryFile(rel)) {
			continue;
		}
		let bytes: Uint8Array;
		try {
			bytes = new Uint8Array(
				await readFile(sources.get(rel) ?? `${packRoot}/${rel}`),
			);
		} catch {
			throw new McAssetError(
				"FILESYSTEM_ERROR",
				`Cannot read pack file: ${rel}.`,
				{ path: rel },
			);
		}
		await checkSingleFile(rel, bytes, state);
		const lowRel = rel.toLowerCase();
		if (
			rel.startsWith("assets/") &&
			lowRel.endsWith(".json") &&
			lowRel.includes("/models/")
		) {
			state.modelRels.push(rel);
		}
		const split = splitNamespace(rel);
		if (
			split?.rest.toLowerCase().startsWith("items/") &&
			lowRel.endsWith(".json")
		) {
			state.itemRels.push(rel);
		}
		if (
			split?.rest.toLowerCase().startsWith("blockstates/") &&
			lowRel.endsWith(".json")
		) {
			state.blockstateRels.push(rel);
		}
		const restLower = split?.rest.toLowerCase();
		if (restLower !== undefined && lowRel.endsWith(".json")) {
			if (restLower.startsWith("equipment/")) {
				equipmentRels.push(rel);
			} else if (restLower.startsWith("particles/")) {
				particleRels.push(rel);
			} else if (restLower.startsWith("font/")) {
				fontRels.push(rel);
			} else if (restLower.startsWith("post_effect/")) {
				postEffectRels.push(rel);
			} else if (restLower.startsWith("waypoint_style/")) {
				waypointStyleRels.push(rel);
			} else if (restLower === "sounds.json") {
				soundRels.push(rel);
			}
		}
	}
	for (const rel of rels) {
		checkAnimationSheet(rel, state);
		checkGuiScalingBorder(rel, state);
	}
	// Only a pack.mcmeta that parsed reaches the structure check; an absent
	// or broken one keeps its own findings and says nothing about ranges,
	// overlays, or a missing description it never got to read.
	const mcmetaCheck: PackMcmetaCheckResult = mcmetaParsed
		? checkPackMcmeta({
				doc: mcmetaDoc,
				packFormat: effectivePackFormat,
				rootDirectories,
			})
		: { findings: [], skipped: [] };
	for (const finding of mcmetaCheck.findings) {
		push(
			state.findings,
			finding.code,
			finding.level,
			finding.message,
			"pack.mcmeta",
		);
		if (finding.level === "error") {
			state.errorFiles.add("pack.mcmeta");
		}
	}
	const modelRules = resolveModelRules(effectivePackFormat);
	// Equipment definitions sat under models/ for one release; they are
	// not models, so they leave the model checks where that applies.
	state.modelRels = state.modelRels.filter((rel) => {
		if (!isLegacyEquipmentLocation(rel, effectivePackFormat)) {
			return true;
		}
		equipmentRels.push(rel);
		return false;
	});

	const atlasLayers = await collectAtlasLayers(state, context, options);
	state.atlasLayers = atlasLayers;
	state.atlasPackFormat = effectivePackFormat;

	const views = modelDocViews(state, modelRules);
	const parentOf = parentOfModels(state);
	emitParentCycles(parentOf, state);
	for (const rel of state.modelRels) {
		checkModelReferences(rel, context, state, views, modelRules);
	}
	for (const rel of state.modelRels) {
		const doc = state.docs.get(rel);
		if (!isRecord(doc)) {
			continue;
		}
		const rawText = state.modelTexts.get(rel);
		if (rawText === undefined) {
			continue;
		}
		const rawBytes = encoder.encode(rawText).length;
		if (rawBytes > MODEL_LIMITS.maxFileBytes) {
			state.modelSkips.push({
				kind: "model-limits",
				reason: "file-size-limit",
				target: rel,
			});
			continue;
		}
		let jsonDoc: JsonNode;
		try {
			jsonDoc = parseJsonDocument(rawText);
		} catch (err) {
			if (
				err instanceof McAssetError &&
				err.code === "RESOURCE_LIMIT_EXCEEDED"
			) {
				state.modelSkips.push({
					kind: "model-limits",
					reason: "resource-limit-exceeded",
					target: rel,
				});
				continue;
			}
			push(
				state.findings,
				"MODEL_SUSPICIOUS_VALUE",
				"warning",
				`"${rel}" failed strict JSON parsing: ${err instanceof Error ? err.message : String(err)}.`,
				rel,
			);
			state.modelSkips.push({
				kind: "model-structure",
				reason: "strict-parse-failed",
				target: rel,
			});
			continue;
		}

		try {
			const structResult = validateModelStructure(jsonDoc, modelRules, rel);
			for (const finding of structResult.findings) {
				const { code, level, message } = finding;

				const pointerSuffix =
					finding.pointer !== "" ? ` (at ${finding.pointer})` : "";
				push(state.findings, code, level, `${message}${pointerSuffix}`, rel);
				if (level === "error") {
					state.errorFiles.add(rel);
				}
			}
			for (const skip of structResult.skipped) {
				state.modelSkips.push({
					kind: skip.kind,
					reason: skip.reason,
					target: skip.target,
					...(skip.detail === undefined ? {} : { detail: skip.detail }),
				});
			}
		} catch (err) {
			if (
				err instanceof McAssetError &&
				err.code === "RESOURCE_LIMIT_EXCEEDED"
			) {
				state.modelSkips.push({
					kind: "model-limits",
					reason: "resource-limit-exceeded",
					target: rel,
				});
			} else {
				throw err;
			}
		}
	}
	checkBlockstateReferences(state, context);
	for (const rel of state.blockstateRels) {
		const doc = state.docs.get(rel);
		if (!isRecord(doc)) {
			continue;
		}
		const rawText = state.blockstateTexts.get(rel);
		if (rawText === undefined) {
			continue;
		}
		let jsonDoc: JsonNode;
		try {
			jsonDoc = parseJsonDocument(rawText);
		} catch {
			state.modelSkips.push({
				kind: "model-structure",
				reason: "strict-parse-failed",
				target: rel,
			});
			continue;
		}
		const bsResult = validateBlockstateStructure(jsonDoc, modelRules, rel);
		for (const finding of bsResult.findings) {
			const pointerSuffix =
				finding.pointer !== "" ? ` (at ${finding.pointer})` : "";
			push(
				state.findings,
				finding.code,
				finding.level,
				`${finding.message}${pointerSuffix}`,
				rel,
			);
			if (finding.level === "error") {
				state.errorFiles.add(rel);
			}
		}
		for (const skip of bsResult.skipped) {
			state.modelSkips.push({
				kind: skip.kind,
				reason: skip.reason,
				target: skip.target,
				...(skip.detail === undefined ? {} : { detail: skip.detail }),
			});
		}
	}
	checkItemModelDefinitions(state, context, options, mcmetaDoc);
	checkResourceTypeReferences(
		{
			equipmentRels,
			particleRels,
			fontRels,
			soundRels,
			postEffectRels,
			waypointStyleRels,
		},
		state,
		context,
		effectivePackFormat,
	);
	// Vanilla blockstate/item definitions can reach models that the current
	// pack overwrites; those references count as final-model usage even
	// though the vanilla tree is not part of the current pack's docs.
	if (context.vanilla !== undefined && options?.vanillaPath !== undefined) {
		const vanillaRoot = options.vanillaPath;
		const vanillaRels = [...context.vanilla.files].sort(compareBytes);
		for (const rel of vanillaRels) {
			const low = rel.toLowerCase();
			const isBlockstate =
				low.includes("/blockstates/") && low.endsWith(".json");
			const isItem = low.includes("/items/") && low.endsWith(".json");
			if (!isBlockstate && !isItem) {
				continue;
			}
			let doc: unknown;
			try {
				const bytes = new Uint8Array(await readFile(`${vanillaRoot}/${rel}`));
				const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
				doc = JSON.parse(text) as unknown;
			} catch {
				continue;
			}
			if (!isRecord(doc)) {
				continue;
			}
			if (isBlockstate) {
				const { refs } = collectBlockstateModelRefs(doc);
				for (const ref of refs) {
					if (typeof ref.value === "string" && ref.value.trim() !== "") {
						const target = modelRelForValue(ref.value);
						if (target !== undefined) {
							state.blockEntries.push(target);
						}
					}
				}
			}
			if (isItem) {
				const { refs } = collectItemModelRefs(
					(doc as Record<string, unknown>).model,
				);
				for (const ref of refs) {
					if (typeof ref.value === "string" && ref.value.trim() !== "") {
						const target = modelRelForValue(ref.value);
						if (target !== undefined) {
							state.itemEntries.push(target);
						}
					}
				}
			}
		}
	}
	const reachability = computeReachability(parentOf, state);

	// Deferred unresolved texture variables: classify each holder after the
	// entry graph and parent graph are known, then let the shared decision
	// map the context onto a code and level. Only models that are direct
	// entry targets count as final; reachability along parent chains is
	// retained for atlas demand and must not promote a parent to final.
	const directEntries = new Set<string>([
		...state.blockEntries,
		...state.itemEntries,
	]);
	const pendingVariables = [...state.unresolvedVariables].sort(
		(a, b) =>
			compareBytes(a.rel, b.rel) || compareBytes(a.variable, b.variable),
	);
	for (const pending of pendingVariables) {
		let context: UnresolvedVariableContext;
		if (directEntries.has(pending.rel)) {
			context = { kind: "final" };
		} else {
			// entryChains: direct entry models whose parent chain passes through M.
			const entryChains: string[] = [];
			for (const entry of directEntries) {
				let current: string | undefined = entry;
				const seen = new Set<string>();
				let passesThrough = false;
				while (current !== undefined && !seen.has(current)) {
					seen.add(current);
					if (current === pending.rel) {
						passesThrough = true;
						break;
					}
					const parent = parentOf.get(current);
					if (parent === undefined || !parentOf.has(parent)) {
						break;
					}
					current = parent;
				}
				if (passesThrough) {
					entryChains.push(entry);
				}
			}
			if (entryChains.length > 0) {
				let allResolve = true;
				let firstProvider: string | undefined;
				for (const entry of entryChains) {
					// walk entry's chain (entry + ancestors) to last readable model
					const chain: string[] = [];
					let current: string | undefined = entry;
					const seen = new Set<string>();
					while (current !== undefined && !seen.has(current)) {
						seen.add(current);
						chain.push(current);
						const parent = parentOf.get(current);
						if (parent === undefined || !parentOf.has(parent)) {
							break;
						}
						current = parent;
					}
					let provides = false;
					for (const model of chain) {
						const doc = views.get(model);
						if (
							doc !== undefined &&
							Object.hasOwn(doc.textures, pending.variable)
						) {
							provides = true;
							if (firstProvider === undefined) {
								firstProvider = model;
							}
							break;
						}
					}
					if (!provides) {
						allResolve = false;
						break;
					}
				}
				if (allResolve) {
					context = {
						kind: "template",
						providerRel: firstProvider ?? (entryChains[0] as string),
					};
				} else {
					context = { kind: "final" };
				}
			} else {
				let providerRel: string | undefined;
				const candidates = [...views.keys()].sort(compareBytes);
				for (const candidate of candidates) {
					if (candidate === pending.rel) {
						continue;
					}
					let current: string | undefined = candidate;
					const seen = new Set<string>();
					let isDescendant = false;
					while (current !== undefined && !seen.has(current)) {
						seen.add(current);
						const parent = parentOf.get(current);
						if (parent === pending.rel) {
							isDescendant = true;
							break;
						}
						if (parent === undefined || !parentOf.has(parent)) {
							break;
						}
						current = parent;
					}
					if (!isDescendant) {
						continue;
					}
					const doc = views.get(candidate);
					if (
						doc !== undefined &&
						Object.hasOwn(doc.textures, pending.variable)
					) {
						providerRel = candidate;
						break;
					}
				}
				if (providerRel !== undefined) {
					context = { kind: "template", providerRel };
				} else {
					context = { kind: "unknown" };
				}
			}
		}
		const verdict = decideUnresolvedVariable(pending.variable, context);
		if (verdict === undefined) {
			continue;
		}
		const message =
			verdict.code === "PACK_BROKEN_REFERENCE"
				? `"${pending.field}" "${pending.value}" in "${pending.rel}" refers to undefined texture variable "#${pending.variable}".`
				: `"${pending.field}" "${pending.value}" in "${pending.rel}" refers to unresolved texture variable "#${pending.variable}" (no child model provides it).`;
		push(state.findings, verdict.code, verdict.level, message, pending.rel);
		if (verdict.level === "error") {
			state.errorFiles.add(pending.rel);
		}
	}

	const atlasSkips = await checkAtlasCoverage(
		state,
		context,
		options,
		mcmetaDoc,
		reachability,
	);
	// Orphan is warning-only over lowercase-.png textures that decoded
	// cleanly, and it skips files that already carry an error, so one
	// defect never drags a second code along.
	for (const rel of rels) {
		if (!rel.startsWith("assets/")) {
			continue;
		}
		if (extensionOf(basenameOf(rel)) !== "png") {
			continue;
		}
		const split = splitNamespace(rel);
		if (split === undefined || !split.rest.startsWith("textures/")) {
			continue;
		}
		if (!state.dims.has(rel) || state.errorFiles.has(rel)) {
			continue;
		}
		if (state.referencedTextures.has(rel)) {
			continue;
		}
		if (context.vanilla?.files.has(rel)) {
			continue;
		}
		push(
			state.findings,
			"PACK_ORPHAN_TEXTURE",
			"warning",
			`"${rel}" is not referenced by any covered reference source; uncovered sources (renderer fields and other uninterpreted ranges) may still use it, so this is not a deletion signal.`,
			rel,
		);
	}
	// Unresolved externals: one warning per distinct target, lending the
	// first referrer's path, plus one coverage skip each. The skip target
	// is the canonical rel path (the dedup key), never the first
	// referrer's raw spelling, so `item/sword` and `minecraft:item/sword`
	// collapse into one skip for the same file. Warnings never fail the
	// verdict; the coverage status carries the partial signal. Skips sort
	// by (kind, target bytes, reason), so reruns stay byte-identical
	// across every skip source.
	const pending = [...state.unresolved.entries()].sort((a, b) =>
		compareBytes(a[0], b[0]),
	);
	const skipped: PackCoverageSkip[] = [
		...atlasSkips,
		...mcmetaCheck.skipped,
		...state.itemSkips,
		...state.modelSkips,
		...state.referenceSkips,
	];
	// Resource types the scan does not read must not pass as complete:
	// one skip and one warning per unread type, naming the type, like
	// every other coverage skip.
	for (const unread of findUninterpretedResources(rels)) {
		skipped.push({
			kind: "uninterpreted-resource",
			reason: `resource-type-not-interpreted: ${unread.kind}`,
			target: unread.target,
		});
		push(
			state.findings,
			"PACK_COVERAGE_SKIPPED",
			"warning",
			`resource type "${unread.kind}" at "${unread.target}" is not interpreted; its references were not checked; coverage recorded as skipped.`,
			unread.target,
		);
	}
	for (const [target, entry] of pending) {
		if (entry.kind === "texture-variable-external") {
			const cut = target.indexOf(String.fromCharCode(0));
			const exitRel = cut < 0 ? target : target.slice(0, cut);
			const diagnosis = diagnoseTextureVariableExternal(
				entry.field,
				entry.value,
				entry.firstRel,
				exitRel,
			);
			skipped.push({
				kind: "external-reference",
				reason: diagnosis.reason,
				target: diagnosis.target,
			});
			push(
				state.findings,
				"PACK_UNRESOLVED_EXTERNAL",
				"warning",
				diagnosis.message,
				entry.firstRel,
			);
			continue;
		}
		skipped.push({
			kind: "external-reference",
			reason: "vanilla-not-provided",
			target,
		});
		const withField = entry.field === "" ? "" : ` at "${entry.field}"`;
		const message =
			entry.kind === "parent"
				? `parent "${entry.value}" in "${entry.firstRel}" cannot be resolved without the vanilla resource tree; skipped as an external reference.`
				: entry.kind === "texture"
					? `"${entry.field}" "${entry.value}" in "${entry.firstRel}" cannot be resolved without the vanilla resource tree; skipped as an external reference.`
					: entry.kind === "resource-file"
						? `"${entry.field}" "${entry.value}" in "${entry.firstRel}" cannot be resolved without the vanilla resource tree; skipped as an external reference.`
						: `model "${entry.value}"${withField} in "${entry.firstRel}" cannot be resolved without the vanilla resource tree; skipped as an external reference.`;
		push(
			state.findings,
			"PACK_UNRESOLVED_EXTERNAL",
			"warning",
			message,
			entry.firstRel,
		);
	}
	const coverage: PackCoverage = {
		status: skipped.length === 0 ? "complete" : "partial",
		skipped: skipped.sort((a, b) => {
			const byKind = compareBytes(a.kind, b.kind);
			if (byKind !== 0) {
				return byKind;
			}
			const byTarget = compareBytes(a.target, b.target);
			if (byTarget !== 0) {
				return byTarget;
			}
			return compareBytes(a.reason, b.reason);
		}),
	};
	const findings = [...state.findings].sort((a, b) => {
		const pa = a.path ?? "";
		const pb = b.path ?? "";
		const byPath = compareBytes(pa, pb);
		if (byPath !== 0) {
			return byPath;
		}
		const byCheck = orderOf(a.code) - orderOf(b.code);
		if (byCheck !== 0) {
			return byCheck;
		}
		return compareBytes(a.message, b.message);
	});
	const verdict = findings.some((finding) => finding.level === "error")
		? "fail"
		: "pass";
	return {
		command: "validate-pack",
		path: packRoot,
		target: effectiveTarget,
		verdict,
		findings,
		coverage,
	};
}
