import { readFile } from "fs/promises";
import { existsSync } from "fs";
import path from "path";
import { fileURLToPath } from "url";
import ts from "typescript-6"; // the typescript 7 package has no JS API

// Drift check for the AI-facing docs (llms.txt, RECIPES.md) and the README against
// the real source. These files are hand-curated and not derivable from each other,
// so this asserts cross-file invariants instead of generating one from the other:
// settings examples may only use keys the logger accepts, no v4 setting may appear
// in the AI-facing docs, their masking examples must not conflict, and relative
// links must resolve.
//
// Deterministic and fast — wired into the pre-commit hook (npm run check) and CI.
// Run manually with `npm run check-doc-sync`. Exits non-zero on drift.

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, "..");

const errors = [];
const fail = (msg) => errors.push(msg);

const read = async (rel) => readFile(path.join(rootDir, rel), "utf8");

/** Read the settings the logger accepts from src/core/settings.ts, so this script has no list of its own to go stale. */
const readKnownSettings = (source) => {
  const values = new Map();
  for (const statement of ts.createSourceFile("settings.ts", source, ts.ScriptTarget.Latest, true).statements) {
    if (ts.isVariableStatement(statement)) {
      for (const { name, initializer } of statement.declarationList.declarations) values.set(name.getText(), initializer);
    }
  }
  // `new Set(["a", "b"])` → Set
  const toSet = (node) => new Set(node?.arguments?.[0]?.elements?.map((element) => element.text) ?? []);
  const properties = (name) => values.get(name)?.properties ?? [];
  const topLevel = toSet(values.get("KNOWN_TOP_LEVEL_KEYS"));
  const groups = new Map(properties("KNOWN_GROUP_KEYS").map((p) => [p.name.text, toSet(p.initializer)]));
  const v4Keys = properties("V4_KEY_MIGRATIONS").map((p) => p.name.text);
  if (!topLevel.has("mask") || !groups.get("mask")?.has("keys") || !v4Keys.includes("maskValuesOfKeys")) {
    throw new Error("could not read the known settings from src/core/settings.ts; update this script");
  }
  return { topLevel, groups, v4Keys };
};

