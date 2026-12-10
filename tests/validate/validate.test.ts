import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addLayer, createCanvas, setPixel } from "../../src/core/canvas.ts";
import { encodePng } from "../../src/io/png.ts";
import { runCliInProcess } from "../support/cli-runner.ts";
import { type CaseCheck, VALIDATE_CASES } from "./validate-cases.ts";

const check: CaseCheck = {
	equal: (actual, expected, _message) => expect(actual).toBe(expected),
	deepEqual: (actual, expected, _message) => expect(actual).toEqual(expected),
	ok: (value, _message) => expect(value).toBeTruthy(),
	fail: (message): never => {
		throw new Error(message);
	},
};

describe("validate engine pure cases", () => {
	for (const validateCase of VALIDATE_CASES) {
		test(validateCase.name, () => {
			validateCase.run(check);
		});
	}
});

// CLI behavior runs in process through the shared runner, so it stays in
// this bun:test entry on purpose: the node:test mirror (validate.node.ts)
// only runs the pure cases above, keeping the dual entrypoint green on both
// runtimes.

function makePngBytes(): Uint8Array {
	const canvas = createCanvas(2, 2);
	const layer = addLayer(canvas, { id: "base" });
	setPixel(canvas, layer.id, 0, 0, { r: 255, g: 0, b: 0, a: 255 });
	setPixel(canvas, layer.id, 1, 0, { r: 0, g: 255, b: 0, a: 255 });
	setPixel(canvas, layer.id, 0, 1, { r: 0, g: 0, b: 255, a: 255 });
	setPixel(canvas, layer.id, 1, 1, { r: 255, g: 255, b: 0, a: 255 });
	return encodePng(canvas);
}

async function runCli(args: string[]): Promise<{
	stdout: string;
	stderr: string;
	code: number;
}> {
	const result = await runCliInProcess(args);
	return {
		stdout: new TextDecoder().decode(result.stdout),
		stderr: result.stderr,
		code: result.code,
	};
}

