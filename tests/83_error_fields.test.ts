import { runInNewContext } from "node:vm";
import { Logger } from "../src/index.js";
import type { IErrorObject, ISettingsParam, LogFormatter, TErrorFields } from "../src/interfaces.js";
import { limitNestedErrors } from "../src/internal/errorFields.js";
import { otelFormat, otlpFormat } from "../src/subpaths/presets/otel.js";
import { pinoFormat, toPinoError } from "../src/subpaths/presets/pino.js";
import { stdSerializers } from "../src/subpaths/serializers/std.js";
import { Logger as SlimLogger } from "../src/subpaths/slim.js";

type Fields = Record<string, any>;
type Settings = ISettingsParam<unknown>;

/** An invented HTTP client error. */
class ClientError extends Error {
  code = "E_CLIENT";
  status = 401;
  retryAt = new Date(0);
  config = { headers: { Authorization: "Bearer SECRET" } };
  response = { body: "RESPONSE" };
  toJSON() {
    return { message: this.message, config: this.config };
  }
}

function run(settings: Settings, format: "json" | "pretty" | LogFormatter<unknown>, args: unknown[]): string {
  const lines: string[] = [];
  const logger = new Logger({ type: "hidden", ...settings });
  logger.attachTransport({ format, write: (_record, line) => void lines.push(line) });
  logger.error(...args);
  return lines[0] ?? "";
}

const pretty = (args: unknown[], settings: Settings = {}): string => run(settings, "pretty", args);
const json = (args: unknown[], settings: Settings = {}): Fields => JSON.parse(run(settings, "json", args));

const OUTPUTS: Record<string, (args: unknown[], settings: Settings) => string> = {
  json: (args, settings) => run(settings, "json", args),
  "json, stable key order": (args, settings) => run({ ...settings, json: { stableKeyOrder: true } }, "json", args),
  pretty: (args, settings) => run(settings, "pretty", args),
  "pino preset": (args, settings) => run(settings, pinoFormat(), args),
  "pino preset, tslog shape": (args, settings) => run(settings, pinoFormat({ errorShape: "tslog" }), args),
  "otel preset": (args, settings) => run(settings, otelFormat(), args),
  slim: (args, settings) => {
    const lines: string[] = [];
    const logger = new SlimLogger({ type: "hidden", ...settings } as never);
    logger.attachTransport({ format: "json", write: (_record, line) => void lines.push(line) });
    logger.error(...args);
    return lines[0];
  },
};

const SHAPES: Record<string, (error: Error) => unknown[]> = {
  "(err)": (e) => [e],
  '("m", err)': (e) => ["m", e],
  '({ err }, "m")': (e) => [{ err: e }, "m"],
  '("m", { deep: [{ err }] })': (e) => ["m", { deep: [{ err: e }] }],
  '("m", err with cause)': (e) => ["m", new Error("outer", { cause: e })],
  '("m", { err with cause })': (e) => ["m", { err: new Error("outer", { cause: e }) }],
};

/** What each setting must print (and not print) of a ClientError. */
const RULES: [string, TErrorFields | undefined, string[], string[]][] = [
  ["default", undefined, ["E_CLIENT", "401", "1970-01-01T00:00:00.000Z"], ["SECRET", "RESPONSE"]],
  ['"primitive"', "primitive", ["E_CLIENT", "401"], ["SECRET", "RESPONSE"]],
  ['"all"', "all", ["E_CLIENT", "401", "SECRET", "RESPONSE"], []],
  ['["code", "response"]', ["code", "response", "missing"], ["E_CLIENT", "RESPONSE"], ["401", "SECRET", "missing"]],
  ["false", false, [], ["E_CLIENT", "401", "SECRET", "RESPONSE"]],
];

