import { describe, expect, test } from "bun:test";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import {
	mkdtemp,
	readdir,
	readFile,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodePng } from "../../src/io/png.ts";
import { type CliResult, runCliInProcess } from "../support/cli-runner.ts";

/**
 * pixelize in-process coverage. Fixture provenance: see
 * tests/io/decode-cases.ts (self-made 8x8 pattern, jpeg-js q90,
 * cwebp lossless-exact and lossy q80; no Mojang assets). Commands run in
 * the test process through the shared runner instead of spawning a
 * subprocess per call.
 */

const FIXTURES = "tests/cli/fixtures";
const PNG = join(FIXTURES, "px-8x8.png");
const JPG = join(FIXTURES, "px-8x8.jpg");
const WEBP_LOSSLESS = join(FIXTURES, "px-lossless.webp");
const WEBP_LOSSY = join(FIXTURES, "px-lossy-q80.webp");

function stdoutText(result: CliResult): string {
	return Buffer.from(result.stdout).toString("utf-8");
}

function combined(result: CliResult): string {
	return stdoutText(result) + result.stderr;
}

function sha256(bytes: Uint8Array): string {
	return createHash("sha256").update(bytes).digest("hex");
}

function runCli(args: string[]): Promise<CliResult> {
	return runCliInProcess(args);
}

async function listAllFiles(dir: string): Promise<string[]> {
	const entries = await readdir(dir, { recursive: true });
	return [...entries].sort();
}

