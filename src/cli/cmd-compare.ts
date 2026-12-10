import { McAssetError } from "../core/errors.ts";
import { emitCommandFailure } from "./artifacts.ts";
import {
	emitArtifact,
	emitEnvelope,
	emitLog,
	type OutputStreams,
	routeStreams,
} from "./channels.ts";
import {
	prepareCompare,
	prepareReferenceCompare,
	writeCompare,
} from "./compare-request.ts";
import { successEnvelope } from "./envelope.ts";

export interface CompareCliOptions {
	output?: string;
	stdout?: boolean;
	scale?: string;
	force?: boolean;
	mkdir?: boolean;
	/** "reference" enables cross-size silhouette comparison. */
	mode?: string;
	/** Reference background key: "auto" or #RRGGBB. */
	backgroundKey?: string;
	/** Chebyshev tolerance for the reference key (0..64). */
	backgroundKeyTolerance?: string;
	/** Visual layout in reference mode: overlay or side-by-side. */
	image?: string;
}

type CompareImageLayout = "overlay" | "side-by-side";

function parseCompareImageLayout(
	raw: string | undefined,
): CompareImageLayout | undefined {
	if (raw === undefined) {
		return undefined;
	}
	if (raw === "overlay" || raw === "side-by-side") {
		return raw;
	}
	throw new McAssetError(
		"INVALID_ARGUMENT",
		`--image must be overlay or side-by-side, got "${raw}".`,
	);
}

export async function runCompare(
	beforePath: string,
	afterPath: string,
	options: CompareCliOptions,
	json: boolean,
	streams: OutputStreams,
): Promise<number> {
	const route = routeStreams({ json, stdoutArtifact: options.stdout === true });
	try {
		if (options.output !== undefined && options.stdout) {
			throw new McAssetError(
				"ARGUMENT_CONFLICT",
				"--output and --stdout cannot be combined.",
			);
		}
		if (options.mode !== undefined && options.mode !== "reference") {
			throw new McAssetError(
				"INVALID_ARGUMENT",
				`--mode must be reference, got "${options.mode}".`,
			);
		}
		const layout = parseCompareImageLayout(options.image);
		const wantsImage =
			options.output !== undefined ||
			options.stdout === true ||
			layout !== undefined;
		const image =
			layout ?? (wantsImage ? ("diff" as const) : ("none" as const));
		const args = {
			beforePath,
			afterPath,
			image,
			scale: options.scale === undefined ? 1 : Number(options.scale),
			...(options.output === undefined ? {} : { outputPath: options.output }),
			force: options.force === true,
			mkdir: options.mkdir === true,
			...(options.mode === undefined ? {} : { mode: "reference" as const }),
			...(options.backgroundKey === undefined
				? {}
				: { backgroundKey: options.backgroundKey }),
			...(options.backgroundKeyTolerance === undefined
				? {}
				: { backgroundKeyTolerance: options.backgroundKeyTolerance }),
		};
		const prepared =
			options.mode === "reference"
				? await prepareReferenceCompare(args)
				: await prepareCompare(args);
		await writeCompare(args, prepared);
		if (options.stdout && prepared.png !== undefined)
			emitArtifact(prepared.png, streams, route);
		if (json) emitEnvelope(successEnvelope(prepared.report), streams, route);
		else emitLog(JSON.stringify(prepared.report), streams, route);
		return 0;
	} catch (error) {
		return emitCommandFailure(streams, route, json, error);
	}
}