describe("errors.fields is one rule for every output", () => {
  describe.each(Object.keys(OUTPUTS))("%s", (output) => {
    test.each(RULES)("%s", (_name, fields, printed, left) => {
      for (const [shape, args] of Object.entries(SHAPES)) {
        const text = OUTPUTS[output](args(new ClientError("boom")), { stack: { capture: "off" }, ...(fields === undefined ? {} : { errors: { fields } }) });
        expect(text, shape).toContain("boom");
        for (const part of printed) {
          expect(text, shape).toContain(part);
        }
        // Frames carry line numbers, so a bare "401" is only looked for as a value of its own.
        const values = text.replace(/:\d+(:\d+)?/g, (match) => (match === ":401" ? match : ""));
        for (const part of left) {
          expect(values, shape).not.toMatch(new RegExp(`(?<![\\w.])${part}\\b`));
        }
      }
    });
  });

  test("OTLP applies it to errors in fields", () => {
    const line = (fields: TErrorFields): string => run({ errors: { fields } }, otlpFormat(), ["m", { err: new ClientError("boom") }]);
    expect(line("primitive")).toContain("E_CLIENT");
    expect(line("primitive")).not.toContain("SECRET");
    expect(line("all")).toContain("SECRET");
    expect(line(false)).not.toContain("E_CLIENT");
  });

  test("a sub-logger inherits and overrides it", () => {
    const lines: Fields[] = [];
    const parent = new Logger({ type: "hidden", errors: { fields: ["status"] } });
    parent.attachTransport({ format: "json", write: (_record, line) => void lines.push(JSON.parse(line)) });
    parent.getSubLogger({ name: "a" }).error(new ClientError("boom"));
    parent.getSubLogger({ errors: { fields: false } }).error(new ClientError("boom"));
    expect(lines[0].error).toMatchObject({ status: 401 });
    expect(lines[0].error).not.toHaveProperty("code");
    expect(lines[1].error).not.toHaveProperty("status");
  });

  test("the setting name is known to strictConfig, a typo inside it is not", () => {
    expect(() => new Logger({ type: "hidden", strictConfig: true, errors: { fields: "all" } })).not.toThrow();
    expect(() => new Logger({ type: "hidden", strictConfig: true, errors: { field: "all" } as never })).toThrow(/field/);
  });
});

describe("which properties count", () => {
  test("they stand next to name, message and stack and never replace them", () => {
    const error = Object.assign(new Error("boom"), { code: "E", limit: 5n, gone: undefined, nothing: null, run: () => 1, tag: Symbol("t") });
    const printed = json([error]).error;
    expect(Object.keys(printed)).toEqual(["name", "message", "stack", "code", "limit", "nothing"]);
    expect(printed).toMatchObject({ limit: "5", nothing: null });
  });

  test("positions that engines stamp on errors are left out unless asked for", () => {
    const error = Object.assign(new Error("boom"), { line: 3, sourceURL: "http://host/app.js" });
    expect(json([error]).error).not.toHaveProperty("line");
    expect(pretty([error])).not.toContain("http://host/app.js");
    expect(json([error], { errors: { fields: ["line"] } }).error.line).toBe(3);
  });

  test("a property with a throwing getter is skipped", () => {
    const error = Object.defineProperty(Object.assign(new Error("boom"), { code: "E" }), "bad", {
      enumerable: true,
      get() {
        throw new Error("no");
      },
    });
    expect(json([{ err: error }]).err).toMatchObject({ message: "boom", code: "E" });
    expect(pretty([{ err: error }])).toContain("boom");
  });

  test("mask applies to what is printed", () => {
    const settings: Settings = { mask: { keys: ["Authorization"], regex: [/E_\w+/] }, errors: { fields: "all" } };
    for (const args of [[new ClientError("boom")], [{ err: new ClientError("boom") }, "m"]]) {
      for (const text of [run(settings, "json", args), pretty(args, settings)]) {
        expect(text).toContain("RESPONSE");
        expect(text).not.toMatch(/SECRET|E_CLIENT/);
      }
    }
  });

  test("a plain object that is only named like an error keeps all its fields", () => {
    const data = { name: "SyncError", message: "boom", rows: [{ id: 7 }] };
    expect(json([{ result: data }]).result).toEqual(data);
    expect(pretty([{ result: data }])).toContain("id: 7");
    expect(pretty([data])).toContain('[{"id":7}]');
  });
});