describe("pixelize wiring in process", () => {
	test("png to 16x16 exists, is sized, and reruns byte-identical", async () => {
		const dir = await mkdtemp(join(tmpdir(), "mc-asset-px-"));
		try {
			const out = join(dir, "px.png");
			const first = await runCli([
				"pixelize",
				PNG,
				"--size",
				"16",
				"--output",
				out,
			]);
			expect(first.code).toBe(0);
			const decoded = decodePng(new Uint8Array(await readFile(out)));
			expect(decoded.canvas.width).toBe(16);
			expect(decoded.canvas.height).toBe(16);
			const once = sha256(new Uint8Array(await readFile(out)));
			const out2 = join(dir, "px2.png");
			expect(
				(await runCli(["pixelize", PNG, "--size", "16", "--output", out2]))
					.code,
			).toBe(0);
			expect(sha256(new Uint8Array(await readFile(out2)))).toBe(once);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	}, 30_000);

	test("jpeg input decodes to the requested size", async () => {
		const dir = await mkdtemp(join(tmpdir(), "mc-asset-px-"));
		try {
			const out = join(dir, "jpg.png");
			const result = await runCli([
				"pixelize",
				JPG,
				"--size",
				"16",
				"--output",
				out,
			]);
			expect(result.code).toBe(0);
			const decoded = decodePng(new Uint8Array(await readFile(out)));
			expect(decoded.canvas.width).toBe(16);
			expect(decoded.canvas.height).toBe(16);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	}, 30_000);

	test("lossless webp decodes to the requested size, rerun identical", async () => {
		const dir = await mkdtemp(join(tmpdir(), "mc-asset-px-"));
		try {
			const out = join(dir, "webp.png");
			const result = await runCli([
				"pixelize",
				WEBP_LOSSLESS,
				"--size",
				"16",
				"--output",
				out,
			]);
			expect(result.code).toBe(0);
			const decoded = decodePng(new Uint8Array(await readFile(out)));
			expect(decoded.canvas.width).toBe(16);
			expect(decoded.canvas.height).toBe(16);
			const once = sha256(new Uint8Array(await readFile(out)));
			const rerun = join(dir, "webp-rerun.png");
			expect(
				(
					await runCli([
						"pixelize",
						WEBP_LOSSLESS,
						"--size",
						"16",
						"--output",
						rerun,
					])
				).code,
			).toBe(0);
			expect(sha256(new Uint8Array(await readFile(rerun)))).toBe(once);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	}, 30_000);

	test("lossy webp input decodes successfully", async () => {
		const dir = await mkdtemp(join(tmpdir(), "mc-asset-px-"));
		try {
			const out = join(dir, "lossy.png");
			const result = await runCli([
				"pixelize",
				WEBP_LOSSY,
				"--size",
				"32",
				"--output",
				out,
			]);
			expect(result.code).toBe(0);
			const decoded = decodePng(new Uint8Array(await readFile(out)));
			expect(decoded.canvas.width).toBe(32);
			expect(decoded.canvas.height).toBe(32);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	}, 30_000);

	test("three output modes each stand alone", async () => {
		const dir = await mkdtemp(join(tmpdir(), "mc-asset-px-"));
		try {
			const onlyPng = join(dir, "a.png");
			expect(
				(await runCli(["pixelize", PNG, "--size", "16", "--output", onlyPng]))
					.code,
			).toBe(0);
			await stat(onlyPng);
			const bothPng = join(dir, "b.png");
			const bothMcpx = join(dir, "b.mcpx");
			const both = await runCli([
				"pixelize",
				PNG,
				"--size",
				"16",
				"--output",
				bothPng,
				"--source",
				bothMcpx,
			]);
			expect(both.code).toBe(0);
			await stat(bothPng);
			await stat(bothMcpx);
			const onlyMcpx = join(dir, "c.mcpx");
			expect(
				(await runCli(["pixelize", PNG, "--size", "16", "--source", onlyMcpx]))
					.code,
			).toBe(0);
			await stat(onlyMcpx);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	}, 30_000);

	test("minecraft profile rejects a non-png output extension", async () => {
		const dir = await mkdtemp(join(tmpdir(), "mc-asset-px-"));
		try {
			const out = join(dir, "tex.bin");
			const before = await listAllFiles(dir);
			const result = await runCli([
				"pixelize",
				PNG,
				"--size",
				"16",
				"--output",
				out,
				"--profile",
				"minecraft:item",
			]);
			expect(result.code).toBe(5);
			expect(combined(result)).toContain(
				"UNSUPPORTED_MINECRAFT_TEXTURE_FORMAT",
			);
			expect(await listAllFiles(dir)).toEqual(before);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	}, 30_000);

	test("missing output is OUTPUT_REQUIRED with zero files", async () => {
		const dir = await mkdtemp(join(tmpdir(), "mc-asset-px-"));
		try {
			const before = await listAllFiles(dir);
			const result = await runCli(["pixelize", PNG, "--size", "16"]);
			expect(result.code).toBe(2);
			expect(combined(result)).toContain("OUTPUT_REQUIRED");
			expect(await listAllFiles(dir)).toEqual(before);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	}, 30_000);

	test("corrupt input maps to the existing format error with exit 5", async () => {
		const dir = await mkdtemp(join(tmpdir(), "mc-asset-px-"));
		try {
			const bad = join(dir, "bad.png");
			await writeFile(bad, "this is not image data");
			const out = join(dir, "never.png");
			const result = await runCli([
				"pixelize",
				bad,
				"--size",
				"16",
				"--output",
				out,
			]);
			expect(result.code).toBe(5);
			expect(combined(result)).toContain("UNSUPPORTED_IMAGE_FORMAT");
			await expect(stat(out)).rejects.toThrow();
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	}, 30_000);

	test("presets are deterministic and the unknown name is rejected", async () => {
		const dir = await mkdtemp(join(tmpdir(), "mc-asset-px-"));
		try {
			const digests: Record<string, string> = {};
			for (const preset of ["item", "block", "generic"]) {
				const out = join(dir, `${preset}.png`);
				const result = await runCli([
					"pixelize",
					PNG,
					"--size",
					"16",
					"--preset",
					preset,
					"--output",
					out,
					"--json",
				]);
				expect(result.code).toBe(0);
				digests[preset] = sha256(new Uint8Array(await readFile(out)));
				const envelope = JSON.parse(stdoutText(result)) as {
					success: boolean;
					result: { command: string; preset: string };
				};
				expect(envelope.success).toBe(true);
				expect(envelope.result.command).toBe("pixelize");
				expect(envelope.result.preset).toBe(preset);
				const rerun = join(dir, `${preset}-rerun.png`);
				expect(
					(
						await runCli([
							"pixelize",
							PNG,
							"--size",
							"16",
							"--preset",
							preset,
							"--output",
							rerun,
						])
					).code,
				).toBe(0);
				expect(sha256(new Uint8Array(await readFile(rerun)))).toBe(
					digests[preset] as string,
				);
			}
			const bad = await runCli([
				"pixelize",
				PNG,
				"--size",
				"16",
				"--preset",
				"retro",
				"--stdout",
			]);
			expect(bad.code).toBe(2);
			expect(combined(bad)).toContain("INVALID_ARGUMENT");
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	}, 60_000);

	test("missing --size is INVALID_ARGUMENT with zero files", async () => {
		const dir = await mkdtemp(join(tmpdir(), "mc-asset-px-"));
		try {
			const out = join(dir, "never.png");
			const before = await listAllFiles(dir);
			const result = await runCli(["pixelize", PNG, "--output", out]);
			expect(result.code).toBe(2);
			expect(combined(result)).toContain("INVALID_ARGUMENT");
			expect(await listAllFiles(dir)).toEqual(before);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	}, 30_000);

	test("non-standard size warns but still writes", async () => {
		const dir = await mkdtemp(join(tmpdir(), "mc-asset-px-"));
		try {
			const out = join(dir, "custom.png");
			const result = await runCli([
				"pixelize",
				PNG,
				"--size",
				"24x12",
				"--output",
				out,
			]);
			expect(result.code).toBe(0);
			expect(combined(result)).toContain("NON_STANDARD_RESOLUTION");
			const decoded = decodePng(new Uint8Array(await readFile(out)));
			expect(decoded.canvas.width).toBe(24);
			expect(decoded.canvas.height).toBe(12);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	}, 30_000);

	test("non-item presets keep byte-identical outputs", async () => {
		const dir = await mkdtemp(join(tmpdir(), "mc-asset-px-"));
		try {
			// Compressed file hashes change; the old pixel hashes stay fixed.
			const goldens: Record<string, string> = {
				generic:
					"6239952829adca8f339a3bf0797436d5759dca495198d8db23974cac042fb02c",
				block:
					"41e7b44e20cb9253ebf5f51457348c5588d4a8c1654a5bc9958e4133f33c10c5",
				gui: "543b8574b75247d3a6650056863f114fcd46f25dfafba08d181785e355a9e739",
				particle:
					"5f7676912652fd5ca12e68c0cadd8688314548ca7c9ea882e8cca90e4297c5d6",
			};
			const pixelGoldens: Record<string, string> = {
				generic:
					"7facba6991dc6a43080ebeee708fda9f27eee255f152ed80b7a4ae9a31379015",
				block:
					"52e91710ccb324bbc230669244f747e8cbf92d9d2e403d33b3d830c1dc593246",
				gui: "dd51a99fb7578c757233f414494443c3a8a2193ee6d8850112ce3f2c1efd23f5",
				particle:
					"ebb5cd18dc582b5edbacef40c515e86cbee2d24f1d72358adb5aea6dd3954c11",
			};
			for (const [preset, golden] of Object.entries(goldens)) {
				const out = join(dir, `${preset}.png`);
				const result = await runCli([
					"pixelize",
					PNG,
					"--size",
					"16",
					"--preset",
					preset,
					"--output",
					out,
				]);
				expect(result.code).toBe(0);
				const bytes = new Uint8Array(await readFile(out));
				expect(sha256(decodePng(bytes).canvas.layers[0].pixels)).toBe(
					pixelGoldens[preset] as string,
				);
				expect(sha256(bytes)).toBe(golden);
			}
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	}, 60_000);

	test("stage report passes through with per-stage statuses", async () => {
		const dir = await mkdtemp(join(tmpdir(), "mc-asset-px-"));
		try {
			const frozen = [
				"decode",
				"crop",
				"background",
				"subject",
				"resize",
				"edge",
				"quantize",
				"cluster",
				"cleanup",
				"preset",
				"output",
			];
			const item = await runCli([
				"pixelize",
				PNG,
				"--size",
				"16",
				"--preset",
				"item",
				"--output",
				join(dir, "item.png"),
				"--json",
			]);
			expect(item.code).toBe(0);
			const itemBody = JSON.parse(stdoutText(item)) as {
				success: boolean;
				result: {
					preset: string;
					presetDetail: string;
					stages: Array<{ stage: string; status: string; reason?: string }>;
				};
			};
			expect(itemBody.success).toBe(true);
			expect(itemBody.result.stages.map((entry) => entry.stage)).toEqual(
				frozen,
			);
			for (const entry of itemBody.result.stages) {
				expect(["applied", "not-needed", "disabled", "unsupported"]).toContain(
					entry.status,
				);
			}
			const byStage = new Map(
				itemBody.result.stages.map((entry) => [entry.stage, entry.status]),
			);
			// Item enables every shape stage: none of them reports disabled.
			for (const stage of [
				"crop",
				"background",
				"subject",
				"edge",
				"cluster",
			]) {
				expect(byStage.get(stage)).not.toBe("disabled");
			}
			expect(itemBody.result.presetDetail).toContain("preset=item");
			expect(itemBody.result.presetDetail).not.toContain("pending");
			expect(itemBody.result.presetDetail).not.toContain("starter");
			expect(itemBody.result.presetDetail).not.toContain("no-op");
			const generic = await runCli([
				"pixelize",
				PNG,
				"--size",
				"16",
				"--preset",
				"generic",
				"--output",
				join(dir, "generic.png"),
				"--json",
			]);
			expect(generic.code).toBe(0);
			const genericBody = JSON.parse(stdoutText(generic)) as {
				success: boolean;
				result: {
					stages: Array<{ stage: string; status: string }>;
				};
			};
			const genericByStage = new Map(
				genericBody.result.stages.map((entry) => [entry.stage, entry.status]),
			);
			for (const stage of [
				"crop",
				"background",
				"subject",
				"edge",
				"cluster",
			]) {
				expect(genericByStage.get(stage)).toBe("disabled");
			}
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	}, 60_000);

	test("key flags and colors override reach the pipeline, bad values fail closed", async () => {
		const dir = await mkdtemp(join(tmpdir(), "mc-asset-px-key-"));
		try {
			const out = join(dir, "keyed.png");
			const keyed = await runCli([
				"pixelize",
				PNG,
				"--size",
				"16",
				"--preset",
				"generic",
				"--key-background",
				"auto",
				"--key-tolerance",
				"16",
				"--colors",
				"2",
				"--output",
				out,
				"--json",
			]);
			expect(keyed.code).toBe(0);
			const body = JSON.parse(stdoutText(keyed)) as {
				success: boolean;
				result: {
					colors: number;
					stages: Array<{ stage: string; status: string }>;
				};
			};
			expect(body.success).toBe(true);
			expect(body.result.colors).toBe(2);
			const background = body.result.stages.find(
				(s) => s.stage === "background",
			);
			expect(background?.status).not.toBe("disabled");
			for (const args of [
				[
					"pixelize",
					PNG,
					"--size",
					"16",
					"--key-background",
					"red",
					"--output",
					join(dir, "a.png"),
				],
				[
					"pixelize",
					PNG,
					"--size",
					"16",
					"--key-background",
					"auto",
					"--key-tolerance",
					"65",
					"--output",
					join(dir, "b.png"),
				],
				[
					"pixelize",
					PNG,
					"--size",
					"16",
					"--colors",
					"0",
					"--output",
					join(dir, "c.png"),
				],
				[
					"pixelize",
					PNG,
					"--size",
					"16",
					"--colors",
					"4097",
					"--output",
					join(dir, "d.png"),
				],
			]) {
				const failed = await runCli(args);
				expect(failed.code).not.toBe(0);
				expect(combined(failed)).toMatch(/INVALID_ARGUMENT/);
			}
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	}, 30_000);
});
