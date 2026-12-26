/**
 * Standardized resource-pack manifest (`manifest.json`): the delivery
 * contract a downstream consumer reads to import a packaged pack. It names
 * the zip that was written, the SHA-1 of that zip's exact bytes, the pack
 * format `pack.mcmeta` declares, and the asset summary the codegen symbol
 * extractor already knows how to produce, so the manifest and the zip can
 * never disagree: both are derived from the same bytes in the same call.
 *
 * Everything here is pure. The same zip bytes and the same files always
 * produce the same manifest text, so a repackaged pack is byte-identical.
 */

import { createHash } from "node:crypto";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { classifyAssetPath, extractAssetSymbols } from "../codegen/extract.ts";
import type { PackAssetFile } from "../codegen/types.ts";
import { McAssetError } from "../core/errors.ts";
import { isJsonObject, isRelativeProjectPath } from "./document.ts";
import { compareCodeUnits } from "./skeleton.ts";
import {
	PACK_NAMESPACE_PATTERN,
	PACK_ROOT_METADATA_FILE_NAME,
} from "./types.ts";

/** Manifest schema version this module writes and accepts. */
export const PACK_MANIFEST_SCHEMA_VERSION = 1;

/** Fixed manifest file name, written beside the packaged zip by default. */
export const PACK_MANIFEST_FILE_NAME = "manifest.json";

/** Lowercase hexadecimal SHA-1 of the packaged zip: 40 characters. */
const SHA1_HEX_PATTERN = /^[0-9a-f]{40}$/;

/** Dotted pack format as `pack.mcmeta` may spell it: `N` or `N.M`. */
const PACK_FORMAT_TEXT_PATTERN = /^\d+(\.\d+)?$/;

/** An `assets/<namespace>/…` entry, whatever the asset type below it. */
const ASSET_NAMESPACE_PATH = /^assets\/([^/]+)\//;

/** Byte order mark some editors leave at the head of pack JSON. */
const BYTE_ORDER_MARK = 0xfeff;

/** The closed field set of one manifest; any other key is refused. */
const PACK_MANIFEST_FIELDS: ReadonlySet<string> = new Set([
	"schemaVersion",
	"zipPath",
	"zipAbsolutePath",
	"sha1",
	"sizeBytes",
	"fileCount",
	"packFormat",
	"namespaces",
	"assets",
]);

/** The closed field set of the asset summary. */
const PACK_MANIFEST_ASSET_FIELDS: ReadonlySet<string> = new Set([
	"totalFiles",
	"customModelData",
	"itemModels",
	"bitmapFonts",
	"soundEvents",
]);

/** The closed field set of a declared pack format range. */
const PACK_FORMAT_RANGE_FIELDS: ReadonlySet<string> = new Set(["min", "max"]);

/** A declared pack format range: the major formats a pack accepts. */
export interface PackManifestPackFormatRange {
	/** Lowest major pack format the pack declares. */
	readonly min: number;
	/** Highest major pack format the pack declares. */
	readonly max: number;
}

/**
 * The pack format a manifest records: one major format (legacy
 * `pack_format`), a declared range (modern `min_format`／`max_format`), or
 * `null` when `pack.mcmeta` declares no usable value.
 */
export type PackManifestPackFormat =
	| number
	| PackManifestPackFormatRange
	| null;

/** Asset counts, taken from the codegen symbol extractor. */
export interface PackManifestAssets {
	/** Asset documents the extractor read below `assets/<namespace>/`. */
	readonly totalFiles: number;
	/** CustomModelData entries: legacy overrides and item dispatch branches. */
	readonly customModelData: number;
	/** `items/<path>.json` item model definitions. */
	readonly itemModels: number;
	/** `font/<path>.json` bitmap font definitions. */
	readonly bitmapFonts: number;
	/** Keys of `sounds.json`. */
	readonly soundEvents: number;
}

/** One packaged resource pack, as the manifest records it. */
export interface PackManifest {
	/** Schema version of this document. */
	readonly schemaVersion: typeof PACK_MANIFEST_SCHEMA_VERSION;
	/** Path of the zip relative to the manifest's own directory, POSIX. */
	readonly zipPath: string;
	/** Absolute path of the zip the manifest describes. */
	readonly zipAbsolutePath: string;
	/** Lowercase 40-character hexadecimal SHA-1 of the zip bytes. */
	readonly sha1: string;
	/** Size of the zip in bytes. */
	readonly sizeBytes: number;
	/** Files the zip holds. */
	readonly fileCount: number;
	/** Pack format declared in `pack.mcmeta`, or `null`. */
	readonly packFormat: PackManifestPackFormat;
	/** Namespaces seen under `assets/`, in byte order. */
	readonly namespaces: readonly string[];
	/** Asset summary of the packaged files. */
	readonly assets: PackManifestAssets;
}