describe("validate command in process", () => {
	test("validate --json passes a clean png without touching it", async () => {
		const dir = await mkdtemp(join(tmpdir(), "mc-asset-validate-"));
		try {
			const input = join(dir, "sword.png");
			await writeFile(input, makePngBytes());
			const before = await readFile(input);
			const { stdout, stderr, code } = await runCli([
				"validate",
				input,
				"--json",
			]);
			expect(code).toBe(0);
			const envelope = JSON.parse(stdout) as {
				success: boolean;
				result: { verdict: string; findings: Array<{ level: string }> };
			};
			expect(envelope.success).toBe(true);
			expect(envelope.result.verdict).toBe("pass");
			for (const finding of envelope.result.findings) {
				expect(finding.level).not.toBe("error");
			}
			expect(stderr).not.toContain('"success":true');
			// Read-only: input bytes are untouched.
			expect(await readFile(input)).toEqual(before);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	}, 30_000);

	test("validate --min-colors --max-colors enforce the opaque budget", async () => {
		const dir = await mkdtemp(join(tmpdir(), "mc-asset-validate-"));
		try {
			const input = join(dir, "sword.png");
			await writeFile(input, makePngBytes());
			const over = await runCli([
				"--json",
				"validate",
				input,
				"--max-colors",
				"2",
			]);
			expect(over.code).not.toBe(0);
			const overBody = JSON.parse(over.stdout) as {
				result: {
					verdict: string;
					opaqueColorCount: number;
					findings: Array<{ code: string; level: string }>;
				};
			};
			expect(overBody.result.opaqueColorCount).toBe(4);
			expect(overBody.result.verdict).toBe("fail");
			expect(
				overBody.result.findings.some(
					(f) => f.code === "COLOR_BUDGET_OVER" && f.level === "error",
				),
			).toBe(true);
			const under = await runCli([
				"--json",
				"validate",
				input,
				"--min-colors",
				"9",
			]);
			expect(under.code).not.toBe(0);
			const underBody = JSON.parse(under.stdout) as {
				result: { findings: Array<{ code: string }> };
			};
			expect(
				underBody.result.findings.some((f) => f.code === "COLOR_BUDGET_UNDER"),
			).toBe(true);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	}, 30_000);

	test("validate --mcmeta reports cycle metrics and warns on an open loop", async () => {
		const dir = await mkdtemp(join(tmpdir(), "mc-asset-validate-"));
		try {
			const input = join(dir, "sword.png");
			const strip = createCanvas(16, 32);
			const layer = addLayer(strip, { id: "base" });
			setPixel(strip, layer.id, 0, 0, { r: 255, g: 0, b: 0, a: 255 });
			await writeFile(input, encodePng(strip));
			const metaPath = join(dir, "sword.png.mcmeta");
			await writeFile(
				metaPath,
				JSON.stringify({
					animation: { frametime: 2, frames: [0, 1] },
				}),
			);
			const { stdout, code } = await runCli([
				"--json",
				"validate",
				input,
				"--mcmeta",
				metaPath,
			]);
			expect(code).toBe(0);
			const body = JSON.parse(stdout) as {
				result: {
					mcmeta: {
						animation: {
							cycleTicks: number;
							cycleMs: number;
							loopClosed: boolean;
						};
					};
					findings: Array<{ code: string; level: string }>;
				};
			};
			const section = body.result.mcmeta.animation;
			expect(section.cycleTicks).toBe(4);
			expect(section.cycleMs).toBe(200);
			expect(section.loopClosed).toBe(false);
			expect(
				body.result.findings.some(
					(f) =>
						f.code === "ANIMATION_LOOP_NOT_CLOSED" && f.level === "warning",
				),
			).toBe(true);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	}, 30_000);

	test("validate rejects a reversed color budget before validating", async () => {
		const dir = await mkdtemp(join(tmpdir(), "mc-asset-validate-"));
		try {
			const input = join(dir, "sword.png");
			await writeFile(input, makePngBytes());
			const { stdout, code } = await runCli([
				"validate",
				input,
				"--min-colors",
				"5",
				"--max-colors",
				"2",
				"--json",
			]);
			expect(code).not.toBe(0);
			const body = JSON.parse(stdout) as { error?: { code?: string } };
			expect(body.error?.code).toBe("INVALID_ARGUMENT");
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	}, 30_000);

	test("validate --json fails a misnamed minecraft asset with exit 3", async () => {
		const dir = await mkdtemp(join(tmpdir(), "mc-asset-validate-"));
		try {
			const input = join(dir, "Sword.PNG");
			await writeFile(input, makePngBytes());
			const before = await readFile(input);
			const { stdout, code } = await runCli([
				"validate",
				input,
				"--profile",
				"minecraft:item",
				"--json",
			]);
			expect(code).toBe(3);
			const envelope = JSON.parse(stdout) as {
				success: boolean;
				error: { code: string };
				result: {
					verdict: string;
					findings: Array<{ code: string; level: string }>;
				};
			};
			expect(envelope.success).toBe(false);
			expect(envelope.error.code).toBe("VALIDATION_FAILED");
			expect(envelope.result.verdict).toBe("fail");
			expect(
				envelope.result.findings.some(
					(f) => f.code === "FILENAME_EXTENSION_NOT_PNG" && f.level === "error",
				),
			).toBe(true);
			// Read-only even on failure: input bytes are untouched.
			expect(await readFile(input)).toEqual(before);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	}, 30_000);

	test("validate Sword.png under minecraft:item fails with PACK_CASE_MISMATCH", async () => {
		const dir = await mkdtemp(join(tmpdir(), "mc-asset-validate-"));
		try {
			const input = join(dir, "Sword.png");
			await writeFile(input, makePngBytes());
			const { stdout, code } = await runCli([
				"validate",
				input,
				"--profile",
				"minecraft:item",
				"--json",
			]);
			expect(code).toBe(3);
			const envelope = JSON.parse(stdout) as {
				success: boolean;
				error: { code: string };
				result: {
					verdict: string;
					findings: Array<{ code: string; level: string }>;
				};
			};
			expect(envelope.success).toBe(false);
			expect(envelope.error.code).toBe("VALIDATION_FAILED");
			expect(envelope.result.verdict).toBe("fail");
			expect(
				envelope.result.findings.some(
					(f) => f.code === "PACK_CASE_MISMATCH" && f.level === "error",
				),
			).toBe(true);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	}, 30_000);

	test("validate sword.png under minecraft:item still passes", async () => {
		const dir = await mkdtemp(join(tmpdir(), "mc-asset-validate-"));
		try {
			const input = join(dir, "sword.png");
			await writeFile(input, makePngBytes());
			const { stdout, code } = await runCli([
				"validate",
				input,
				"--profile",
				"minecraft:item",
				"--json",
			]);
			expect(code).toBe(0);
			const envelope = JSON.parse(stdout) as {
				success: boolean;
				result: { verdict: string };
			};
			expect(envelope.success).toBe(true);
			expect(envelope.result.verdict).toBe("pass");
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	}, 30_000);

	test("validate Sword.png under generic never fails on case", async () => {
		const dir = await mkdtemp(join(tmpdir(), "mc-asset-validate-"));
		try {
			const input = join(dir, "Sword.png");
			await writeFile(input, makePngBytes());
			const { stdout, code } = await runCli(["validate", input, "--json"]);
			expect(code).toBe(0);
			const envelope = JSON.parse(stdout) as {
				success: boolean;
				result: { verdict: string };
			};
			expect(envelope.success).toBe(true);
			expect(envelope.result.verdict).toBe("pass");
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	}, 30_000);

	test("non-png bytes are a tool failure (exit 5), never exit 3", async () => {
		const dir = await mkdtemp(join(tmpdir(), "mc-asset-validate-"));
		try {
			const input = join(dir, "broken.png");
			await writeFile(input, "this is not a PNG file");
			const { stdout, stderr, code } = await runCli(["validate", input]);
			expect(code).toBe(5);
			expect(code).not.toBe(3);
			expect(stdout + stderr).toContain("UNSUPPORTED_IMAGE_FORMAT");
			expect(stdout + stderr).not.toContain("VALIDATION_FAILED");
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	}, 30_000);

	test("missing file is exit 4, never exit 3", async () => {
		const { stdout, stderr, code } = await runCli([
			"validate",
			"/no/such/dir/missing.png",
			"--json",
		]);
		expect(code).toBe(4);
		expect(code).not.toBe(3);
		const envelope = JSON.parse(stdout) as {
			success: boolean;
			error: { code: string };
		};
		expect(envelope.success).toBe(false);
		expect(envelope.error.code).toBe("FILESYSTEM_ERROR");
		expect(stdout + stderr).not.toContain("VALIDATION_FAILED");
	}, 30_000);

	test("human output prints the verdict line", async () => {
		const dir = await mkdtemp(join(tmpdir(), "mc-asset-validate-"));
		try {
			const good = join(dir, "good.png");
			await writeFile(good, makePngBytes());
			const passed = await runCli(["validate", good]);
			expect(passed.code).toBe(0);
			expect(passed.stdout).toContain("verdict: pass");
			const bad = join(dir, "bad.webp");
			await writeFile(bad, makePngBytes());
			const failed = await runCli([
				"validate",
				bad,
				"--profile",
				"minecraft:block",
			]);
			expect(failed.code).toBe(3);
			expect(failed.stdout + failed.stderr).toContain("verdict: fail");
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	}, 30_000);

	test("unknown profile is exit 2", async () => {
		const dir = await mkdtemp(join(tmpdir(), "mc-asset-validate-"));
		try {
			const input = join(dir, "sword.png");
			await writeFile(input, makePngBytes());
			const { stdout, stderr, code } = await runCli([
				"validate",
				input,
				"--profile",
				"minecraft:armor",
			]);
			expect(code).toBe(2);
			expect(stdout + stderr).toContain("INVALID_PROFILE");
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	}, 30_000);
});
