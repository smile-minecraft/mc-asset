import {
	type CompareReport,
	comparePngCanvases,
	compareReferenceCanvases,
	type ReferenceSilhouetteReport,
} from "../analyze/compare.ts";
import { McAssetError } from "../core/errors.ts";
import { decodePng, encodePng } from "../io/png.ts";
import { readInputFile } from "./artifacts.ts";
import { planOutputTargets, writePlannedTargets } from "./safe-output.ts";

export interface CompareRequest {
	beforePath: string;
	afterPath: string;
	image?: "none" | "diff" | "overlay" | "side-by-side" | undefined;
	scale?: number | undefined;
	outputPath?: string | undefined;
	force?: boolean | undefined;
	mkdir?: boolean | undefined;
	/** Reference silhouette mode; omitted keeps the same-size diff. */
	mode?: "reference" | undefined;
	/** Reference background key: "auto" or #RRGGBB (reference mode only). */
	backgroundKey?: string | undefined;
	/** Chebyshev tolerance for the reference key (0..64, default 16). */
	backgroundKeyTolerance?: string | number | undefined;
}

export interface ComparePreparedDiff {
	report: CompareReport;
	png: Uint8Array | undefined;
	plan: Awaited<ReturnType<typeof planOutputTargets>> | undefined;
}

export interface ComparePreparedReference {
	report: ReferenceSilhouetteReport;
	png: Uint8Array | undefined;
	plan: Awaited<ReturnType<typeof planOutputTargets>> | undefined;
}

function assertCommonRequest(args: CompareRequest, referenceMode: boolean) {
	const image = args.image ?? "none";
	if (
		image !== "none" &&
		image !== "diff" &&
		image !== "overlay" &&
		image !== "side-by-side"
	) {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			"image must be none, diff, overlay, or side-by-side.",
		);
	}
	if (
		!referenceMode &&
		(args.backgroundKey !== undefined ||
			args.backgroundKeyTolerance !== undefined)
	) {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			"backgroundKey and backgroundKeyTolerance require mode=reference.",
		);
	}
	if (!referenceMode && image !== "none" && image !== "diff") {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			"overlay and side-by-side images require mode=reference.",
		);
	}
	if (args.outputPath !== undefined && image === "none") {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			referenceMode
				? "outputPath requires an image (diff, overlay, or side-by-side)."
				: "outputPath requires image=diff.",
		);
	}
	if (args.outputPath === undefined && (args.force || args.mkdir)) {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			"force and mkdir require an output path.",
		);
	}
	return image;
}

async function planCompareOutput(args: CompareRequest) {
	if (args.outputPath === undefined) {
		return undefined;
	}
	return planOutputTargets(
		[
			{
				path: args.outputPath,
				extension: ".png",
				allowOverwrite: args.force === true,
			},
		],
		{
			inputs: [args.beforePath, args.afterPath],
			mkdir: args.mkdir === true,
		},
	);
}

export async function prepareCompare(
	args: CompareRequest,
): Promise<ComparePreparedDiff> {
	if (args.mode === "reference") {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			"reference mode uses prepareReferenceCompare.",
		);
	}
	assertCommonRequest(args, false);
	const plan = await planCompareOutput(args);
	const before = decodePng(
		await readInputFile(args.beforePath, "before PNG"),
	).canvas;
	const after = decodePng(
		await readInputFile(args.afterPath, "after PNG"),
	).canvas;
	const result = comparePngCanvases(
		before,
		after,
		(args.image ?? "none") === "diff",
		args.scale ?? 1,
	);
	const png = result.image === undefined ? undefined : encodePng(result.image);
	return { report: result.report, png, plan };
}

export async function prepareReferenceCompare(
	args: CompareRequest,
): Promise<ComparePreparedReference> {
	assertCommonRequest(args, true);
	const plan = await planCompareOutput(args);
	const reference = decodePng(
		await readInputFile(args.beforePath, "before PNG"),
	).canvas;
	const candidate = decodePng(
		await readInputFile(args.afterPath, "after PNG"),
	).canvas;
	const result = compareReferenceCanvases(reference, candidate, {
		image: args.image ?? "none",
		scale: args.scale ?? 1,
		backgroundKey: args.backgroundKey,
		backgroundKeyTolerance: args.backgroundKeyTolerance,
	});
	const png = result.image === undefined ? undefined : encodePng(result.image);
	return { report: result.report, png, plan };
}

export async function writeCompare(
	args: CompareRequest,
	prepared: ComparePreparedDiff | ComparePreparedReference,
) {
	if (prepared.plan !== undefined && prepared.png !== undefined) {
		await writePlannedTargets(
			prepared.plan,
			new Map([[args.outputPath as string, prepared.png]]),
			{ mkdir: args.mkdir === true },
		);
	}
}
