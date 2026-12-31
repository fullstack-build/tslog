/** Whether the tests run on real Bun, not only in a test that simulates it. */
export const isBun = process.versions.bun != null;

/**
 * The global object, for tests that simulate another runtime by removing or replacing globals. On Bun the
 * global `Bun` can't be changed and trying to throws, so there these two steps leave it in place. A test
 * whose result depends on `Bun` being gone needs `skipIf(isBun)`.
 */
export const globalAny: Record<string, unknown> = isBun
  ? new Proxy({} as Record<string, unknown>, {
      get: (_target, key) => Reflect.get(globalThis, key),
      has: (_target, key) => Reflect.has(globalThis, key),
      set: (_target, key, value) => Reflect.set(globalThis, key, value) || key === "Bun",
      deleteProperty: (_target, key) => Reflect.deleteProperty(globalThis, key) || key === "Bun",
    })
  : (globalThis as Record<string, unknown>);