/** Fenced code blocks and inline code spans of a Markdown file, with the line each one starts on. */
const codeSnippets = (text) => {
  const snippets = [];
  const lineAt = (index) => text.slice(0, index).split("\n").length;
  const withoutFences = text.replace(/^```([^\n]*)\n([\s\S]*?)^```/gm, (block, language, code, index) => {
    if (/^(ts|js|typescript|javascript|tsx|jsx)\b/.test(language)) snippets.push({ code, line: lineAt(index) + 1 });
    return block.replace(/[^\n]/g, " ");
  });
  for (const match of withoutFences.matchAll(/`([^`\n]+)`/g)) snippets.push({ code: match[1], line: lineAt(match.index), inline: true });
  return snippets;
};

const nameOf = (node) => (node != null && (ts.isIdentifier(node) || ts.isStringLiteral(node)) ? node.text : undefined);

/**
 * Every tslog settings object in the docs: the argument of `new Logger(...)`, `createLogger(...)`,
 * `defineConfig(...)`, `Logger.fromEnv(...)`, `createTestLogger(...)`, `child(...)` and `getSubLogger(...)`,
 * plus an inline snippet that is just one group, such as `mask: { keys }`. Other objects are not settings,
 * whatever their fields are called.
 */
const findSettings = (text, groupNames) => {
  const found = [];
  for (const { code, line, inline } of codeSnippets(text)) {
    const isGroup = inline && new RegExp(`^(${groupNames.join("|")}):\\s*\\{`).test(code);
    const file = ts.createSourceFile("snippet.ts", isGroup ? `({${code}})` : code, ts.ScriptTarget.Latest, true);
    const add = (object, complete) => {
      const at = line + file.getLineAndCharacterOfPosition(object.getStart()).line;
      found.push({ object, line: at, complete });
    };
    const visit = (node) => {
      if (isGroup && ts.isObjectLiteralExpression(node)) {
        add(node, true);
        return;
      }
      if (ts.isNewExpression(node) || ts.isCallExpression(node)) {
        const callee = node.expression;
        const method = ts.isPropertyAccessExpression(callee) ? callee.name.text : undefined;
        const argument = node.arguments?.[0];
        if (argument != null && ts.isObjectLiteralExpression(argument)) {
          const constructs = ["Logger", "createLogger", "defineConfig", "createTestLogger"].includes(nameOf(callee)) || method === "fromEnv";
          // `child` exists in other loggers too, where it takes fields, so only its groups are checked.
          if (constructs || method === "child" || method === "getSubLogger") add(argument, constructs);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  return found;
};

const main = async () => {
  const interfaces = await read("src/interfaces.ts");
  const index = await read("src/index.ts");
  const llms = await read("llms.txt");
  const recipes = await read("RECIPES.md");
  const readme = await read("README.md");

  const { topLevel, groups, v4Keys } = readKnownSettings(await read("src/core/settings.ts"));
  const groupNames = [...groups.keys()];
  const settings = {};

  // 1a. A settings example may only use keys the logger accepts. A wrong key is ignored at runtime, which
  //     for a mask example means that code copied from the docs logs the secret.
  for (const [file, text] of Object.entries({ "llms.txt": llms, "RECIPES.md": recipes, "README.md": readme })) {
    settings[file] = findSettings(text, groupNames);
    if (settings[file].length === 0) fail(`${file} has no settings example (or this script can no longer find them).`);
    for (const { object, line, complete } of settings[file]) {
      for (const property of object.properties) {
        const key = nameOf(property.name);
        if (key == null) continue; // spread or computed
        const knownKeys = groups.get(key);
        if (complete && !topLevel.has(key)) {
          fail(`${file}:${line} uses "${key}", which is not a setting. Known settings: ${[...topLevel].join(", ")}.`);
        } else if (knownKeys != null && property.initializer != null && ts.isObjectLiteralExpression(property.initializer)) {
          for (const inner of property.initializer.properties) {
            const innerKey = nameOf(inner.name);
            if (innerKey != null && !knownKeys.has(innerKey)) {
              fail(`${file}:${line} uses "${key}.${innerKey}", which is not a setting. Known keys: ${[...knownKeys].join(", ")}.`);
            }
          }
        }
      }
    }
  }

  // 1b. The AI-facing docs describe v5 only. A v4 name in them ends up in generated code. The README and the
  //     migration guide may name v4 settings to explain the upgrade.
  for (const [file, text] of Object.entries({ "llms.txt": llms, "RECIPES.md": recipes })) {
    for (const key of v4Keys) {
      // `internalFramePatterns` kept its name inside the `stack` group.
      const isGroupKey = [...groups.values()].some((keys) => keys.has(key));
      // `overwrite` is an ordinary word too, so only its use as a setting counts.
      const usage = key === "overwrite" ? /\boverwrite(:\s*\{|\.\w)/ : new RegExp(`\\b${key}\\b`);
      if (!isGroupKey && usage.test(text)) {
        fail(`${file} mentions the v4 setting "${key}". Use its v5 replacement (see MIGRATION_v4_to_v5.md).`);
      }
    }
  }

  // 2. Imports shown in llms.txt must be real exports of the package entry.
  //    llms.txt advertises: Logger, log, LogLevel, ILogObj.
  const ADVERTISED_EXPORTS = ["Logger", "log", "LogLevel", "ILogObj"];
  // index.ts re-exports interfaces via `export * from "./interfaces.js"`, so a
  // symbol counts as exported if it is exported from index.ts OR interfaces.ts.
  const reExportsInterfaces = /export\s+\*\s+from\s+["']\.\/interfaces(\.js)?["']/.test(index);
  for (const sym of ADVERTISED_EXPORTS) {
    if (!llms.includes(sym)) continue;
    const inIndex = new RegExp(`export\\b[^\\n]*\\b${sym}\\b`).test(index) || new RegExp(`\\b${sym}\\b`).test(index);
    const inInterfaces = reExportsInterfaces && new RegExp(`export\\b[^\\n]*\\b${sym}\\b`).test(interfaces);
    if (!inIndex && !inInterfaces) {
      fail(`llms.txt advertises import "${sym}" but it is not an export of src/index.ts (directly or via interfaces re-export).`);
    }
  }

  // 3. Masking key-list examples must not conflict between the two docs: the first `mask: { keys: [...] }`
  //    of each file has to share at least one key, so generated code is uniform.
  const extractMaskKeys = (file) => {
    const property = (object, name) => object.properties.find((p) => nameOf(p.name) === name)?.initializer;
    for (const { object } of settings[file]) {
      const mask = property(object, "mask");
      const keys = mask != null && ts.isObjectLiteralExpression(mask) ? property(mask, "keys") : undefined;
      if (keys != null && ts.isArrayLiteralExpression(keys)) return keys.elements.map((element) => element.text);
    }
    fail(`${file} has no \`mask: { keys: [...] }\` example (or this script can no longer find it).`);
    return [];
  };
  const llmsKeys = extractMaskKeys("llms.txt");
  const recipeKeys = extractMaskKeys("RECIPES.md");
  if (llmsKeys.length > 0 && recipeKeys.length > 0 && !llmsKeys.some((key) => recipeKeys.includes(key))) {
    fail(
      `mask.keys examples in llms.txt and RECIPES.md share no keys ` +
        `(llms.txt: [${llmsKeys.join(", ")}] vs RECIPES.md: [${recipeKeys.join(", ")}]). ` +
        `Keep the examples consistent so generated code is uniform.`
    );
  }

  // 4. Relative links in llms.txt must resolve on disk. Covers both markdown
  //    links `[text](./path)` and bare `./path` references (llms.txt uses both).
  const relLinks = new Set([
    ...[...llms.matchAll(/\]\((\.\/[^)\s]+)\)/g)].map((m) => m[1]),
    ...[...llms.matchAll(/(?<![([])(\.\/[^\s)]+)/g)].map((m) => m[1]),
  ]);
  for (const link of relLinks) {
    const target = path.join(rootDir, link.replace(/^\.\//, ""));
    if (!existsSync(target)) {
      fail(`llms.txt has a broken relative link: ${link} (resolved to ${path.relative(rootDir, target)}, which does not exist).`);
    }
  }

  if (errors.length > 0) {
    console.error(`check-doc-sync: ${errors.length} issue(s) found:\n`);
    for (const e of errors) console.error(`  • ${e}\n`);
    console.error("Fix the docs (llms.txt / RECIPES.md / README.md) so they match the source, then re-run.");
    if (globalThis.process) globalThis.process.exitCode = 1;
    return;
  }

  console.log("check-doc-sync: llms.txt, RECIPES.md and README.md are in sync with the source.");
};

main().catch((error) => {
  console.error("check-doc-sync failed to run:", error);
  if (globalThis.process) globalThis.process.exitCode = 1;
});
