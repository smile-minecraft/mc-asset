import { stat } from "node:fs/promises";
import { type DocumentRef, runModelRequest } from "../cli/cmd-model.ts";
import {
	type OptimizeDestination,
	runOptimizeRequest,
} from "../cli/cmd-optimize.ts";
import { McAssetError } from "../core/errors.ts";
import { errorHint } from "./error-hints.ts";
import type { McpTextResult } from "./handlers.ts";
import type { ModelAssetInput, OptimizeAssetInput } from "./schema.ts";

/** Same shape as the textResult in handlers.ts: one JSON text block, no isError. */
function textResult(value: object): McpTextResult {
	return { content: [{ type: "text", text: JSON.stringify(value) }] };
}

/**
/**
 * Same shape as the errorResult in handlers.ts. MCP exposes force and mkdir
 * as input fields, not CLI flags, so the CLI flag sentences stay out of the
 * frozen messages. The optional hint uses the shared table and conditions.
 */
 */
function errorResult(error: unknown): McpTextResult {
	if (error instanceof McAssetError) {
		const message = error.message
			.replace(/^\[[A-Z0-9_]+\] /, "")
			.replace(" Pass --force to overwrite.", "")
			.replace(" Pass --mkdir to create it.", "");
		const hint = errorHint(error.code, message);
		return {
			content: [
				{
					type: "text",
					text: JSON.stringify({
						code: error.code,
						message,
						...(error.details === undefined ? {} : { details: error.details }),
						...(hint === undefined ? {} : { hint }),
					}),
				},
			],
			isError: true,
		};
	}
	const message = error instanceof Error ? error.message : String(error);
	return {
		content: [
			{
				type: "text",
				text: JSON.stringify({ code: "INTERNAL_ERROR", message }),
			},
		],
		isError: true,
	};
}

async function isDirectory(path: string): Promise<boolean> {
	try {
		return (await stat(path)).isDirectory();
	} catch {
		return false;
	}
}

/**
 * The default refuses a missing or non-directory sink with the frozen
 * message. With mkdir a missing directory is allowed through: the shared
 * atomic writer creates it as a parent of the first explicit target. An
 * existing file is still refused.
 */
async function assertOptimizeOutputDir(
	dir: string,
	makeParents: boolean,
): Promise<void> {
	if (await isDirectory(dir)) return;
	if (makeParents) {
		let exists = true;
		try {
			await stat(dir);
		} catch {
			exists = false;
		}
		if (!exists) return;
	}
	throw new McAssetError(
		"FILESYSTEM_ERROR",
		`Output directory is missing or not a directory: ${dir}.`,
	);
}

/**
 * Without mkdir, outputDir must already exist. With mkdir the destination is
 * still explicit: missing parents are created by the shared atomic writer,
 * never derived from the input name.
 */
async function optimizeDestination(
	input: OptimizeAssetInput,
): Promise<OptimizeDestination> {
	const isDirMode = input.inputDir !== undefined;
	const hasOutput = input.outputPath !== undefined;
	const hasDir = input.outputDir !== undefined;

	if (isDirMode) {
		if (hasOutput) {
			throw new McAssetError(
				"ARGUMENT_CONFLICT",
				"Directory mode does not accept outputPath. Use outputDir or dryRun.",
			);
		}
		if (input.dryRun === true && hasDir) {
			throw new McAssetError(
				"ARGUMENT_CONFLICT",
				"dryRun cannot be combined with outputDir.",
			);
		}
		if (input.dryRun === true) return { kind: "dry-run" };
		if (input.outputDir !== undefined) {
			await assertOptimizeOutputDir(input.outputDir, input.mkdir === true);
			return { kind: "dir", dir: input.outputDir };
		}
		throw new McAssetError(
			"INVALID_ARGUMENT",
			"Directory mode requires outputDir, or dryRun set to true.",
		);
	}

	if (input.dryRun === true && (hasOutput || hasDir)) {
		throw new McAssetError(
			"ARGUMENT_CONFLICT",
			"dryRun cannot be combined with outputPath or outputDir.",
		);
	}
	if (hasOutput && hasDir) {
		throw new McAssetError(
			"ARGUMENT_CONFLICT",
			"Give outputPath or outputDir, not both.",
		);
	}
	if (input.outputPath !== undefined) {
		return { kind: "file", output: input.outputPath };
	}
	if (input.outputDir !== undefined) {
		if (!(await isDirectory(input.outputDir))) {
			throw new McAssetError(
				"FILESYSTEM_ERROR",
				`Output directory is missing or not a directory: ${input.outputDir}.`,
			);
		}
		return { kind: "dir", dir: input.outputDir };
	}
	if (input.dryRun === true) return { kind: "dry-run" };
	if (input.inputPaths !== undefined && input.inputPaths.length > 1) {
		throw new McAssetError(
			"INVALID_ARGUMENT",
			"Several inputs need outputDir, or dryRun set to true.",
		);
	}
	return { kind: "embed" };
}