describe("AggregateError", () => {
  const aggregate = (): AggregateError => new AggregateError([new ClientError("first"), "second", { token: "SECRET" }], "all failed");

  test("its errors are printed under the same rule, plain objects among them are not", () => {
    expect(json([aggregate()]).error.errors).toMatchObject([{ message: "first", code: "E_CLIENT" }, "second", "[Object]"]);
    for (const [output, print] of Object.entries(OUTPUTS)) {
      for (const args of [[aggregate()], [{ err: aggregate() }, "m"]]) {
        const text = print(args, {});
        expect(text, output).toContain("first");
        expect(text, output).toContain("second");
        expect(text, output).not.toContain("SECRET");
        expect(print(args, { errors: { fields: false } }), output).not.toContain("second");
      }
    }
  });

  test("pretty prints each one as a section with its frames, and nests", () => {
    const inner = new AggregateError([new Error("leaf")], "inner");
    const text = pretty([new Error("top", { cause: new AggregateError([inner, 7], "middle") })]);
    expect(text).toContain("Caused by (1): AggregateError: middle");
    expect(text).toContain("  Contains (1): AggregateError: inner");
    expect(text).toContain("    Contains (1): Error: leaf");
    expect(text).toContain("  Contains (2): 7");
    expect(text.split("Contains (1): Error: leaf")[1]).toContain("83_error_fields.test.ts");
  });

  test("one that contains itself, directly or through a cause, ends", () => {
    const loop = new AggregateError([], "loop");
    loop.errors.push(loop);
    const cause = new AggregateError([], "cause");
    const outer = new Error("outer", { cause });
    cause.errors.push(outer);
    for (const error of [loop, outer]) {
      for (const print of Object.values(OUTPUTS)) {
        expect(print([error], {})).toContain(error.message);
        expect(print([{ err: error }, "m"], {})).toContain(error.message);
      }
      expect(run({}, otlpFormat(), ["m", { err: error }])).toContain(error.message);
    }
    expect(pretty([loop])).toContain("Contains (1): AggregateError: loop");
  });

  test("OTLP adds them to the stack trace of a logged error", () => {
    const text = run({}, otlpFormat(), ["m", aggregate()]);
    expect(text).toMatch(/Contains: (Client)?Error: first/);
    expect(text).toContain("Contains: second");
    expect(text).not.toContain("SECRET");
    expect(run({ errors: { fields: false } }, otlpFormat(), ["m", aggregate()])).not.toContain("Contains");
  });

  test("an errors list without any error follows the rule for objects", () => {
    const validation = Object.assign(new Error("invalid"), { errors: [{ path: "email" }] });
    expect(json([validation]).error).not.toHaveProperty("errors");
    expect(json([validation], { errors: { fields: ["errors"] } }).error.errors).toEqual([{ path: "email" }]);
    expect(pretty([validation], { errors: { fields: ["errors"] } })).toContain("email");
    expect(pretty([{ err: validation }])).not.toContain("email");
  });

  test("the pino shape names them aggregateErrors", () => {
    const { err } = JSON.parse(run({}, pinoFormat(), [aggregate()]));
    expect(err).toMatchObject({ type: "AggregateError", aggregateErrors: [{ type: "ClientError", code: "E_CLIENT" }, "second", "[Object]"] });
    expect(err).not.toHaveProperty("errors");
  });
});

