/**
 * Fallback declarations for the package root — re-exports the universal build.
 *
 * The root `tslog` export picks its entry per runtime condition: `node` loads `./index.node.js`,
 * `browser`/`worker` load `./index.browser.js`, and `deno`/`bun`/`react-native`/`default` load
 * `./index.universal.js`; each condition carries that entry's own declarations. This file's declarations
 * (`dist/types/index.d.ts`) are what type-checkers with no runtime condition resolve (e.g.
 * `moduleResolution: "bundler"` without `customConditions`), so it re-exports
 * {@link import("./index.universal.js")}, matching the `default` entry.
 *
 * Exposed names: `Logger`, `BaseLogger`, the ready-made `log` instance, and all interface/enum types.
 * NOTE (BC11): the v4 `loggerEnvironment` / `createLoggerEnvironment` exports were removed in v5 — the
 * environment is now an injected provider (`src/env/*`), not a module-level singleton.
 */
export * from "./index.universal.js";
