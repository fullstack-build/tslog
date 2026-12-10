import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

// The root `tslog` export picks a different entry per runtime (node / browser / universal), and each entry exports a
// different environment factory (`createNodeEnvironment`, `createBrowserEnvironment`, `createUniversalEnvironment`).
// TypeScript must resolve the declaration file of the entry that actually loads; otherwise a Node project type-checks
// `createUniversalEnvironment` (undefined at runtime) and rejects the documented `createNodeEnvironment` import.

const rootDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const packageJsonPath = join(rootDir, "package.json");
const typesDir = join(rootDir, "dist", "types");

// tsconfig.types.json emits dist/types/<name>.d.ts from src/<name>.ts, so a declaration file "exists" only if its source does.
function declarationWouldBeBuilt(file: string): boolean {
  return (
    file.startsWith(`${typesDir}/`) && file.endsWith(".d.ts") && existsSync(join(rootDir, "src", `${file.slice(typesDir.length + 1, -".d.ts".length)}.ts`))
  );
}

function resolveRootTypes(options: ts.CompilerOptions): string | undefined {
  const host: ts.ModuleResolutionHost = {
    // Resolution only; dist/ need not be built.
    fileExists: (file) => file === packageJsonPath || declarationWouldBeBuilt(file),
    readFile: (file) => (file === packageJsonPath ? readFileSync(file, "utf8") : undefined),
  };
  // Self-reference from an ESM consumer inside the package resolves through the same `exports` map users get.
  const { resolvedModule } = ts.resolveModuleName("tslog", join(rootDir, "tests", "consumer.mts"), options, host, undefined, undefined, ts.ModuleKind.ESNext);
  return resolvedModule?.resolvedFileName.slice(typesDir.length + 1);
}

function entryOf(js: string): string | undefined {
  return /^\.\/dist\/esm\/(index\.[a-z]+)\.js$/.exec(js)?.[1];
}

describe("package.json root export types", () => {
  const nodenext = { module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext };
  const bundler = { module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler };
  const rootExport = JSON.parse(readFileSync(packageJsonPath, "utf8")).exports["."] as Record<string, unknown>;

  test("Node (module/moduleResolution nodenext) gets the Node entry's declarations", () => {
    expect(resolveRootTypes(nodenext)).toBe("index.node.d.ts");
  });

  test("browser builds (customConditions: browser) get the browser entry's declarations", () => {
    expect(resolveRootTypes({ ...bundler, customConditions: ["browser"] })).toBe("index.browser.d.ts");
  });

  test("React Native (customConditions: react-native) gets the universal entry's declarations", () => {
    expect(resolveRootTypes({ ...bundler, customConditions: ["react-native"] })).toBe("index.universal.d.ts");
  });

  test.each([
    ["worker", "index.browser.d.ts"],
    ["deno", "index.universal.d.ts"],
    ["bun", "index.universal.d.ts"],
  ])("customConditions: %s gets %s", (condition, expected) => {
    expect(resolveRootTypes({ ...bundler, customConditions: [condition] })).toBe(expected);
  });

  test("Bun on nodenext gets the universal declarations once customConditions names bun", () => {
    expect(resolveRootTypes({ ...nodenext, customConditions: ["bun"] })).toBe("index.universal.d.ts");
  });

  test("bundlers without a runtime condition fall back to the universal declarations", () => {
    expect(resolveRootTypes(bundler)).toBe("index.d.ts");
  });

  test("each runtime condition's declarations belong to the entry it loads, and that entry has a source file", () => {
    const nested = Object.entries(rootExport).filter(([, target]) => typeof target === "object");
    expect(nested.map(([condition]) => condition)).toEqual(["browser", "worker", "deno", "bun", "node", "react-native"]);
    for (const [condition, target] of nested) {
      const { types, default: js } = target as { types: string; default: string };
      const entry = entryOf(js);
      expect(entry, condition).toBeDefined();
      expect(types, condition).toBe(`./dist/types/${entry}.d.ts`);
      expect(existsSync(join(rootDir, "src", `${entry}.ts`)), condition).toBe(true);
    }
  });

  test("the root fallback pairs index.d.ts with the universal entry, which src/index.ts re-exports", () => {
    expect(Object.keys(rootExport).slice(-2)).toEqual(["types", "default"]);
    expect(rootExport.types).toBe("./dist/types/index.d.ts");
    expect(entryOf(rootExport.default as string)).toBe("index.universal");
    expect(readFileSync(join(rootDir, "src", "index.ts"), "utf8")).toMatch(/^export \* from "\.\/index\.universal\.js";$/m);
  });
});