/** One packaged file, exactly as the zip stores it. */
export interface PackManifestFile {
	/** POSIX path relative to the pack root. */
	readonly path: string;
	readonly data: Uint8Array;
}

/** Everything one manifest is derived from. */
export interface PackManifestBuildInput {
	/** Bytes of the zip the manifest describes. */
	readonly zipBytes: Uint8Array;
	/** Path the zip was written to. */
	readonly zipPath: string;
	/** Path the manifest is written to; `zipPath` is relative to its directory. */
	readonly manifestPath: string;
	/** Entries that went into the zip, in any order. */
	readonly files: ReadonlyArray<PackManifestFile>;
}

/** One rejected field of a manifest document. */
export interface PackManifestProblem {
	/** Field path; `$` names the document root. */
	readonly path: string;
	readonly message: string;
}

/** The verdict of a manifest document check. */
export interface PackManifestValidation {
	/** True when no field was rejected. */
	readonly ok: boolean;
	readonly problems: readonly PackManifestProblem[];
}

/** Lowercase hexadecimal SHA-1 of exactly the bytes handed in. */
export function computeSha1Hex(bytes: Uint8Array): string {
	return createHash("sha1").update(bytes).digest("hex");
}

/** Drop a leading byte order mark; some editors write one into pack JSON. */
function stripByteOrderMark(text: string): string {
	return text.charCodeAt(0) === BYTE_ORDER_MARK ? text.slice(1) : text;
}

/**
 * Major format of one `pack.mcmeta` format value, or undefined when the
 * value is missing or malformed. A positive integer, an exact
 * `[major, minor]` pair, and a dotted string are the shapes the game and
 * the rest of the toolchain accept; all of them reduce to the major format.
 */
function declaredFormatMajor(value: unknown): number | undefined {
	if (typeof value === "number") {
		return Number.isInteger(value) && value >= 1 ? value : undefined;
	}
	if (Array.isArray(value)) {
		if (value.length !== 2) {
			return undefined;
		}
		const [major, minor] = value as readonly unknown[];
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
		return major;
	}
	if (typeof value === "string" && PACK_FORMAT_TEXT_PATTERN.test(value)) {
		const major = Number.parseInt(value.split(".")[0] as string, 10);
		return major >= 1 ? major : undefined;
	}
	return undefined;
}

/**
 * Read the pack format out of `pack.mcmeta` text. The modern
 * `min_format`／`max_format` pair becomes a range, the legacy integer
 * `pack_format` a single number, and the legacy `supported_formats` range
 * is read when neither names anything. A missing or malformed document is
 * `null`, never a guess.
 */
function packFormatFromMcmeta(
	text: string | undefined,
): PackManifestPackFormat {
	if (text === undefined) {
		return null;
	}
	let document: unknown;
	try {
		document = JSON.parse(stripByteOrderMark(text)) as unknown;
	} catch {
		return null;
	}
	if (!isJsonObject(document) || !isJsonObject(document.pack)) {
		return null;
	}
	const pack = document.pack;
	const min = declaredFormatMajor(pack.min_format);
	const max = declaredFormatMajor(pack.max_format);
	if (min !== undefined && max !== undefined && min <= max) {
		return { min, max };
	}
	const legacy = declaredFormatMajor(pack.pack_format);
	if (legacy !== undefined) {
		return legacy;
	}
	if (isJsonObject(pack.supported_formats)) {
		const rangeMin = declaredFormatMajor(pack.supported_formats.min_inclusive);
		const rangeMax = declaredFormatMajor(pack.supported_formats.max_inclusive);
		if (
			rangeMin !== undefined &&
			rangeMax !== undefined &&
			rangeMin <= rangeMax
		) {
			return { min: rangeMin, max: rangeMax };
		}
	}
	return null;
}

const TEXT_DECODER = new TextDecoder("utf-8");

/**
 * Every namespace the pack holds an asset for: any `assets/<namespace>/…`
 * entry, not only the asset types the symbol extractor reads, so a pack of
 * plain textures still names its namespaces.
 */
function collectNamespaces(files: ReadonlyArray<PackManifestFile>): string[] {
	const namespaces = new Set<string>();
	for (const file of files) {
		const match = ASSET_NAMESPACE_PATH.exec(file.path);
		const namespace = match === null ? undefined : match[1];
		if (namespace !== undefined) {
			namespaces.add(namespace);
		}
	}
	return [...namespaces].sort(compareCodeUnits);
}