/** Optimizes explicit PNG inputs; writes only to explicit new output paths. */
export async function handleOptimizeAsset(
	input: OptimizeAssetInput,
): Promise<McpTextResult> {
	try {
		const hasPaths =
			input.inputPaths !== undefined && input.inputPaths.length > 0;
		const hasDir = input.inputDir !== undefined;
		if (hasPaths && hasDir) {
			throw new McAssetError(
				"ARGUMENT_CONFLICT",
				"Give inputPaths or inputDir, not both.",
			);
		}
		if (!hasPaths && !hasDir) {
			throw new McAssetError(
				"INVALID_ARGUMENT",
				"One of inputPaths or inputDir is required.",
			);
		}
		const outcome = await runOptimizeRequest({
			inputs: input.inputPaths,
			inputDir: input.inputDir,
			recursive: input.recursive ?? false,
			mode: input.mode ?? "auto",
			ancillary: input.ancillary ?? "preserve",
			destination: await optimizeDestination(input),
			force: input.force === true,
			mkdir: input.mkdir === true,
		});
		return textResult(
			outcome.artifact === undefined
				? outcome.result
				: {
						...outcome.result,
						pngBase64: Buffer.from(outcome.artifact).toString("base64"),
					},
		);
	} catch (error) {
		return errorResult(error);
	}
}

function inlineRef(value: unknown): DocumentRef | undefined {
	return value === undefined ? undefined : { inline: value };
}

/** Inspects, validates, creates, applies, exports, or previews a Java model. */
export async function handleModelAsset(
	input: ModelAssetInput,
): Promise<McpTextResult> {
	try {
		if (input.mode === "preview") {
			for (const field of [
				"spec",
				"operations",
				"binding",
				"itemOutputPath",
				"blockstateOutputPath",
				"textureOutputDir",
				"texturePaths",
			] as const) {
				if (input[field] !== undefined) {
					throw new McAssetError(
						"INVALID_ARGUMENT",
						`${field} is not accepted by preview.`,
						{ field, mode: "preview" },
					);
				}
			}
			const hasOutput = input.outputPngPath !== undefined;
			const outcome = await runModelRequest({
				mode: "preview",
				inputPath: input.inputPath,
				packPath: input.packPath,
				vanillaPath: input.vanillaPath,
				dependencyPaths: input.dependencyPaths,
				minecraftVersion: input.minecraftVersion,
				resourcePackVersion: input.resourcePackVersion,
				size: input.size,
				view: input.view,
				viewDirection: input.viewDirection,
				display: input.display,
				lighting: input.lighting,
				tint: input.tint,
				tints: input.tints,
				outputPath: input.outputPngPath,
				stdout: !hasOutput,
				force: input.force === true,
				mkdir: input.mkdir === true,
				requireOutput: false,
			});
			const report = outcome.result;
			if (!("mode" in report) || report.mode !== "preview") {
				throw new McAssetError("INTERNAL_ERROR", "Preview did not render.");
			}
			if (hasOutput) {
				return textResult(report);
			}
			const png = outcome.artifact;
			if (png === undefined) {
				throw new McAssetError("INTERNAL_ERROR", "Preview did not render.");
			}
			return {
				content: [
					{ type: "text", text: JSON.stringify(report) },
					{
						type: "image",
						data: Buffer.from(png).toString("base64"),
						mimeType: "image/png",
					},
				],
			};
		}
		const legacyPreviewFields = [
			["size", input.size],
			["view", input.view],
			["viewDirection", input.viewDirection],
			["outputPngPath", input.outputPngPath],
		] as const;
		const newPreviewFields = [
			["display", input.display],
			["lighting", input.lighting],
			["tint", input.tint],
			["tints", input.tints],
		] as const;
		const legacyPresent = legacyPreviewFields.some(
			([, value]) => value !== undefined,
		);
		const newPresent = newPreviewFields.some(
			([, value]) => value !== undefined,
		);
		if (!newPresent && legacyPresent) {
			// Existing callers keep the exact historical message, including
			// when only one of the four fields was supplied.
			throw new McAssetError(
				"INVALID_ARGUMENT",
				`size, view, viewDirection, and outputPngPath are only accepted by preview, not ${input.mode}.`,
				{ mode: input.mode },
			);
		}
		if (newPresent) {
			const previewOnly = [...legacyPreviewFields, ...newPreviewFields]
				.filter(([, value]) => value !== undefined)
				.map(([field]) => field);
			const last = previewOnly[previewOnly.length - 1] as string;
			const list =
				previewOnly.length === 1
					? last
					: `${previewOnly.slice(0, -1).join(", ")}, and ${last}`;
			throw new McAssetError(
				"INVALID_ARGUMENT",
				`${list} ${previewOnly.length === 1 ? "is" : "are"} only accepted by preview, not ${input.mode}.`,
				{ mode: input.mode },
			);
		}
		const outcome = await runModelRequest({
			mode: input.mode,
			inputPath: input.inputPath,
			spec: inlineRef(input.spec),
			operations: inlineRef(input.operations),
			binding: inlineRef(input.binding),
			packPath: input.packPath,
			vanillaPath: input.vanillaPath,
			dependencyPaths: input.dependencyPaths,
			minecraftVersion: input.minecraftVersion,
			resourcePackVersion: input.resourcePackVersion,
			outputPath: input.outputPath,
			itemOutputPath: input.itemOutputPath,
			blockstateOutputPath: input.blockstateOutputPath,
			textureOutputDir: input.textureOutputDir,
			texturePaths: input.texturePaths,
			force: input.force === true,
			mkdir: input.mkdir === true,
			requireOutput: false,
		});
		return textResult(outcome.result);
	} catch (error) {
		return errorResult(error);
	}
}
