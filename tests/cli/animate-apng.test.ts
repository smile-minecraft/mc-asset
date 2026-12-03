import { test } from "bun:test";
import { ANIMATE_APNG_CASES } from "./animate-apng-cases.ts";

for (const entry of ANIMATE_APNG_CASES) {
	test(entry.name, () => entry.run(), 60_000);
}
