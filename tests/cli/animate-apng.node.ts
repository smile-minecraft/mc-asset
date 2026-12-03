import { test } from "node:test";
import { ANIMATE_APNG_CASES } from "./animate-apng-cases.ts";

for (const entry of ANIMATE_APNG_CASES) {
	test(entry.name, { timeout: 60_000 }, () => entry.run());
}
