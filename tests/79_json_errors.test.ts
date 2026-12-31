import { runInNewContext } from "node:vm";
import { Logger } from "../src/index.js";
import type { LogFormatter } from "../src/interfaces.js";
import { renderJson, renderJsonUnplanned } from "../src/render/json.js";
import { otelFormat, otlpFormat } from "../src/subpaths/presets/otel.js";
import { pinoFormat } from "../src/subpaths/presets/pino.js";
import { Logger as SlimLogger } from "../src/subpaths/slim.js";

type Fields = Record<string, any>;

/** An invented HTTP client error with its own `toJSON`. */
class ClientError extends Error {
  config = { headers: { Authorization: "Bearer SECRET" } };
  constructor(message: string) {
    super(message);
    this.name = "ClientError";
  }
  toJSON() {
    return { message: this.message, config: this.config };
  }
}

const foreign = (code: string): Error => runInNewContext(code);

/** Every way an error reaches a log call. Each carries the text "boom". */
const SHAPES: Record<string, (error: Error) => unknown[]> = {
  "(err)": (e) => [e],
  '("m", err)': (e) => ["m", e],
  '(err, "m")': (e) => [e, "m"],
  "(err, err)": (e) => [e, e],
  '({ err }, "m")': (e) => [{ err: e, orderId: 7 }, "m"],
  '("m", { err })': (e) => ["m", { err: e, orderId: 7 }],
  '("m", { error })': (e) => ["m", { error: e }],
  "({ err })": (e) => [{ err: e }],
  "(object, object)": (e) => [{ a: 1 }, { deep: { err: e } }],
  "([err])": (e) => [[e]],
  '("m", nested object)': (e) => ["m", { a: { b: { err: e } } }],
  '("m", array)': (e) => ["m", { failures: [1, e] }],
  '("m", next to a bigint)': (e) => ["m", { n: 1n, err: e }],
  '("m", class instance)': (e) => [
    "m",
    {
      job: new (class Job {
        failure = e;
      })(),
    },
  ],
};

const ERRORS: Record<string, () => Error> = {
  "a plain Error": () => new Error("boom"),
  "a cause": () => new Error("outer", { cause: new Error("boom") }),
  "a foreign Error": () => foreign('new Error("boom")'),
  "a foreign cause": () => new Error("outer", { cause: foreign('new TypeError("boom")') }),
  "a self-referencing cause": () => {
    const error = new Error("boom");
    error.cause = error;
    return error;
  },
  "an error with toJSON": () => new ClientError("boom"),
  "an error whose toJSON throws": () =>
    Object.assign(new Error("boom"), {
      toJSON() {
        throw new Error("no json for you");
      },
    }),
};

/** One JSON-producing setup per output: returns the line for one log call. */
const OUTPUTS: Record<string, (args: unknown[]) => string> = {
  full: (args) => viaTransport(new Logger({ type: "hidden" }), "json", args),
  "full, unplanned": (args) => {
    const logger = new Logger({ type: "hidden", stack: { capture: "off" } });
    return renderJsonUnplanned(logger.error(...args) as never, logger.settings);
  },
  "full, stable key order": (args) => viaTransport(new Logger({ type: "hidden", json: { stableKeyOrder: true } }), "json", args),
  "full, argumentsArrayName": (args) => viaTransport(new Logger({ type: "hidden", argumentsArrayName: "args" }), "json", args),
  slim: (args) => viaTransport(new SlimLogger({ type: "hidden" }) as never, "json", args),
  "pino preset": (args) => viaTransport(new Logger({ type: "hidden" }), pinoFormat({ errorShape: "tslog" }), args),
  "otlp preset": (args) => viaTransport(new Logger({ type: "hidden" }), otlpFormat(), args),
  "otlp preset, argumentsArrayName": (args) => viaTransport(new Logger({ type: "hidden", argumentsArrayName: "args" }), otlpFormat(), args),
  "otel preset": (args) => viaTransport(new Logger({ type: "hidden" }), otelFormat(), args),
};

function viaTransport(logger: Logger<unknown>, format: "json" | LogFormatter<unknown>, args: unknown[]): string {
  const lines: string[] = [];
  logger.attachTransport({ format, write: (_record, line) => void lines.push(line) });
  logger.error(...args);
  return lines[0] ?? "";
}

const json = (...args: unknown[]): Fields => JSON.parse(OUTPUTS.full(args));

describe("no output loses an error or prints what is attached to it", () => {
  describe.each(Object.keys(OUTPUTS))("%s", (output) => {
    test.each(Object.keys(ERRORS))("%s, in every call shape", (kind) => {
      for (const [shape, args] of Object.entries(SHAPES)) {
        const line = OUTPUTS[output](args(ERRORS[kind]()));
        expect(line, shape).toContain("boom");
        expect(line, shape).not.toContain("nativeError");
        expect(line, shape).not.toContain("SECRET");
        expect(() => JSON.parse(line), shape).not.toThrow();
      }
    });
  });

  test("the pino shape keeps nested errors too", () => {
    for (const [shape, args] of Object.entries(SHAPES)) {
      const line = viaTransport(new Logger({ type: "hidden" }), pinoFormat(), args(new Error("outer", { cause: new Error("boom") })));
      expect(line, shape).toContain("boom");
      expect(line, shape).not.toContain("nativeError");
    }
  });
});