/** The asset documents the extractor reads, decoded to text. */
function collectAssetFiles(
	files: ReadonlyArray<PackManifestFile>,
): PackAssetFile[] {
	const assetFiles: PackAssetFile[] = [];
	for (const file of files) {
		if (classifyAssetPath(file.path) === null) {
			continue;
		}
		assetFiles.push({
			path: file.path,
			text: TEXT_DECODER.decode(file.data),
		});
	}
	return assetFiles;
}

/**
 * Build the manifest of one packaged pack from the bytes that were written.
 * The zip path is recorded relative to the manifest's own directory, so the
 * two files can be moved together; a manifest that would sit below the zip
 * cannot express that path and is refused before anything is written.
 */
export function buildPackManifest(input: PackManifestBuildInput): PackManifest {
	const zipAbsolutePath = resolve(input.zipPath);
	const manifestAbsolutePath = resolve(input.manifestPath);
	const zipPath = relative(
		dirname(manifestAbsolutePath),
		zipAbsolutePath,
	).replace(/\\/g, "/");
	if (zipPath === "" || !isRelativeProjectPath(zipPath)) {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			`The manifest must sit at or above the packaged zip: ${input.manifestPath}.`,
			{ zipPath: input.zipPath, manifestPath: input.manifestPath },
		);
	}
	const mcmeta = input.files.find(
		(file) => file.path === PACK_ROOT_METADATA_FILE_NAME,
	);
	const index = extractAssetSymbols(collectAssetFiles(input.files));
	return {
		schemaVersion: PACK_MANIFEST_SCHEMA_VERSION,
		zipPath,
		zipAbsolutePath,
		sha1: computeSha1Hex(input.zipBytes),
		sizeBytes: input.zipBytes.length,
		fileCount: input.files.length,
		packFormat: packFormatFromMcmeta(
			mcmeta === undefined ? undefined : TEXT_DECODER.decode(mcmeta.data),
		),
		namespaces: collectNamespaces(input.files),
		assets: {
			totalFiles: index.counts.files,
			customModelData: index.counts.customModelData,
			itemModels: index.counts.itemModels,
			bitmapFonts: index.counts.bitmapFonts,
			soundEvents: index.counts.soundEvents,
		},
	};
}

/** A declared range in its written shape, keys in the declared order. */
function serializePackFormat(format: PackManifestPackFormat): unknown {
	if (format === null || typeof format === "number") {
		return format;
	}
	return { min: format.min, max: format.max };
}

/**
 * Canonical manifest text: the fields in their declared order, two-space
 * indent, trailing newline. The same manifest always serializes to the same
 * bytes on every runtime.
 */
export function serializePackManifest(manifest: PackManifest): string {
	const document = {
		schemaVersion: manifest.schemaVersion,
		zipPath: manifest.zipPath,
		zipAbsolutePath: manifest.zipAbsolutePath,
		sha1: manifest.sha1,
		sizeBytes: manifest.sizeBytes,
		fileCount: manifest.fileCount,
		packFormat: serializePackFormat(manifest.packFormat),
		namespaces: [...manifest.namespaces],
		assets: {
			totalFiles: manifest.assets.totalFiles,
			customModelData: manifest.assets.customModelData,
			itemModels: manifest.assets.itemModels,
			bitmapFonts: manifest.assets.bitmapFonts,
			soundEvents: manifest.assets.soundEvents,
		},
	};
	return `${JSON.stringify(document, null, 2)}\n`;
}

