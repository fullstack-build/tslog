import { readFileSync } from "node:fs";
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

function resolveRootTypes(options: ts.CompilerOptions): string | undefined {
  const host: ts.ModuleResolutionHost = {
    // Resolution only; dist/ need not be built, so every declaration file under dist/types counts as present.
    fileExists: (file) => file === packageJsonPath || (file.startsWith(typesDir) && file.endsWith(".d.ts")),
    readFile: (file) => (file === packageJsonPath ? readFileSync(file, "utf8") : undefined),
  };
  // Self-reference from an ESM consumer inside the package resolves through the same `exports` map users get.
  const { resolvedModule } = ts.resolveModuleName("tslog", join(rootDir, "tests", "consumer.mts"), options, host, undefined, undefined, ts.ModuleKind.ESNext);
  return resolvedModule?.resolvedFileName.slice(typesDir.length + 1);
}

describe("package.json root export types", () => {
  const nodenext = { module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext };
  const bundler = { module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler };

  test("Node (module/moduleResolution nodenext) gets the Node entry's declarations", () => {
    expect(resolveRootTypes(nodenext)).toBe("index.node.d.ts");
  });

  test("browser builds (customConditions: browser) get the browser entry's declarations", () => {
    expect(resolveRootTypes({ ...bundler, customConditions: ["browser"] })).toBe("index.browser.d.ts");
  });

  test("React Native (customConditions: react-native) gets the universal entry's declarations", () => {
    expect(resolveRootTypes({ ...bundler, customConditions: ["react-native"] })).toBe("index.universal.d.ts");
  });

  test("bundlers without a runtime condition fall back to the universal declarations", () => {
    expect(resolveRootTypes(bundler)).toBe("index.d.ts");
  });
});
