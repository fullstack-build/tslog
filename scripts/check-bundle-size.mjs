#!/usr/bin/env node
/**
 * Bundle-size budget check (S1). Bundles representative entry usages straight from `src/` with esbuild
 * (minified ESM, browser platform — the same treatment a user's bundler applies) and fails when the
 * gzipped output exceeds its budget. Guards three promises:
 *
 *  - `tslog/lite` stays the smallest possible leveled console (its methods are bound native
 *    `console.*` functions; nothing from the full pipeline may leak in);
 *  - `tslog/slim` stays a genuinely small structured logger (masking, pretty, the inspect polyfill,
 *    stack parsing, and the JSON line-plan compiler must all remain tree-shaken out);
 *  - the full browser entry does not creep.
 *
 * Budgets have headroom over the measured sizes at introduction (lite ~0.8KB, slim ~9.3KB, full
 * ~19.6KB); bump them CONSCIOUSLY in a commit that explains the growth, never to make a red check
 * pass.
 *
 * `--json` prints only the gzipped bytes per probe, for the landing page.
 */
import { build } from "esbuild";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// Entry paths are interpolated into a generated source file: forward slashes only, or Windows
// backslashes would be consumed as string-escape sequences by the bundler's parser.
const entryPath = (relative) => join(root, relative).replaceAll("\\", "/");

const PROBES = [
  {
    id: "lite",
    name: "tslog/lite (createLiteLogger, sub-logger)",
    budgetGzipBytes: 1_024,
    entry: `
      import { createLiteLogger } from "${entryPath("src/subpaths/lite.ts")}";
      const log = createLiteLogger({ name: "probe", minLevel: "INFO" });
      log.getSubLogger({ name: "child" }).info("hi", { a: 1 });
    `,
  },
  {
    id: "slim",
    name: "tslog/slim (Logger, json)",
    // 10_500 -> 11_000: errors nested in fields are serialized instead of dropped; measured 10_486 locally.
    // 11_000 -> 11_500: the own properties of an error are chosen by `errors.fields`; measured 10_850 locally.
    // 11_500 -> 12_000: per-child serializers for Fastify and a warning for dropped reserved fields; measured 11_566 locally.
    budgetGzipBytes: 12_000,
    entry: `
      import { Logger } from "${entryPath("src/subpaths/slim.ts")}";
      const log = new Logger({ bindings: { service: "probe" } });
      log.info("hi", { a: 1 });
    `,
  },
  {
    id: "full",
    name: "tslog (browser entry, Logger, json)",
    // 21_500 -> 21_800: ansiToCssConsoleFormat (errors rendered as %c CSS on the browser console path).
    // 21_800 -> 22_200: MaskingEngine.maskError (logged Errors are cloned and masked instead of passed through).
    // 22_200 -> 22_400: esbuild 0.28 emits TS parameter properties as class field declarations (ES2022
    // define semantics, as tsc does); no source change, and CI had measured exactly 22_200 before it.
    // 22_400 -> 23_000: pretty.placeholders (custom template tokens resolved in buildPrettyMeta) and the
    // settings validation for them and for unknown pretty.styles keys; measured 22_780.
    // 23_000 -> 23_500: hex colors in pretty.styles (CSS, 24-bit ANSI, and decoding those back to CSS for
    // error blocks) plus masking of toJSON() results (#394, #395); measured 23_234 locally.
    // 23_500 -> 24_500: mask settings without effect are reported in production, and masking
    // changes; measured 23_726 locally.
    // 24_500 -> 26_000: `errors.fields` for direct, nested and contained errors in JSON and pretty output, which
    // needs its own pass over logged objects before they are inspected; measured 25_270 locally.
    // 26_000 -> 26_500: the same child serializers and warning as above; measured 25_955 locally.
    // 26_500 -> 27_000: class instances in the default log object stay usable when a mask is set, and serialized
    // errors follow `errors.fields` and `mask.paths`; measured 26_970 locally.
    budgetGzipBytes: 27_500,
    entry: `
      import { Logger } from "${entryPath("src/index.browser.ts")}";
      const log = new Logger({ type: "json" });
      log.info("hi", { a: 1 });
    `,
  },
];

const workDir = mkdtempSync(join(tmpdir(), "tslog-size-"));
let failed = false;
const json = process.argv.includes("--json");
const sizes = {};

try {
  for (const probe of PROBES) {
    const entryFile = join(workDir, "entry.ts");
    writeFileSync(entryFile, probe.entry);
    const result = await build({
      entryPoints: [entryFile],
      bundle: true,
      minify: true,
      format: "esm",
      platform: "browser",
      write: false,
      treeShaking: true,
      absWorkingDir: root,
      logLevel: "silent",
    });
    const minified = result.outputFiles[0].contents;
    const gzip = gzipSync(minified, { level: 9 }).length;
    const overBudget = gzip > probe.budgetGzipBytes;
    failed ||= overBudget;
    sizes[probe.id] = gzip;
    if (json) continue;
    const status = overBudget ? "OVER BUDGET" : "ok";
    console.log(
      `${status.padEnd(12)} ${probe.name}: ${(minified.length / 1024).toFixed(1)}KB min, ${(gzip / 1024).toFixed(2)}KB gzip (budget ${(probe.budgetGzipBytes / 1024).toFixed(2)}KB)`,
    );
  }
} finally {
  rmSync(workDir, { recursive: true, force: true });
}

if (json) {
  console.log(JSON.stringify(sizes));
  process.exit(0);
}
if (failed) {
  console.error("\ncheck-bundle-size: a probe exceeded its gzip budget — see above.");
  process.exit(1);
}
console.log("check-bundle-size: all probes within budget.");
