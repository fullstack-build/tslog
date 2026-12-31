/**
 * Refreshes everything the landing page says about tslog that can be measured:
 *
 *  - src/landing/captures.json: what the built library prints for every demo in src/landing/demos
 *    (and run.ts in every folder there)
 *  - src/landing/facts.json: gzipped bundle sizes
 *
 * The version, the Node.js requirement and the dependency count are read from package.json during the docs build.
 * The pre-commit hook runs this after building the library, and the deploy runs it again: `npm run update-landing`.
 */
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const demos = resolve(here, "../src/landing/demos");

// A throwaway project, so paths read "src/develop.ts" the way they do in a user's app.
const project = realpathSync(mkdtempSync(join(tmpdir(), "tslog-demos-")));
mkdirSync(join(project, "src"));
mkdirSync(join(project, "node_modules"));
symlinkSync(root, join(project, "node_modules/tslog"));
writeFileSync(join(project, "package.json"), '{"type":"module"}');
// The ship demo posts to a placeholder URL. Answer it locally so capturing never touches the network.
writeFileSync(join(project, "offline.mjs"), "globalThis.fetch = async () => new Response(null, { status: 204 });");

/** Runs one demo and returns its output with everything that varies between machines and runs replaced. */
function capture(entry) {
  const folder = entry.isDirectory();
  cpSync(join(demos, entry.name), folder ? join(project, "src") : join(project, "src", entry.name), { recursive: true });
  // A folder is a real server that calls itself, so it needs fetch.
  const args = folder ? ["src/run.ts"] : ["--import", "./offline.mjs", `src/${entry.name}`];
  const out = execFileSync(process.execPath, args, {
    cwd: project,
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, FORCE_COLOR: "1", NO_COLOR: undefined, NODE_ENV: "development" },
  });
  let tick = 0;
  return (
    out
      .replaceAll(hostname(), "api-7f9c4")
      .replaceAll(`"runtimeVersion":"${process.versions.node}"`, '"runtimeVersion":"24.15.0"')
      .replace(/\d{4}-\d\d-\d\d([ T])\d\d:\d\d:\d\d\.\d{3}/g, (_, sep) => `2027-01-04${sep}09:24:07.${String(312 + 3 * Math.floor(tick++ / (sep === "T" ? 2 : 1))).padStart(3, "0")}`)
      // Node's own module-loader frames say nothing about the app.
      .replace(/\n {2}•(?:(?!\n {2}•)[\s\S])*?node:internal[^\n]*/g, "")
      .trimEnd()
  );
}

const captures = {};
try {
  for (const entry of readdirSync(demos, { withFileTypes: true })) captures[basename(entry.name, ".ts")] = capture(entry);

  // The page tells the story of these thirteen lines in this order. A busy machine can mix up two requests, so try again.
  // biome-ignore lint/suspicious/noControlCharactersInRegex: ESC starts every ANSI sequence
  const order = () => [...captures.request.matchAll(/^(?:\u001b\[\d+m)*req_(\d)/gm)].map((m) => m[1]).join("");
  const request = readdirSync(demos, { withFileTypes: true }).find((e) => e.name === "request");
  for (let tries = 0; order() !== "1122112211222"; tries++) {
    if (tries === 5) throw new Error(`The two requests keep interleaving as ${order()}, so the story on the page no longer matches.`);
    captures.request = capture(request);
  }
} finally {
  rmSync(project, { recursive: true, force: true });
}

// What the page points at in the output. If tslog stops printing one of these, the text around it needs a rewrite.
const expected = {
  develop: ["src/develop.ts:10", "PaymentError"],
  hello: ["src/hello.ts:4", "Hello world"],
  mask: ["password: '[***]'", "header: '[***]'", "apiKey: '[***]'"],
  ship: ['"level":'],
  line: ['"card":"[***]"', '"requestId":"req_2"', '"region":"eu-1"'],
  request: ["src/checkout.ts:9", "order failed with 500", "src/db.ts:9", "src/orders.ts:12", "UNIQUE constraint failed", "[***]"],
};
for (const [demo, parts] of Object.entries(expected)) {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: ESC starts every ANSI sequence
  const text = captures[demo]?.replace(/\u001b\[\d+m/g, "") ?? "";
  for (const part of parts) if (!text.includes(part)) throw new Error(`The ${demo} demo no longer prints ${part}. Update the demo or the landing page.`);
}

const sizes = JSON.parse(execFileSync(process.execPath, [join(root, "scripts/check-bundle-size.mjs"), "--json"], { encoding: "utf-8" }));
const kb = (name) => Math.round(sizes[name] / 1024);
writeFileSync(resolve(here, "../src/landing/facts.json"), `${JSON.stringify({ fullKB: kb("full"), slimKB: kb("slim") }, null, 2)}\n`);
writeFileSync(resolve(here, "../src/landing/captures.json"), `${JSON.stringify(captures, null, 2)}\n`);
console.log(`Landing page data is up to date: ${Object.keys(captures).join(", ")} and bundle sizes`);