describe("the JSON form of a nested error", () => {
  test("it keeps the caller's key and has the shape of a logged error", () => {
    const error = new TypeError("boom", { cause: new Error("root") });
    const nested = json({ err: error, orderId: 7 }, "m");
    expect(nested).toMatchObject({ message: "m", orderId: 7, err: { name: "TypeError", message: "boom", cause: { name: "Error", message: "root" } } });
    expect(nested).not.toHaveProperty("error");
    expect(nested.err).toEqual(json("m", error).error);
    expect(nested.err.stack[0]).toMatchObject({ fileName: "79_json_errors.test.ts" });
  });

  test("a sub-logger resolves the frames as well", () => {
    const line = viaTransport(new Logger({ type: "hidden" }).getSubLogger({ name: "child" }), "json", ["m", { err: new Error("boom") }]);
    expect(JSON.parse(line).err.stack[0]).toMatchObject({ fileName: "79_json_errors.test.ts" });
  });

  test("planned and unplanned lines are identical", () => {
    const logger = new Logger({ type: "hidden", stack: { capture: "off" } });
    for (const args of Object.values(SHAPES)) {
      for (const create of Object.values(ERRORS)) {
        const record = logger.error(...args(create())) as never;
        expect(renderJson(record, logger.settings)).toBe(renderJsonUnplanned(record, logger.settings));
      }
    }
  });

  test("stable key order sorts it like the rest of the line", () => {
    const line = OUTPUTS["full, stable key order"](["m", { err: new Error("boom") }]);
    expect(Object.keys(JSON.parse(line).err)).toEqual(["message", "name", "stack"]);
  });

  test("the same error in two places is printed twice, not reported as circular", () => {
    const error = new Error("boom");
    const parsed = json("m", { first: error, second: { again: error } });
    expect(parsed.second.again).toEqual(parsed.first);
    expect(OUTPUTS["pino preset"](["m", { first: error, second: error }])).not.toContain("[Circular]");
  });

  test("an error on a cyclic object does not break the cycle guard", () => {
    const node: Fields = { err: new Error("boom") };
    node.self = node;
    expect(json("m", { node }).node).toMatchObject({ err: { message: "boom" }, self: "[Circular]" });
  });

  test("an error from the async context is kept in the meta block", () => {
    const logger = new Logger({ type: "hidden" });
    const line = logger.runInContext({ lastError: new Error("boom") }, () => viaTransport(logger, "json", ["m"]));
    expect(JSON.parse(line)._logMeta.lastError).toMatchObject({ name: "Error", message: "boom" });
  });

  test("values inside a class instance survive stable key order", () => {
    class Job {
      id = 10n;
      failure = new Error("boom");
    }
    const line = OUTPUTS["full, stable key order"](["m", { job: new Job() }]);
    expect(JSON.parse(line).job).toMatchObject({ id: "10", failure: { message: "boom" } });
  });

  test("an error returned by a toJSON method is serialized", () => {
    const result = { n: 1n, outcome: { toJSON: () => new Error("boom") } };
    expect(json("m", { result }).result).toMatchObject({ n: "1", outcome: { name: "Error", message: "boom" } });
  });

  test("a plain object that only resembles an error keeps its own fields", () => {
    expect(json("m", { result: { name: "SyncError", count: 3 } }).result).toEqual({ name: "SyncError", count: 3 });
    expect(json("m", { nativeError: "text" }).nativeError).toBe("text");
  });

  test("the record and the caller's object still hold the original error", () => {
    const error = new ClientError("boom");
    const fields = { err: error };
    const record = new Logger<Fields>({ type: "hidden" }).error(fields);
    expect(record?.err).toBe(error);
    expect(fields).toEqual({ err: error });
  });

  test("settings that belong to no logger still give name and message", () => {
    const logger = new Logger<Fields>({ type: "hidden" });
    const record = logger.error("m", { err: new Error("boom") }) as never;
    expect(JSON.parse(renderJson(record, { ...logger.settings })).err).toEqual({ name: "Error", message: "boom", stack: [] });
  });
});

describe("masking and nested errors", () => {
  test("mask.regex covers message, cause and context, and mask.keys never blanks the message", () => {
    const logger = new Logger({ type: "hidden", mask: { regex: [/tok_\d+/], keys: ["message", "config"] } });
    const line = viaTransport(logger, "json", ["m", { err: new Error("boom tok_1", { cause: new Error("root tok_2") }) }]);
    expect(line).not.toContain("tok_");
    expect(JSON.parse(line).err).toMatchObject({ message: "boom [***]", cause: { message: "root [***]" } });
  });
});

describe("otel presets", () => {
  test("a nested error becomes a key-value list with a string stack and its cause", () => {
    const line = OUTPUTS["otlp preset"](["m", { err: new Error("boom", { cause: new Error("root") }) }]);
    const attributes = JSON.parse(line).resourceLogs[0].scopeLogs[0].logRecords[0].attributes as Fields[];
    const values = Object.fromEntries(attributes.find((a) => a.key === "err")?.value.kvlistValue.values.map((v: Fields) => [v.key, v.value]));
    expect(values.name).toEqual({ stringValue: "Error" });
    expect(values.message).toEqual({ stringValue: "boom" });
    expect(values.stack.stringValue).toContain("Error: boom\n");
    expect(JSON.stringify(values.cause)).toContain("root");
  });

  test("otelFormat keeps dropping undefined and writes bigint as text", () => {
    const attributes = JSON.parse(OUTPUTS["otel preset"](["m", { gone: undefined, n: 5n, err: new Error("boom") }])).Attributes;
    expect(attributes).toMatchObject({ n: "5", err: { name: "Error", message: "boom", stack: expect.stringContaining("Error: boom") } });
    expect(attributes).not.toHaveProperty("gone");
  });
});
