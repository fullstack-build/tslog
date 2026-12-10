import { describe, expect, test } from "vitest";
import type { ILogObjMeta, IMeta } from "../src/index.js";
import { createTestLogger } from "../src/subpaths/testing.js";
import { defaultThrottleKey, throttle } from "../src/subpaths/throttle.js";

// M4.7 — `tslog/throttle`: opt-in dedup middleware. Identical consecutive logs within `windowMs` are
// suppressed (dropped before any transport runs); the suppressed count is surfaced as `repeated: N` on
// the log that ends the run. A fake clock (`now`) makes window timing deterministic.

/** Read the _logMeta block off a captured record (default meta property is "_logMeta"). */
function metaOf(record: ILogObjMeta): IMeta & { repeated?: number } {
  return record._logMeta as IMeta & { repeated?: number };
}

/** A controllable virtual clock for driving `windowMs` without real time. */
function fakeClock(): { now: () => number; advance: (ms: number) => void } {
  let t = 1000;
  return { now: () => t, advance: (ms: number) => void (t += ms) };
}

describe("throttle (M4.7)", () => {
  test("suppresses identical consecutive messages within the window", () => {
    const clock = fakeClock();
    const { logger, logs } = createTestLogger();
    logger.use(throttle({ windowMs: 1000, now: clock.now }));

    logger.warn("rate limited");
    logger.warn("rate limited");
    logger.warn("rate limited");

    // Only the first passed through; the two duplicates were dropped before the capture transport.
    expect(logs).toHaveLength(1);
    expect(metaOf(logs[0]).repeated).toBeUndefined();
  });

  test("surfaces the suppressed count on the next distinct message", () => {
    const clock = fakeClock();
    const { logger, logs } = createTestLogger();
    logger.use(throttle({ windowMs: 1000, now: clock.now }));

    logger.warn("dupe");
    logger.warn("dupe");
    logger.warn("dupe");
    logger.info("something else");

    expect(logs).toHaveLength(2);
    // The run-ending distinct log carries how many copies were swallowed.
    expect(metaOf(logs[1]).repeated).toBe(2);
  });

  test("the same message after the window elapses opens a fresh run and carries the count", () => {
    const clock = fakeClock();
    const { logger, logs } = createTestLogger();
    logger.use(throttle({ windowMs: 1000, now: clock.now }));

    logger.warn("dupe");
    logger.warn("dupe"); // suppressed (count = 1)
    clock.advance(1500); // past the window
    logger.warn("dupe"); // emitted, ends the previous run

    expect(logs).toHaveLength(2);
    expect(metaOf(logs[1]).repeated).toBe(1);
  });

  test("distinct messages all pass through with no repeated field", () => {
    const clock = fakeClock();
    const { logger, logs } = createTestLogger();
    logger.use(throttle({ windowMs: 1000, now: clock.now }));

    logger.info("a");
    logger.info("b");
    logger.info("c");

    expect(logs).toHaveLength(3);
    for (const record of logs) {
      expect(metaOf(record).repeated).toBeUndefined();
    }
  });

  test("structurally-identical object args collapse; a value difference does not", () => {
    const clock = fakeClock();
    const { logger, logs } = createTestLogger();
    logger.use(throttle({ windowMs: 1000, now: clock.now }));

    logger.warn("disk", { pct: 92, host: "a" });
    logger.warn("disk", { host: "a", pct: 92 }); // same content, different key order → suppressed
    logger.warn("disk", { pct: 93, host: "a" }); // different value → distinct, passes

    expect(logs).toHaveLength(2);
    expect(metaOf(logs[1]).repeated).toBe(1);
  });

  test("different nested dates pass through while equal timestamps collapse", () => {
    const clock = fakeClock();
    const { logger, logs } = createTestLogger();
    logger.use(throttle({ windowMs: 1000, now: clock.now }));

    logger.info({ at: new Date(1234) }, "completed");
    logger.info({ at: new Date(1234) }, "completed");
    logger.info({ at: new Date(5678) }, "completed");

    expect(logs).toHaveLength(2);
    expect(metaOf(logs[1]).repeated).toBe(1);
  });

  test("logs differing only in a nested Error both pass while identical ones collapse", () => {
    const clock = fakeClock();
    const { logger, logs } = createTestLogger();
    logger.use(throttle({ windowMs: 1000, now: clock.now }));

    logger.error("job failed", { err: new Error("timeout") });
    logger.error("job failed", { err: new Error("timeout") }); // same name + message → suppressed
    logger.error("job failed", { err: new Error("connection refused") });
    logger.error("job failed", { err: new TypeError("connection refused") });

    expect(logs).toHaveLength(3);
    expect(metaOf(logs[1]).repeated).toBe(1);
    expect(metaOf(logs[2]).repeated).toBeUndefined();
  });

  test("off by default — no throttle middleware means no effect", () => {
    const { logger, logs } = createTestLogger();

    logger.warn("dupe");
    logger.warn("dupe");
    logger.warn("dupe");

    expect(logs).toHaveLength(3);
    for (const record of logs) {
      expect(metaOf(record).repeated).toBeUndefined();
    }
  });

  test("a window after a run with no suppression carries no count", () => {
    const clock = fakeClock();
    const { logger, logs } = createTestLogger();
    logger.use(throttle({ windowMs: 1000, now: clock.now }));

    logger.info("x"); // run with 0 suppressed
    logger.info("y"); // ends it — nothing was suppressed, so no repeated

    expect(logs).toHaveLength(2);
    expect(metaOf(logs[1]).repeated).toBeUndefined();
  });

  test("a custom key() controls what counts as identical", () => {
    const clock = fakeClock();
    const { logger, logs } = createTestLogger();
    // Key on the first arg only → volatile second args are ignored for dedup.
    logger.use(throttle({ windowMs: 1000, now: clock.now, key: (ctx) => String(ctx.args[0]) }));

    logger.warn("same", 1);
    logger.warn("same", 2); // suppressed despite differing second arg
    logger.info("done");

    expect(logs).toHaveLength(2);
    expect(metaOf(logs[1]).repeated).toBe(1);
  });

  test("a non-positive windowMs disables suppression entirely", () => {
    const { logger, logs } = createTestLogger();
    logger.use(throttle({ windowMs: 0 }));

    logger.warn("dupe");
    logger.warn("dupe");

    expect(logs).toHaveLength(2);
    for (const record of logs) {
      expect(metaOf(record).repeated).toBeUndefined();
    }
  });

  test("defaultThrottleKey distinguishes by level and args", () => {
    const base = { args: ["hi"], settings: {} as never, meta: {}, logLevelName: "INFO" };
    const infoKey = defaultThrottleKey({ ...base, logLevelId: 3 } as never);
    const warnKey = defaultThrottleKey({ ...base, logLevelId: 4 } as never);
    const otherArgs = defaultThrottleKey({ ...base, logLevelId: 3, args: ["bye"] } as never);

    expect(infoKey).toBe(defaultThrottleKey({ ...base, logLevelId: 3 } as never));
    expect(infoKey).not.toBe(warnKey);
    expect(infoKey).not.toBe(otherArgs);
  });

  // ── defaultThrottleKey: exhaustive per-argument digest ────────────────────────────────────────────
  // digest() reduces each argument to a short tag by type. These pin every scalar/well-known branch so
  // two calls differing only in that arg's TYPE or VALUE yield distinct keys (and identical ones collapse).
  describe("defaultThrottleKey digest per argument type", () => {
    const keyFor = (arg: unknown): string => defaultThrottleKey({ logLevelId: 3, args: [arg] } as never);

    test("null vs undefined vs missing are all distinct tags", () => {
      const nullKey = keyFor(null);
      const undefKey = keyFor(undefined);
      // A zero-arg call digests to just the level prefix — distinct from an explicit null/undefined arg.
      const missingKey = defaultThrottleKey({ logLevelId: 3, args: [] } as never);
      // Distinct primitives must not collide; each is stable against itself.
      expect(nullKey).toBe(keyFor(null));
      expect(undefKey).toBe(keyFor(undefined));
      expect(nullKey).not.toBe(undefKey);
      expect(nullKey).not.toBe(missingKey);
      expect(undefKey).not.toBe(missingKey);
    });

    test("number, boolean and bigint tag by first letter of typeof + value", () => {
      // number → "n:", boolean → "b:", bigint → "b:" of the value; different types/values → different keys.
      expect(keyFor(42)).toBe(keyFor(42));
      expect(keyFor(42)).not.toBe(keyFor(43));
      expect(keyFor(true)).toBe(keyFor(true));
      expect(keyFor(true)).not.toBe(keyFor(false));
      expect(keyFor(7n)).toBe(keyFor(7n));
      expect(keyFor(7n)).not.toBe(keyFor(8n));
      // number 7 and bigint 7n both stringify to "7" but carry different type prefixes → distinct.
      expect(keyFor(7)).not.toBe(keyFor(7n));
    });

    test("function tags by name; anonymous functions share the empty-name tag", () => {
      function named(): void {}
      const assigned = (): void => {};
      // Named functions are stable and distinct from differently-named ones (an assigned arrow gets its
      // variable name via NamedEvaluation).
      expect(keyFor(named)).toBe(keyFor(named));
      expect(keyFor(named)).not.toBe(keyFor(assigned));
      // Genuinely anonymous functions (no NamedEvaluation → name is "") share the empty-name "fn:" tag.
      const anonymous = [(): void => {}][0];
      const anonymous2 = [(): void => {}][0];
      expect(anonymous.name).toBe("");
      expect(keyFor(anonymous)).toBe(keyFor(anonymous2));
      expect(keyFor(anonymous)).not.toBe(keyFor(named));
    });

    test("symbol tags by its string form", () => {
      const s = Symbol("tag");
      expect(keyFor(s)).toBe(keyFor(s));
      expect(keyFor(Symbol("a"))).not.toBe(keyFor(Symbol("b")));
    });

    test("Error tags by name + message", () => {
      expect(keyFor(new Error("boom"))).toBe(keyFor(new Error("boom")));
      expect(keyFor(new Error("boom"))).not.toBe(keyFor(new Error("bang")));
      expect(keyFor(new TypeError("boom"))).not.toBe(keyFor(new Error("boom")));
    });

    test("Date tags by its epoch time", () => {
      expect(keyFor(new Date(1234))).toBe(keyFor(new Date(1234)));
      expect(keyFor(new Date(1234))).not.toBe(keyFor(new Date(5678)));
    });
  });

  // ── stableStringify: object-digest branches (arrays, depth cap, circular, nested primitives) ────────
  describe("defaultThrottleKey object digest (stableStringify)", () => {
    const keyFor = (arg: unknown): string => defaultThrottleKey({ logLevelId: 3, args: [arg] } as never);

    test("arrays serialize element-wise and by value", () => {
      expect(keyFor([1, 2, 3])).toBe(keyFor([1, 2, 3]));
      expect(keyFor([1, 2, 3])).not.toBe(keyFor([1, 2, 4]));
      // Order matters for arrays (unlike object keys).
      expect(keyFor([1, 2])).not.toBe(keyFor([2, 1]));
    });

    test("object keys are sorted so key order does not affect the digest", () => {
      expect(keyFor({ a: 1, b: 2 })).toBe(keyFor({ b: 2, a: 1 }));
      expect(keyFor({ a: 1, b: 2 })).not.toBe(keyFor({ a: 1, b: 3 }));
    });

    test("nested null and non-string primitives serialize inside objects", () => {
      // Exercises stableStringify's null branch and the `String(value)` path for nested non-strings.
      expect(keyFor({ x: null, y: 5, z: true })).toBe(keyFor({ z: true, y: 5, x: null }));
      expect(keyFor({ x: null })).not.toBe(keyFor({ x: 0 }));
    });

    test("dates inside nested arrays retain their timestamp and type", () => {
      const key = keyFor({ nested: [new Date(1234)] });
      expect(key).toBe(keyFor({ nested: [new Date(1234)] }));
      expect(key).not.toBe(keyFor({ nested: [new Date(5678)] }));
      expect(key).not.toBe(keyFor({ nested: [1234] }));
      expect(key).not.toBe(keyFor({ nested: ["d:1234"] }));
      expect(key).not.toBe(keyFor({ nested: [{}] }));
    });

    test("nested errors tag by name + message, like top-level ones", () => {
      const key = keyFor({ err: new Error("boom") });
      expect(key).toBe(keyFor({ err: new Error("boom") }));
      expect(key).not.toBe(keyFor({ err: new Error("bang") }));
      expect(key).not.toBe(keyFor({ err: new TypeError("boom") }));
      expect(key).not.toBe(keyFor({ err: {} }));
      expect(key).not.toBe(keyFor({ err: 'e:"Error":"boom"' }));
      // Name and message are quoted, so a ":" moving between them cannot collide.
      const split = (name: string, message: string): Error => Object.assign(new Error(message), { name });
      expect(keyFor({ err: split("A:B", "c") })).not.toBe(keyFor({ err: split("A", "B:c") }));
      expect(keyFor(split("A:B", "c"))).not.toBe(keyFor(split("A", "B:c")));
      // Only name + message count, as at the top level: `cause` and own props such as `code` do not.
      expect(key).toBe(keyFor({ err: new Error("boom", { cause: new Error("root") }) }));
      expect(key).toBe(keyFor({ err: Object.assign(new Error("boom"), { code: "E1" }) }));
      expect(keyFor(new Error("boom"))).toBe(keyFor(Object.assign(new Error("boom"), { code: "E1" })));
    });

    test("an error whose message getter throws digests instead of throwing", () => {
      const hostile = (): Error =>
        Object.defineProperty(new Error(), "message", {
          get(): string {
            throw new Error("no message for you");
          },
        });
      expect(keyFor(hostile())).toBe(keyFor(hostile()));
      expect(keyFor({ err: hostile() })).toBe(keyFor({ err: hostile() }));
      expect(keyFor({ err: hostile() })).not.toBe(keyFor({ err: new Error("") }));
    });

    test("an error that references itself through its message terminates", () => {
      const err = new Error("x");
      Object.defineProperty(err, "message", { value: { err } });
      expect(keyFor({ err })).toBe(keyFor({ err }));
    });

    test("nested Map and Set digest their entries in insertion order", () => {
      const map = keyFor({ m: new Map([["a", 1]]) });
      expect(map).toBe(keyFor({ m: new Map([["a", 1]]) }));
      expect(map).not.toBe(keyFor({ m: new Map([["a", 2]]) }));
      expect(map).not.toBe(keyFor({ m: new Map([["b", 1]]) }));
      expect(map).not.toBe(keyFor({ m: new Map() }));
      expect(map).not.toBe(keyFor({ m: {} }));
      expect(map).not.toBe(keyFor({ m: [["a", 1]] }));
      expect(keyFor(new Map([["a", 1]]))).not.toBe(keyFor(new Map([["a", 2]])));
      // Keys are digested by value, so a number key differs from its string form.
      expect(keyFor({ m: new Map([[1, "x"]]) })).not.toBe(keyFor({ m: new Map([["1", "x"]]) }));

      const set = keyFor({ s: new Set([1, 2]) });
      expect(set).toBe(keyFor({ s: new Set([1, 2]) }));
      expect(set).not.toBe(keyFor({ s: new Set([1, 3]) }));
      expect(set).not.toBe(keyFor({ s: new Set([2, 1]) }));
      expect(set).not.toBe(keyFor({ s: [1, 2] }));
      expect(set).not.toBe(keyFor({ s: new Map([[1, 2]]) }));
      expect(keyFor({ s: new Set() })).not.toBe(keyFor({ s: new Map() }));
    });

    test("a Map or Set subclass that overrides iteration still digests its real entries", () => {
      class Opaque<K, V> extends Map<K, V> {
        override forEach(): void {
          throw new Error("no iteration");
        }
      }
      expect(keyFor({ m: new Opaque([["a", 1]]) })).toBe(keyFor({ m: new Map([["a", 1]]) }));
    });

    test("self-containing Map and Set terminate", () => {
      const map = new Map<string, unknown>([["name", "root"]]);
      map.set("self", map);
      const set = new Set<unknown>(["root"]);
      set.add(set);
      expect(keyFor({ map })).toBe(keyFor({ map }));
      expect(keyFor({ set })).toBe(keyFor({ set }));
    });

    test("nested RegExp and URL digest by source + flags and href", () => {
      const re = keyFor({ re: /a+/g });
      expect(re).toBe(keyFor({ re: /a+/g }));
      expect(re).not.toBe(keyFor({ re: /a+/i }));
      expect(re).not.toBe(keyFor({ re: /b+/g }));
      expect(re).not.toBe(keyFor({ re: "/a+/g" }));
      expect(re).not.toBe(keyFor({ re: {} }));

      const url = keyFor({ url: new URL("https://example.com/a") });
      expect(url).toBe(keyFor({ url: new URL("https://example.com/a") }));
      expect(url).not.toBe(keyFor({ url: new URL("https://example.com/b") }));
      expect(url).not.toBe(keyFor({ url: "https://example.com/a" }));
      expect(url).not.toBe(keyFor({ url: {} }));
    });

    test("a nested bigint differs from the equal number", () => {
      expect(keyFor({ n: 1n })).toBe(keyFor({ n: 1n }));
      expect(keyFor({ n: 1n })).not.toBe(keyFor({ n: 1 }));
      expect(keyFor({ n: 1n })).not.toBe(keyFor({ n: 2n }));
      expect(keyFor({ n: 1n })).not.toBe(keyFor({ n: "1n" }));
    });

    test("depth beyond the cap collapses to an ellipsis placeholder", () => {
      // Build a chain 8 levels deep; past depth 6 the digest stops recursing and emits "…".
      const deep = (n: number): unknown => (n === 0 ? "leaf" : { next: deep(n - 1) });
      const a = deep(8);
      const b = deep(8);
      // Both truncate identically at the cap → same key.
      expect(keyFor(a)).toBe(keyFor(b));
      // Two deep objects that differ ONLY beyond the cap collapse to the same digest.
      const c = deep(8);
      const differsPastCap = { next: { next: { next: { next: { next: { next: { next: { next: "OTHER" } } } } } } } };
      expect(keyFor(c)).toBe(keyFor(differsPastCap));
    });

    test("circular references are handled without throwing and tag as [circular]", () => {
      const circular: Record<string, unknown> = { name: "root" };
      circular.self = circular;
      expect(() => keyFor(circular)).not.toThrow();
      // The same shape produces a stable key across calls.
      const circular2: Record<string, unknown> = { name: "root" };
      circular2.self = circular2;
      expect(keyFor(circular)).toBe(keyFor(circular2));
    });
  });
});