describe("errors inside logged objects in pretty output", () => {
  const copyOf = <T>(value: T): T => limitNestedErrors([value])[0] as T;

  test("the caller's objects are never changed, and untouched ones are passed by reference", () => {
    const error = new ClientError("boom");
    const other = { a: 1 };
    const args = [{ err: error, other }];
    const limited = limitNestedErrors(args) as typeof args;
    expect(limited[0].err).not.toBe(error);
    expect(limited[0].err).toBeInstanceOf(ClientError);
    expect(limited[0].err.stack).toBe(error.stack);
    expect(limited[0].other).toBe(other);
    expect(args[0].err).toBe(error);
    expect(error.config.headers.Authorization).toBe("Bearer SECRET");
    const harmless = [{ err: Object.assign(new Error("boom"), { code: "E" }) }, new Map(), 1, null];
    expect(limitNestedErrors(harmless)).toBe(harmless);
    expect(limitNestedErrors(args, "all")).toBe(args);
  });

  test("errors are found in every kind of container", () => {
    class Job {
      failure = new ClientError("boom");
      get lazy(): never {
        throw new Error("a getter must not be called");
      }
    }
    const sparse: unknown[] = [];
    sparse[2] = new ClientError("boom");
    const containers = [
      new Job(),
      new Map<unknown, unknown>([["k", new ClientError("boom")]]),
      new Map([[new ClientError("boom"), "v"]]),
      new Set([new ClientError("boom")]),
      sparse,
      { [Symbol("s")]: new ClientError("boom") },
      Object.defineProperty({ err: new ClientError("boom") }, "computed", { enumerable: true, get: () => "x" }),
      Object.assign(new Error("outer"), { cause: { inner: new ClientError("boom") } }),
    ];
    for (const container of containers) {
      const text = pretty(["m", { container }]);
      expect(text).toContain("boom");
      expect(text).toContain("E_CLIENT");
      expect(text).not.toContain("SECRET");
    }
    expect(copyOf(containers[0])).toBeInstanceOf(Job);
    expect(Object.keys(copyOf(sparse))).toEqual(["2"]);
  });

  test("cycles are kept", () => {
    const node: Fields = { err: new ClientError("boom") };
    node.self = node;
    (node.err as Fields).cause = node;
    const copy = copyOf(node);
    expect(copy.self).toBe(copy);
    expect(copy.err.cause).toBe(copy);
    expect(pretty([node])).toContain("[Circular *1]");
  });

  test("an error class with its own inspect method cannot print more", () => {
    class Chatty extends Error {
      #secret = "SECRET";
      [Symbol.for("nodejs.util.inspect.custom")]() {
        return `chatty ${this.#secret}`;
      }
    }
    const text = pretty([{ err: new Chatty("boom") }]);
    expect(text).toContain("boom");
    expect(text).not.toContain("SECRET");
    expect(pretty([{ err: new Chatty("boom") }], { errors: { fields: "all" } })).toContain("chatty SECRET");
  });

  test("a DOMException and an error of another realm keep their text", () => {
    const abort = Object.assign(new DOMException("stopped", "AbortError"), { config: { token: "SECRET" } });
    const foreign = runInNewContext('Object.assign(new TypeError("foreign"), { config: { token: "SECRET" } })');
    const text = pretty([{ abort, foreign }]);
    expect(text).toContain("AbortError");
    expect(text).toContain("stopped");
    expect(text).toContain("foreign");
    expect(text).not.toContain("SECRET");
  });

  test("errors at any depth are found, however deep inspect prints", () => {
    const far = { a: { b: { c: { err: new ClientError("boom") } } } };
    expect(limitNestedErrors([far])[0]).not.toBe(far);
    for (const depth of [2, undefined, null]) {
      expect(pretty([far], { pretty: { inspectOptions: { depth } } })).not.toContain("SECRET");
      expect(pretty(["%o", far], { pretty: { inspectOptions: { depth } } })).not.toContain("SECRET");
    }
  });

  test("hostile objects and binary data do not break the line", () => {
    const hostile = new Proxy(
      {},
      {
        ownKeys() {
          throw new Error("no keys");
        },
      },
    );
    const secretive = new Proxy(new Error("proxied"), {
      ownKeys() {
        throw new Error("no keys");
      },
    });
    const stackless = Object.defineProperty(new ClientError("boom"), "stack", {
      get() {
        throw new Error("no stack");
      },
    });
    expect(pretty(["m", { hostile, bytes: new Uint8Array([1, 2]), err: new ClientError("boom") }])).toContain("E_CLIENT");
    expect(pretty(["m", { secretive }])).toContain("proxied");
    const text = pretty(["m", { stackless }]);
    expect(text).toContain("boom");
    expect(text).not.toContain("SECRET");
  });

  test("objects handed to the console by reference stay the caller's own", () => {
    const calls: unknown[][] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((...args) => void calls.push(args));
    const fields = { err: new ClientError("boom") };
    new Logger({ type: "pretty", pretty: { passObjectsNatively: true } }).error(fields);
    spy.mockRestore();
    expect(calls[0]).toContain(fields);
  });
});

