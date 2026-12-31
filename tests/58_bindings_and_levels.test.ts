import { createLogger, Logger } from "../src/index.node.js";
import { jsonStringifyValue, renderJson, toFlatJsonObject } from "../src/render/json.js";

const capture = { stack: { capture: "off" as const } };

function jsonLine(logObj: unknown, logger: Logger<unknown>): string {
  return renderJson(logObj as never, logger.settings);
}

describe("bindings", () => {
  test("bound fields appear on every call shape", () => {
    const logger = new Logger({ type: "hidden", ...capture, bindings: { tenant: "acme", region: "eu" } });
    const shapes = [
      logger.info("bare message"),
      logger.info("message", { fields: true }),
      logger.info({ single: "object" }),
      logger.info({ fields: true }, "pino shape"),
    ];
    for (const logObj of shapes) {
      const line = jsonLine(logObj, logger);
      expect(line).toContain('"tenant":"acme"');
      expect(line).toContain('"region":"eu"');
    }
  });

  test("per-call fields win over bindings on every shape", () => {
    const logger = new Logger({ type: "hidden", ...capture, bindings: { env: "prod" } });
    const cases = [logger.info({ env: "override" }), logger.info("msg", { env: "override" }), logger.info({ env: "override" }, "msg")];
    for (const logObj of cases) {
      const line = jsonLine(logObj, logger);
      expect(line).toContain('"env":"override"');
      expect(line).not.toContain('"env":"prod"');
    }
  });

  test("several colliding keys are all overridden per call and the logger's own bindings stay intact", () => {
    const logger = new Logger({ type: "hidden", ...capture, bindings: { env: "prod", region: "eu", tenant: "acme" } });
    const cases = [logger.info("msg", { env: "override", region: "us" }), logger.info({ env: "override", region: "us" }, "msg")];
    for (const logObj of cases) {
      const parsed = JSON.parse(jsonLine(logObj, logger)) as Record<string, unknown>;
      expect(parsed).toMatchObject({ env: "override", region: "us", tenant: "acme" });
    }
    // Dropping the colliding keys works on a per-call copy: the shared bindings are untouched, so a
    // collision-free call still carries all three.
    expect(logger.settings.bindings).toEqual({ env: "prod", region: "eu", tenant: "acme" });
    expect(JSON.parse(jsonLine(logger.info("plain"), logger))).toMatchObject({ env: "prod", region: "eu", tenant: "acme" });
  });

  test("bindings merge down the sub-logger chain, child keys win", () => {
    const root = new Logger({ type: "hidden", ...capture, bindings: { tenant: "acme", tier: "free" } });
    const child = root.child({ bindings: { requestId: "r-1", tier: "paid" } });
    const grandchild = child.getSubLogger({ name: "gc" });

    const line = jsonLine(grandchild.info("nested"), grandchild as Logger<unknown>);
    expect(line).toContain('"tenant":"acme"');
    expect(line).toContain('"requestId":"r-1"');
    expect(line).toContain('"tier":"paid"');
  });

  test("bindings are masked once with the logger's mask settings", () => {
    const logger = new Logger({
      type: "hidden",
      ...capture,
      mask: { keys: ["password"] },
      bindings: { password: "hunter2", service: "auth" },
    });
    const line = jsonLine(logger.info("login"), logger);
    expect(line).toContain('"password":"[***]"');
    expect(line).toContain('"service":"auth"');
  });

  test("function values in bindings are NOT invoked", () => {
    let invoked = 0;
    const logger = new Logger({
      type: "hidden",
      ...capture,
      bindings: {
        sneaky: () => {
          invoked++;
          return "nope";
        },
        kept: "yes",
      },
    });
    const line = jsonLine(logger.info("call"), logger);
    expect(invoked).toBe(0);
    expect(line).toContain('"kept":"yes"');
    expect(line).not.toContain("nope");
  });

  test("the default logObj still wins over bindings", () => {
    const logger = new Logger<Record<string, unknown>>({ type: "hidden", ...capture, bindings: { source: "bindings" } }, { source: "defaults" });
    const line = jsonLine(logger.info("who wins"), logger as Logger<unknown>);
    expect(line).toContain('"source":"defaults"');
  });

  test("records with bindings keep the planned/object-path byte identity", () => {
    const logger = new Logger({ type: "hidden", ...capture, bindings: { tenant: "acme" } });
    const cases = [logger.info("hello"), logger.info("msg", { fresh: 1 }), logger.info({ a: 1 })];
    for (const logObj of cases) {
      const record = logObj as never;
      expect(renderJson(record, logger.settings)).toBe(jsonStringifyValue(toFlatJsonObject(record, logger.settings)));
    }
  });
});

