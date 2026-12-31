import type { ILogObj, ILogObjMeta, ISettingsParam } from "../src/index.node.js";
import { Logger } from "../src/index.node.js";

/**
 * Contract with projects that embed tslog behind their own logger: a subclass with an overridden
 * `getSubLogger`, `type: "hidden"`, and transports that read the RAW record and serialize it themselves.
 * Everything asserted here is read by real downstream code, so a failure means a breaking change, even
 * when the rendered output of tslog itself is unchanged.
 */

type Fields = ILogObj;
type Settings = ISettingsParam<Fields>;
type RawRecord = Record<string, unknown> & { _meta: Record<string, unknown> };

/** Make a level live: read through a getter on every call instead of copied once. */
function inheritLevel(logger: Logger<Fields>, getLevel: () => number): void {
  let resolve = getLevel;
  Object.defineProperty(logger.settings, "minLevel", {
    configurable: true,
    enumerable: true,
    get: () => resolve(),
    set: (level: number) => {
      resolve = () => level;
    },
  });
}

class AppLogger extends Logger<Fields> {
  override getSubLogger(settings?: Settings, logObj?: Fields): Logger<Fields> {
    const minLevel = settings?.minLevel ?? this.settings.minLevel;
    const child = super.getSubLogger({ ...settings, minLevel: minLevel === Number.POSITIVE_INFINITY ? 6 : minLevel }, logObj);
    if (settings?.minLevel == null) {
      inheritLevel(child, () => this.settings.minLevel);
    }
    return child;
  }
}

function setup(): { logger: AppLogger; records: RawRecord[]; formatted: string[]; level: { current: number } } {
  const records: RawRecord[] = [];
  const formatted: string[] = [];
  const level = { current: 3 };
  const logger = new AppLogger({ name: "app", type: "hidden", mask: { keys: [] }, meta: { property: "_meta" }, minLevel: 6 });
  inheritLevel(logger, () => level.current);
  logger.attachTransport({
    format: () => "",
    write: (record: Fields & ILogObjMeta, line: string) => {
      records.push(record as unknown as RawRecord);
      formatted.push(line);
    },
  });
  return { logger, records, formatted, level };
}

/** The downstream way to read positional arguments: every integer key, in numeric order. */
function positionalArgs(record: RawRecord): unknown[] {
  return Object.entries(record)
    .filter(([key]) => /^\d+$/.test(key))
    .sort((a, b) => Number(a[0]) - Number(b[0]))
    .map(([, value]) => value);
}