/** A non-negative integer count. */
function isCount(value: unknown): value is number {
	return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

/** A positive integer pack format major version. */
function isFormatMajor(value: unknown): value is number {
	return typeof value === "number" && Number.isInteger(value) && value >= 1;
}

type ProblemSink = (path: string, message: string) => void;

/** Reject unknown keys of a closed field set. */
function checkClosedFields(
	value: Record<string, unknown>,
	allowed: ReadonlySet<string>,
	prefix: string,
	reject: ProblemSink,
): void {
	for (const key of Object.keys(value)) {
		if (!allowed.has(key)) {
			reject(
				`${prefix}${key}`,
				"unknown field; the manifest has a closed field set.",
			);
		}
	}
}

function validatePackFormatField(value: unknown, reject: ProblemSink): void {
	if (value === null) {
		return;
	}
	if (isFormatMajor(value)) {
		return;
	}
	if (!isJsonObject(value)) {
		reject(
			"packFormat",
			"expected null, a positive integer, or a { min, max } range.",
		);
		return;
	}
	checkClosedFields(value, PACK_FORMAT_RANGE_FIELDS, "packFormat.", reject);
	const min = value.min;
	const max = value.max;
	if (!isFormatMajor(min) || !isFormatMajor(max)) {
		reject(
			"packFormat",
			"expected the range bounds min and max to be positive integers.",
		);
		return;
	}
	if (min > max) {
		reject("packFormat", "expected min to be less than or equal to max.");
	}
}

function validateNamespacesField(value: unknown, reject: ProblemSink): void {
	if (!Array.isArray(value)) {
		reject("namespaces", "expected an array of namespace strings.");
		return;
	}
	let previous: string | undefined;
	for (let position = 0; position < value.length; position += 1) {
		const namespace: unknown = value[position];
		const path = `namespaces[${String(position)}]`;
		if (typeof namespace !== "string" || namespace === "") {
			reject(path, "expected a non-empty namespace string.");
			previous = undefined;
			continue;
		}
		if (!PACK_NAMESPACE_PATTERN.test(namespace)) {
			reject(
				path,
				`"${namespace}" is not a valid namespace (${PACK_NAMESPACE_PATTERN.source}).`,
			);
			previous = undefined;
			continue;
		}
		if (previous !== undefined) {
			const order = compareCodeUnits(previous, namespace);
			if (order === 0) {
				reject(path, `duplicate namespace "${namespace}".`);
			} else if (order > 0) {
				// Every valid namespace is ASCII, so code unit order and the
				// UTF-8 byte order the message names agree.
				reject(path, "namespaces must be sorted in UTF-8 byte order.");
			}
		}
		previous = namespace;
	}
}

function validateAssetsField(value: unknown, reject: ProblemSink): void {
	if (!isJsonObject(value)) {
		reject("assets", "expected an object of asset counts.");
		return;
	}
	checkClosedFields(value, PACK_MANIFEST_ASSET_FIELDS, "assets.", reject);
	for (const key of PACK_MANIFEST_ASSET_FIELDS) {
		if (!isCount(value[key])) {
			reject(`assets.${key}`, "expected a non-negative integer.");
		}
	}
}

/**
 * Check one parsed manifest document against the schema. Read-only and
 * total: every rejected field is reported with its path, and a document
 * without problems returns `ok: true` with an empty list.
 */
export function validatePackManifest(value: unknown): PackManifestValidation {
	const problems: PackManifestProblem[] = [];
	const reject: ProblemSink = (path, message) => {
		problems.push({ path, message });
	};
	if (!isJsonObject(value)) {
		reject("$", "expected the manifest to be a JSON object.");
		return { ok: false, problems };
	}
	checkClosedFields(value, PACK_MANIFEST_FIELDS, "", reject);

	const schemaVersion = value.schemaVersion;
	if (
		typeof schemaVersion !== "number" ||
		!Number.isInteger(schemaVersion) ||
		schemaVersion !== PACK_MANIFEST_SCHEMA_VERSION
	) {
		reject(
			"schemaVersion",
			`expected the integer ${PACK_MANIFEST_SCHEMA_VERSION}; a newer manifest is refused instead of guessed at.`,
		);
	}

	const zipPath = value.zipPath;
	if (typeof zipPath !== "string" || !isRelativeProjectPath(zipPath)) {
		reject(
			"zipPath",
			"expected a relative POSIX path that stays inside the manifest directory.",
		);
	}

	const zipAbsolutePath = value.zipAbsolutePath;
	if (
		typeof zipAbsolutePath !== "string" ||
		zipAbsolutePath === "" ||
		!isAbsolute(zipAbsolutePath)
	) {
		reject("zipAbsolutePath", "expected an absolute path to the packaged zip.");
	}

	const sha1 = value.sha1;
	if (typeof sha1 !== "string" || !SHA1_HEX_PATTERN.test(sha1)) {
		reject("sha1", "expected a lowercase 40-character hexadecimal SHA-1.");
	}

	if (!isCount(value.sizeBytes)) {
		reject("sizeBytes", "expected a non-negative integer.");
	}
	if (!isCount(value.fileCount)) {
		reject("fileCount", "expected a non-negative integer.");
	}

	validatePackFormatField(value.packFormat, reject);
	validateNamespacesField(value.namespaces, reject);
	validateAssetsField(value.assets, reject);

	return { ok: problems.length === 0, problems };
}