describe("custom level methods", () => {
  test("addLevel installs a typed method that logs with the canonical name and id", () => {
    const logger = new Logger({ type: "hidden", ...capture }).addLevel("NOTICE", 3.5);
    const logObj = logger.notice("heads up", { detail: 1 });

    const meta = (logObj as Record<string, { logLevelId: number; logLevelName: string }>)?._logMeta;
    expect(meta?.logLevelId).toBe(3.5);
    expect(meta?.logLevelName).toBe("NOTICE");
    const line = jsonLine(logObj, logger);
    expect(line).toContain('"detail":1');
  });

  test("constructor customLevels install methods, and createLogger types them", () => {
    const logger = createLogger({ type: "hidden", ...capture, customLevels: { AUDIT: 7 } });
    const logObj = logger.audit("permission granted");
    const meta = (logObj as Record<string, { logLevelId: number; logLevelName: string }>)?._logMeta;
    expect(meta?.logLevelId).toBe(7);
    expect(meta?.logLevelName).toBe("AUDIT");
  });

  test("lowercase-registered levels resolve case-insensitively for minLevel and isLevelEnabled", () => {
    const logger = new Logger({ type: "hidden", ...capture, customLevels: { audit: 8 }, minLevel: "AUDIT" });
    expect(logger.settings.minLevel).toBe(8);
    expect(logger.isLevelEnabled("AUDIT")).toBe(true);
    expect(logger.isLevelEnabled("audit")).toBe(true);
    expect(logger.info("below")).toBeUndefined();
  });

  test("sub-loggers inherit custom level methods", () => {
    const root = new Logger({ type: "hidden", ...capture, customLevels: { AUDIT: 7 } });
    const child = root.getSubLogger({ name: "child" }) as Logger<unknown> & { audit?: (...args: unknown[]) => unknown };
    expect(typeof child.audit).toBe("function");
    const logObj = child.audit?.("inherited") as Record<string, { logLevelName: string }>;
    expect(logObj?._logMeta?.logLevelName).toBe("AUDIT");
  });

  test("a custom level colliding with a reserved logger member throws at construction", () => {
    // Throwing keeps the type surface honest: the typed method could never be installed.
    expect(() => new Logger({ type: "hidden", ...capture, customLevels: { FLUSH: 5 } })).toThrow(/reserved|collides/);
    expect(() => new Logger({ type: "hidden", ...capture, customLevels: { LOG: 15 } })).toThrow(/collides/);
  });

  test("custom levels differing only by case are rejected", () => {
    expect(() => new Logger({ type: "hidden", ...capture, customLevels: { AUDIT: 7, audit: 8 } })).toThrow(/case/);
    const logger = new Logger({ type: "hidden", ...capture }).addLevel("NOTICE", 3.5);
    expect(() => logger.addLevel("notice", 4)).toThrow(/case/);
  });

  test("bindings colliding with reserved record keys or integer-like names are dropped with a warning", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const logger = new Logger({
        type: "hidden",
        ...capture,
        bindings: { message: "hijack", 2: "positional", _logMeta: "nope", kept: "yes" },
      });
      const line = jsonLine(logger.info("real message"), logger);
      expect(line).toContain('"message":"real message"');
      expect(line).toContain('"kept":"yes"');
      expect(line).not.toContain("hijack");
      expect(line).not.toContain("positional");
      const output = warnSpy.mock.calls.map((call) => String(call[0])).join("\n");
      expect(output).toContain('binding "message" was dropped');
      expect(output).toContain('binding "2" was dropped');
    } finally {
      warnSpy.mockRestore();
    }
  });

  test("production silences the collision and dropped-binding diagnostics without changing behavior", () => {
    const savedNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const logger = new Logger({
        type: "hidden",
        ...capture,
        // "constructor" passes validateCustomLevel but collides with the class constructor member.
        customLevels: { constructor: 9 },
        bindings: { message: "hijack", level: "gold", kept: "yes" },
      });
      // No method was installed over the class constructor; the level still logs via log(id, name, ...).
      expect(typeof (logger as unknown as { constructor: unknown }).constructor).toBe("function");
      const line = jsonLine(logger.log(9, "constructor", "real message"), logger);
      expect(line).toContain('"message":"real message"');
      expect(line).toContain('"kept":"yes"');
      expect(line).not.toContain("hijack");
      expect(warnSpy).not.toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
      if (savedNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = savedNodeEnv;
    }
  });

  test("bindings that the JSON line replaces with its own head keys warn in development", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const warnings = () => warnSpy.mock.calls.map((call) => String(call[0])).filter((message) => message.includes("binding"));
    try {
      const logger = new Logger({ type: "hidden", ...capture, bindings: { level: "gold", levelId: 9, time: "09:30", kept: "yes" } });
      expect(warnings()).toEqual([
        'tslog: binding "level" does not appear in JSON output: the line\'s own "level" wins — rename the binding, or the line\'s key in the json settings.',
        'tslog: binding "levelId" does not appear in JSON output: the line\'s own "levelId" wins — rename the binding, or the line\'s key in the json settings.',
        'tslog: binding "time" does not appear in JSON output: the line\'s own "time" wins — rename the binding, or the line\'s key in the json settings.',
      ]);
      // The warning is all that changes: the line keeps its canonical values and transports still get the fields.
      const record = logger.info("message") as unknown as Record<string, unknown>;
      expect(record).toMatchObject({ level: "gold", levelId: 9, time: "09:30", kept: "yes" });
      expect(JSON.parse(jsonLine(record, logger))).toMatchObject({ level: "INFO", levelId: 3, kept: "yes" });
    } finally {
      warnSpy.mockRestore();
    }
  });

  test("a binding only warns when the JSON line really writes a head key of that name", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const logger = new Logger({
        type: "hidden",
        ...capture,
        json: { levelKey: "severity", levelIdKey: "severityId", numericLevel: false, timeKey: "ts", time: false },
        bindings: { level: "gold", severityId: 9, ts: "09:30" },
      });
      expect(JSON.parse(jsonLine(logger.info("message"), logger))).toMatchObject({ severity: "INFO", level: "gold", severityId: 9, ts: "09:30" });
      expect(warnSpy).not.toHaveBeenCalled();

      // The renamed key is the reserved one now. It is reported once, not again for every sub-logger.
      const renamed = new Logger({ type: "hidden", ...capture, json: { levelKey: "severity" }, bindings: { severity: "high" } });
      renamed.child({ bindings: { requestId: "r-1" } }).child({ name: "db" });
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(String(warnSpy.mock.calls[0][0])).toContain('binding "severity" does not appear in JSON output');
    } finally {
      warnSpy.mockRestore();
    }
  });

  test("bindings stay at the top level when logging a lone Error", () => {
    const logger = new Logger({ type: "hidden", ...capture, bindings: { service: "checkout", region: "eu" } });
    const line = jsonLine(logger.error(new Error("boom")), logger);
    const parsed = JSON.parse(line) as Record<string, unknown>;
    expect(parsed.service).toBe("checkout");
    expect(parsed.region).toBe("eu");
    const error = parsed.error as Record<string, unknown>;
    expect(error.message).toBe("boom");
    expect(error.service).toBeUndefined();
    expect(error.region).toBeUndefined();
  });

  test("hash-censored bindings keep the SAME correlation token down the sub-logger chain", () => {
    const root = new Logger({
      type: "hidden",
      ...capture,
      mask: { keys: ["token"], censor: "hash" },
      bindings: { token: "super-secret" },
    });
    const child = root.getSubLogger({ name: "child" });
    const grandchild = child.getSubLogger({ name: "gc" });

    const extract = (logger: Logger<unknown>): string => {
      const line = jsonLine(logger.info("x"), logger);
      return (JSON.parse(line) as { token: string }).token;
    };
    const rootToken = extract(root as Logger<unknown>);
    expect(rootToken).toMatch(/^\[hash:[0-9a-f]{8}\]$/);
    expect(extract(child as Logger<unknown>)).toBe(rootToken);
    expect(extract(grandchild as Logger<unknown>)).toBe(rootToken);
  });

  test("a drifting (id, name) pair for a registered custom level warns in development", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const logger = new Logger({ type: "hidden", ...capture, customLevels: { AUDIT: 8 } });
      logger.log(3, "AUDIT", "drifting id");
      const output = warnSpy.mock.calls.map((call) => String(call[0])).join("\n");
      expect(output).toContain("does not match the registered id 8");
    } finally {
      warnSpy.mockRestore();
    }
  });

  test("no drift warning when the pair matches or no custom levels exist", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const plain = new Logger({ type: "hidden", ...capture });
      plain.log(3, "INFO", "fine");
      const custom = new Logger({ type: "hidden", ...capture, customLevels: { AUDIT: 8 } });
      custom.log(8, "AUDIT", "fine too");
      expect(warnSpy).not.toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
    }
  });
});