describe("downstream contract: subclass, hidden type and raw records", () => {
  test("construction and logging print nothing, in development and in production", () => {
    const savedNodeEnv = process.env.NODE_ENV;
    const spies = [
      ...(["log", "info", "warn", "error", "debug", "trace"] as const).map((method) => vi.spyOn(console, method).mockImplementation(() => undefined)),
      vi.spyOn(process.stdout, "write").mockImplementation(() => true),
      vi.spyOn(process.stderr, "write").mockImplementation(() => true),
    ];
    try {
      for (const env of ["development", "production"]) {
        process.env.NODE_ENV = env;
        const { logger, records } = setup();
        logger.getSubLogger({ name: "child", prefix: ["child"] }).info("message", { a: 1 });
        logger.error(new Error("boom"));
        expect(records).toHaveLength(2);
      }
      for (const spy of spies) {
        expect(spy).not.toHaveBeenCalled();
      }
    } finally {
      for (const spy of spies) {
        spy.mockRestore();
      }
      if (savedNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = savedNodeEnv;
    }
  });

  test("sub-loggers keep the subclass, its override and the transports of the parent", () => {
    const { logger, records } = setup();
    const child = logger.getSubLogger({ name: "child" });
    const grandchild = child.getSubLogger({ name: "grandchild" });
    expect(child).toBeInstanceOf(AppLogger);
    expect(grandchild).toBeInstanceOf(AppLogger);
    grandchild.info("message");
    expect(records).toHaveLength(1);
    expect(records[0]._meta).toMatchObject({ name: "grandchild", parentNames: ["app", "child"] });
  });

  test("a level installed as a getter on settings is read on every call, through the whole chain", () => {
    const { logger, records, level } = setup();
    const child = logger.getSubLogger({ name: "child" });
    const grandchild = child.getSubLogger({ name: "grandchild" });

    grandchild.debug("hidden");
    level.current = 2;
    grandchild.debug("visible after the root level changed");
    level.current = Number.POSITIVE_INFINITY;
    logger.fatal("silent");
    child.fatal("silent");
    grandchild.fatal("silent");
    level.current = 3;
    grandchild.info("visible again");

    expect(records.map((record) => record["0"])).toEqual(["visible after the root level changed", "visible again"]);
  });

  test("log arguments arrive under numeric keys in call order, prefixes first", () => {
    const { logger, records } = setup();
    const binding = JSON.stringify({ subsystem: "gateway" });
    const child = logger.getSubLogger({ name: binding, prefix: [binding] });

    child.info({ sessionId: "s-1" }, "connected");
    child.info("a", 2, true, null);
    logger.info("message", { a: 1 });
    logger.log(4, "WARN", { a: 1 }, "generic log()");

    expect(records.map(positionalArgs)).toEqual([
      [binding, { sessionId: "s-1" }, "connected"],
      [binding, "a", 2, true, null],
      ["message", { a: 1 }],
      [{ a: 1 }, "generic log()"],
    ]);
    expect(records[3]._meta).toMatchObject({ logLevelId: 4, logLevelName: "WARN" });
  });

  test("a single object is spread on the record itself", () => {
    const { logger, records } = setup();
    logger.info({ sessionId: "s-1", nested: { a: 1 } });
    expect(positionalArgs(records[0])).toEqual([]);
    expect(records[0]).toMatchObject({ sessionId: "s-1", nested: { a: 1 } });
  });

  test("_meta carries level, date, name and the code position of the caller", () => {
    const { logger, records } = setup();
    logger.getSubLogger({ name: "child" }).warn("message");
    logger.info("root");

    const meta = records[0]._meta;
    expect(meta).toMatchObject({ logLevelId: 4, logLevelName: "WARN", name: "child", parentNames: ["app"] });
    expect(meta.date).toBeInstanceOf(Date);
    expect(typeof meta.hostname).toBe("string");
    for (const record of records) {
      const path = record._meta.path as Record<string, string>;
      expect(path.filePath).toMatch(/81_downstream_contract\.test\.ts$/);
      expect(Number(path.fileLine)).toBeGreaterThan(0);
      expect(Number(path.fileColumn)).toBeGreaterThan(0);
      expect(path.filePathWithLine).toBe(`${path.filePath}:${path.fileLine}`);
    }
  });

  test("a spread copy of the record serializes completely, code position included", () => {
    const { logger, records } = setup();
    logger.info({ sessionId: "s-1" }, "connected");
    const record = records[0];
    // Downstream copies the record and its meta block to add own fields, then stringifies the copy.
    const parsed = JSON.parse(JSON.stringify({ ...record, _meta: { ...record._meta, hostname: "replaced" }, time: "now" }));
    expect(parsed).toMatchObject({
      "0": { sessionId: "s-1" },
      "1": "connected",
      time: "now",
      _meta: { hostname: "replaced", logLevelName: "INFO", name: "app", path: { filePath: expect.stringMatching(/81_downstream_contract/) } },
    });
  });

  test("errors expose name, message, stack, cause and the original error", () => {
    const { logger, records } = setup();
    const error = new TypeError("boom", { cause: new Error("root cause") });
    logger.error("failed", error);
    logger.error(error);

    for (const errorObject of [records[0]["1"], records[1]] as Record<string, unknown>[]) {
      expect(errorObject.name).toBe("TypeError");
      expect(errorObject.message).toBe("boom");
      expect(Array.isArray(errorObject.stack)).toBe(true);
      expect(errorObject.cause).toMatchObject({ name: "Error", message: "root cause" });
      expect(errorObject.nativeError).toBe(error);
    }
  });

  test("a formatter that returns an empty string still gets the record, and a throwing transport does not stop the others", () => {
    const { logger, records, formatted } = setup();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const failing = new AppLogger({ type: "hidden", mask: { keys: [] }, meta: { property: "_meta" } });
      failing.attachTransport({
        format: () => "",
        write: () => {
          throw new Error("disk full");
        },
      });
      failing.attachTransport(logger.settings.attachedTransports[0]);
      expect(() => failing.info("message")).not.toThrow();
    } finally {
      errorSpy.mockRestore();
    }
    expect(records).toHaveLength(1);
    expect(formatted).toEqual([""]);
  });
});