describe("nativeError on the raw record", () => {
  function rawRecord(args: unknown[], settings: Settings = {}): Fields {
    let raw: Fields = {};
    const logger = new Logger<Fields>({ type: "hidden", mask: { keys: [] }, ...(settings as object) }, { app: "shop" });
    logger.attachTransport({ format: () => "", write: (record) => void (raw = record) });
    logger.error(...args);
    return raw;
  }

  test("it can be read directly but is not part of a stringified or spread record", () => {
    const error = new ClientError("boom", { cause: new ClientError("root") });
    const lone = rawRecord([error]);
    expect(lone).toMatchObject({ app: "shop", name: "Error", message: "boom" });
    expect(lone.nativeError).toBe(error);
    expect(lone.cause.nativeError).toBe(error.cause);
    const second = rawRecord(["m", error]);
    expect(second[1].nativeError).toBe(error);
    expect(rawRecord([error], { bindings: { requestId: "r1" } }).nativeError).toBe(error);
    expect(rawRecord([error], { argumentsArrayName: "args" }).args[0].nativeError).toBe(error);
    for (const record of [lone, second, { ...lone }, { ...second }]) {
      expect(JSON.stringify(record)).toContain("boom");
      expect(JSON.stringify(record)).not.toMatch(/SECRET|nativeError/);
    }
  });

  test("the Sentry recipe finds it for both call shapes", () => {
    const error = new ClientError("boom");
    for (const args of [[error], ["m", error]]) {
      const record = rawRecord(args);
      expect([record, ...Object.values(record)].map((value) => value?.nativeError).find(Boolean)).toBe(error);
    }
  });

  test("a default field named nativeError wins, as every default field does", () => {
    const logger = new Logger<Fields>({ type: "hidden" }, { nativeError: "mine" });
    expect(logger.error(new Error("boom"))?.nativeError).toBe("mine");
  });

  test("the std serializer hides it too, and its result follows the rule", () => {
    const err = stdSerializers.err(new ClientError("boom")) as IErrorObject;
    expect(err.nativeError).toBeInstanceOf(ClientError);
    expect(Object.keys(err)).toEqual(["name", "message", "stack"]);
    const line = run({}, "json", ["m", { err }]);
    expect(JSON.parse(line).err).toMatchObject({ message: "boom", code: "E_CLIENT" });
    expect(line).not.toContain("SECRET");
  });

  test("toPinoError called directly uses the default rule", () => {
    const serialized = rawRecord([new ClientError("boom", { cause: new ClientError("root") })]) as IErrorObject;
    expect(toPinoError(serialized)).toMatchObject({ code: "E_CLIENT", cause: { code: "E_CLIENT" } });
    expect(toPinoError(serialized)).not.toHaveProperty("config");
    expect(toPinoError(serialized, 0, "all").cause).toHaveProperty("config");
  });
});
