import { runInNewContext } from "node:vm";
import { type ILogObj, type ISettingsParam, Logger, type TErrorFields } from "../src/index.js";
import { limitNestedErrors } from "../src/internal/errorFields.js";
import { jsonStringifyRecursive } from "../src/internal/jsonStringifyRecursive.js";
import { stringifyInline } from "../src/internal/stringifyInline.js";

type Fields = Record<string, any>;
type Settings = ISettingsParam<ILogObj>;

/** An invented HTTP client error. */
class ClientError extends Error {
  code = "E_CLIENT";
  status = 401;
  retryAt = new Date(0);
  config = { headers: { Authorization: "Bearer SECRET" } };
  response = { body: "RESPONSE" };
  constructor(message: string, options?: { cause?: unknown }) {
    super(message);
    if (options != null) {
      this.cause = options.cause;
    }
  }
  toJSON() {
    return { message: this.message, config: this.config };
  }
}

function withCause(message: string, cause: unknown): Error {
  return Object.defineProperty(new Error(message), "cause", { value: cause, enumerable: false, configurable: true, writable: true });
}

function aggregate(message: string, errors: unknown[]): Error {
  return Object.defineProperty(new Error(message), "errors", { value: errors, enumerable: false, configurable: true, writable: true });
}

function print(type: "json" | "pretty", args: unknown[], settings: Settings = {}, logObj?: ILogObj): string {
  const lines: string[] = [];
  const spy = vi.spyOn(console, "log").mockImplementation((line) => void lines.push(String(line)));
  new Logger<ILogObj>({ type, stylePrettyLogs: false, ...settings }, logObj).error(...args);
  spy.mockRestore();
  return lines.join("\n");
}
const pretty = (args: unknown[], settings?: Settings): string => print("pretty", args, settings);
const json = (args: unknown[], settings?: Settings, logObj?: ILogObj): Fields => JSON.parse(print("json", args, settings, logObj));

const SHAPES: Record<string, (error: Error) => unknown[]> = {
  "(err)": (e) => [e],
  '("m", err)': (e) => ["m", e],
  '({ err }, "m")': (e) => [{ err: e }, "m"],
  '("m", { deep: [{ err }] })': (e) => ["m", { deep: [{ err: e }] }],
  '("m", err with cause)': (e) => ["m", withCause("outer", e)],
};

const RULES: [string, TErrorFields | undefined, string[], string[]][] = [
  ["default", undefined, ["E_CLIENT", "401", "1970-01-01T00:00:00.000Z"], ["SECRET", "RESPONSE"]],
  ['"primitive"', "primitive", ["E_CLIENT", "401"], ["SECRET", "RESPONSE"]],
  ['"all"', "all", ["E_CLIENT", "401", "SECRET", "RESPONSE"], []],
  ['["code", "response"]', ["code", "response", "missing"], ["E_CLIENT", "RESPONSE"], ["SECRET", "missing", "1970"]],
  ["false", false, [], ["E_CLIENT", "1970", "SECRET", "RESPONSE"]],
];

describe("errorFields is one rule for JSON and pretty output", () => {
  describe.each(["json", "pretty"] as const)("%s", (type) => {
    test.each(RULES)("%s", (_name, errorFields, printed, left) => {
      for (const [shape, args] of Object.entries(SHAPES)) {
        const text = print(type, args(new ClientError("boom")), errorFields === undefined ? {} : { errorFields });
        expect(text, shape).toContain("boom");
        expect(text, shape).not.toContain("nativeError");
        for (const part of printed) {
          expect(text, shape).toContain(part);
        }
        for (const part of left) {
          expect(text, shape).not.toContain(part);
        }
      }
    });
  });

  test("a nested error is written like a logged one", () => {
    const error = withCause("boom", new TypeError("root"));
    const line = json(["m", { err: error }]);
    expect(line["1"].err).toMatchObject({ name: "Error", message: "boom", cause: { name: "TypeError", message: "root" } });
    expect(line["1"].err).toEqual(json(["m", error])["1"]);
  });

  test("a sub-logger inherits and overrides it", () => {
    const lines: Fields[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((line) => void lines.push(JSON.parse(line)));
    const parent = new Logger<ILogObj>({ type: "json", errorFields: ["status"] });
    parent.getSubLogger({ name: "a" }).error(new ClientError("boom"));
    parent.getSubLogger({ errorFields: false }).error(new ClientError("boom"));
    spy.mockRestore();
    expect(lines[0]).toMatchObject({ message: "boom", status: 401 });
    expect(lines[0]).not.toHaveProperty("code");
    expect(lines[1]).not.toHaveProperty("status");
  });

  test("functions, symbols, undefined and throwing getters are left out", () => {
    const error = Object.assign(new Error("boom"), { limit: 5n, nothing: null, gone: undefined, run: () => 1, tag: Symbol("t") });
    Object.defineProperty(error, "bad", {
      enumerable: true,
      get() {
        throw new Error("no");
      },
    });
    const line = json(["m", error])["1"];
    expect(Object.keys(line)).toEqual(["name", "message", "stack", "limit", "nothing"]);
    expect(line.limit).toBe("5");
    expect(pretty(["m", { error }])).toContain("boom");
  });

  test("the mask settings apply to the printed fields", () => {
    const settings: Settings = { maskValuesOfKeys: ["Authorization", "status"], maskValuesRegEx: [/E_\w+/g], errorFields: "all" };
    for (const type of ["json", "pretty"] as const) {
      for (const args of [[new ClientError("boom")], [withCause("outer", new ClientError("boom"))]]) {
        const text = print(type, args, settings);
        expect(text).toContain("RESPONSE");
        expect(text).not.toMatch(/SECRET|E_CLIENT|401/);
      }
    }
    expect(json(["m", { err: new ClientError("boom") }], settings)["1"].err).toMatchObject({ status: "[***]", code: "[***]" });
    expect(pretty(["m", { err: new ClientError("boom") }], { maskValuesOfKeys: ["code"] })).not.toContain("E_CLIENT");
    expect(json([new ClientError("boom")], { maskValuesOfKeys: [] }).code).toBe("E_CLIENT");
  });

  test("a plain object that is only named like an error keeps all its fields", () => {
    const data = { name: "SyncError", message: "boom", rows: [{ id: 7 }] };
    expect(json([{ result: data }]).result).toEqual(data);
    expect(json(["m", data])["1"].nativeError).toEqual(data);
    expect(pretty([data])).toContain('[{"id":7}]');
  });

  test("errors of another realm are printed and limited like the others", () => {
    const foreign = runInNewContext('Object.assign(new TypeError("foreign"), { code: "E_VM", config: { token: "SECRET" } })');
    for (const type of ["json", "pretty"] as const) {
      for (const args of [[foreign], [{ foreign }], [withCause("outer", foreign)]]) {
        const text = print(type, args);
        expect(text).toContain("foreign");
        expect(text).toContain("E_VM");
        expect(text).not.toContain("SECRET");
      }
    }
  });
});

describe("AggregateError", () => {
  const failed = (): Error => aggregate("all failed", [new ClientError("first"), "second", { token: "SECRET" }]);

  test("its errors are printed under the same rule, plain objects among them are not", () => {
    expect(json(["m", failed()])["1"].errors).toMatchObject([{ message: "first", code: "E_CLIENT" }, "second", "[Object]"]);
    const text = pretty(["m", failed()]);
    expect(text).toMatch(/Contains \(1\): Error: first, E_CLIENT/);
    expect(text).toContain("Contains (2): second");
    for (const type of ["json", "pretty"] as const) {
      expect(print(type, [failed()])).not.toContain("SECRET");
      expect(print(type, [failed()], { errorFields: false })).not.toContain("second");
    }
  });

  test("nested ones are indented, and one that contains itself ends", () => {
    const loop = aggregate("loop", []) as Error & { errors: unknown[] };
    loop.errors.push(loop);
    const text = pretty([withCause("top", aggregate("middle", [aggregate("inner", [new Error("leaf")]), loop]))]);
    expect(text).toContain("Caused by (1): Error: middle");
    expect(text).toContain("  Contains (1): Error: inner");
    expect(text).toContain("    Contains (1): Error: leaf");
    expect(pretty([loop])).toContain("Contains (1): Error: loop");
    expect(json(["m", loop])["1"].errors).toEqual([{ name: "Error", message: "loop" }]);
    expect(json(["m", { loop }])["1"].loop.errors).toEqual([{ name: "Error", message: "loop" }]);
  });

  test("an errors list without any error follows the rule for objects", () => {
    const validation = Object.assign(new Error("invalid"), { errors: [{ path: "email" }] });
    expect(json(["m", validation])["1"]).not.toHaveProperty("errors");
    expect(pretty([validation], { errorFields: ["errors"] })).toContain("email");
    expect(pretty([{ validation }])).not.toContain("email");
  });
});

describe("errors inside logged objects in pretty output", () => {
  test("the caller's objects are never changed, and untouched ones are passed by reference", () => {
    const error = new ClientError("boom");
    const other = { a: 1 };
    const args = [{ err: error, other, list: [1, error] }];
    const limited = limitNestedErrors(args, {}) as typeof args;
    expect(limited[0].err).not.toBe(error);
    expect(limited[0].err).toBeInstanceOf(ClientError);
    expect(limited[0].list[1]).toBe(limited[0].err);
    expect(limited[0].other).toBe(other);
    expect(args[0].err).toBe(error);
    expect(error.config.headers.Authorization).toBe("Bearer SECRET");
    const harmless = [{ err: Object.assign(new Error("boom"), { code: "E" }), bytes: new Uint8Array(2) }, null];
    expect(limitNestedErrors(harmless, {})).toBe(harmless);
    expect(limitNestedErrors(args, { errorFields: "all" })).toBe(args);
  });

  test("cycles, getters, hostile objects and the inspect depth are respected", () => {
    const node: Fields = { err: new ClientError("boom") };
    node.self = node;
    Object.defineProperty(node, "lazy", {
      enumerable: true,
      get() {
        throw new Error("a getter must not be called");
      },
    });
    const [copy] = limitNestedErrors([node], {}) as Fields[];
    expect(copy.self).toBe(copy);
    const noKeys = {
      ownKeys() {
        throw new Error("no keys");
      },
    };
    const args = [{ hostile: new Proxy({}, noKeys), secretive: new Proxy(new Error("proxied"), noKeys), err: new ClientError("boom") }];
    expect(pretty(args)).toContain("boom");
    expect(pretty(args)).not.toContain("SECRET");
    const far = { a: { b: { c: { err: new ClientError("boom") } } } };
    expect(limitNestedErrors([far], {}, 1)[0]).toBe(far);
    expect(limitNestedErrors([far], {}, null)[0]).not.toBe(far);
  });
});

describe("nativeError on the log object", () => {
  function record(args: unknown[], settings: Settings = {}): Fields {
    let raw: Fields = {};
    const logger = new Logger<ILogObj>({ type: "hidden", ...settings }, { app: "shop" });
    logger.attachTransport((logObj) => void (raw = logObj));
    logger.error(...args);
    return raw;
  }

  test("it can be read directly but is not part of a stringified log object", () => {
    const error = new ClientError("boom", { cause: new ClientError("root") });
    const lone = record([error]);
    expect(lone.nativeError).toBe(error);
    expect(lone.cause.nativeError).toBe(error.cause);
    expect(lone.app).toBe("shop");
    const second = record(["m", error]);
    expect(second["1"].nativeError).toBe(error);
    for (const raw of [lone, second, { ...lone }]) {
      expect(JSON.stringify(raw)).toContain("boom");
      expect(JSON.stringify(raw)).not.toMatch(/SECRET|nativeError/);
    }
  });

  test("a custom addMeta that spreads the log object keeps it", () => {
    const error = new ClientError("boom");
    const addMeta = (logObj: ILogObj): any => ({ ...logObj, _meta: { traceId: "t" } });
    expect(record([error], { overwrite: { addMeta } }).nativeError).toBe(error);
  });

  test("jsonStringifyRecursive without an error mapper works as before", () => {
    expect(jsonStringifyRecursive({ a: 1n, b: undefined, err: new Error("boom") })).toBe('{"a":"1","b":"[undefined]","err":{}}');
  });
});

describe("masking the default log object", () => {
  test("its values are masked like log arguments, and the caller's object is not changed", () => {
    const defaults = { password: "hunter2", user: { apiKey: "k1" }, note: "tok_123", id: () => "tok_456", kept: "yes" };
    const settings: Settings = { maskValuesOfKeys: ["password", "apiKey"], maskValuesRegEx: [/tok_\d+/g] };
    const text = print("json", ["m"], settings, defaults);
    expect(text).not.toMatch(/hunter2|k1|tok_/);
    expect(JSON.parse(text)).toMatchObject({ password: "[***]", user: { apiKey: "[***]" }, note: "[***]", id: "[***]", kept: "yes" });
    expect(defaults.password).toBe("hunter2");
    expect(json(["m"], {}, { password: "hunter2" }).password).toBe("[***]");
  });

  test("a custom mask and an empty key list still switch it off", () => {
    const mask = vi.fn((args: unknown[]) => args);
    expect(json(["m"], { overwrite: { mask } }, { password: "x" }).password).toBe("x");
    expect(mask).toHaveBeenCalledTimes(1);
    expect(json(["m"], { maskValuesOfKeys: [] }, { password: "x" }).password).toBe("x");
  });
});

describe.each(["json", "pretty"] as const)("errors follow the setting and the mask in %s output", (type) => {
  const httpError = (): ClientError => new ClientError("boom");
  const cases: Record<string, [() => unknown[], Settings?]> = {
    "the same error twice in an object": [
      () => {
        const error = httpError();
        return [{ err: error, originalError: error }];
      },
    ],
    "the same error twice in an array": [
      () => {
        const error = httpError();
        return ["m", [error, error]];
      },
    ],
    "the same error twice in an AggregateError": [
      () => {
        const error = httpError();
        return [aggregate("all", [error, error])];
      },
    ],
    "an assigned cause": [() => ["m", { err: Object.assign(new Error("outer"), { cause: httpError() }) }]],
    "an assigned list of errors": [() => ["m", { err: Object.assign(new Error("outer"), { errors: [httpError()] }) }]],
    "an error inside an object cause": [() => [withCause("outer", { err: httpError() })]],
    "a listed field that is an error": [() => [Object.assign(new Error("outer"), { driver: httpError() })], { errorFields: ["driver"] }],
    "a password in an object cause": [() => [withCause("boom", { password: "SECRET" })]],
    "a password in an assigned object cause": [() => ["m", { err: Object.assign(new Error("boom"), { cause: { password: "SECRET" } }) }]],
    "a %j deeper than the inspect depth": [() => ["%j", { a: { b: { c: { err: httpError() } } } }], { prettyInspectOptions: { depth: 1 } }],
    "an error returned by toJSON": [() => ["m boom", { result: { toJSON: () => httpError() } }]],
  };

  test.each(Object.entries(cases))("%s", (_name, [args, settings]) => {
    const text = print(type, args(), settings);
    expect(text).toContain("boom");
    expect(text).not.toContain("SECRET");
  });

  test("an object that is only named like an error is masked", () => {
    const data = { name: "AxiosError", message: "boom", config: { headers: { Authorization: "SECRET" } } };
    const text = print(type, ["m", data], { maskValuesOfKeys: ["Authorization"] });
    expect(text).toContain("boom");
    expect(text).not.toContain("SECRET");
  });

  test("an object is masked everywhere it appears", () => {
    const user: Fields = { id: 7, password: "SECRET", address: { city: "Berlin", password: "SECRET" }, tags: ["a"] };
    const text = print(type, ["m", { user, session: { user }, third: user, tags: [user.tags, user.tags, user.tags] }]);
    expect(text).not.toContain("SECRET");
    expect(text.match(/Berlin/g)?.length).toBeGreaterThanOrEqual(2);
    user.self = user;
    expect(print(type, ["m", user])).not.toContain("SECRET");
    expect(print(type, ["m", user])).toContain("Circular");
  });
});

describe("logging an error never fails", () => {
  const cyclic: Fields = { status: 500 };
  cyclic.self = cyclic;
  const hostile = Object.defineProperties(new Error("hidden"), {
    stack: {
      get() {
        throw new Error("no stack");
      },
    },
    cause: {
      get() {
        throw new Error("no cause");
      },
    },
  });
  const cases: Record<string, () => unknown[]> = {
    "a circular cause": () => [withCause("boom", cyclic)],
    "a circular cause of a nested error": () => ["m", { err: withCause("boom", cyclic) }],
    "a BigInt in a cause": () => ["m", { err: withCause("boom", { id: 5n }) }],
    "a circular cause in an AggregateError": () => [aggregate("boom", [withCause("inner", cyclic)])],
    "throwing getters": () => ["boom", { err: hostile }, hostile],
    "a cause that cannot be read": () => [
      withCause(
        "boom",
        new Proxy(
          {},
          {
            ownKeys() {
              throw new Error("no keys");
            },
          },
        ),
      ),
    ],
  };

  test.each(Object.entries(cases))("%s", (_name, args) => {
    // Without masking the values reach the output as they are.
    for (const settings of [{}, { maskValuesOfKeys: [] }]) {
      expect(print("json", args(), settings)).toContain("boom");
      expect(print("pretty", args(), settings)).toContain("boom");
    }
  });

  test("thousands of nested errors are cut off", () => {
    let error = new Error("innermost");
    for (let i = 0; i < 3000; i++) {
      error = aggregate(`level ${i}`, [error]);
    }
    expect(print("json", [error])).toContain("level 2999");
    expect(print("pretty", [error])).toContain("level 2999");
  });

  test("a frozen object returned by addMeta", () => {
    const addMeta = (logObj: ILogObj): any => Object.freeze({ ...logObj });
    expect(print("json", [new Error("boom")], { overwrite: { addMeta } })).toContain("boom");
  });
});

test("an error printed before gets only its name and message", () => {
  const shared = new ClientError("shared");
  const line = json(["m", { first: shared, second: shared }])["1"];
  expect(line.first).toMatchObject({ message: "shared", code: "E_CLIENT" });
  expect(line.second).toEqual({ name: "Error", message: "shared" });
});

test("masking stays fast when objects refer to each other many times", () => {
  let node: Fields = { password: "SECRET" };
  for (let i = 0; i < 40; i++) {
    node = { left: node, right: node };
  }
  expect(print("json", ["m", node])).not.toContain("SECRET");
});

test("an error of another realm in the default log object stays an error", () => {
  const last = runInNewContext('Object.assign(new TypeError("foreign"), { config: { token: "SECRET" } })');
  expect(json(["m"], {}, { last }).last).toMatchObject({ name: "TypeError", message: "foreign" });
  expect(print("json", ["m"], {}, { last })).not.toContain("SECRET");
});

describe("values with private state", () => {
  class Money {
    #cents = 500;
    password = "SECRET";
    toJSON() {
      return { cents: this.#cents, password: this.password };
    }
  }
  class Broken extends Money {
    toJSON(): never {
      throw new Error("no json");
    }
  }

  test("a toJSON that reads them works on masked values", () => {
    expect(json(["m", { price: new Money() }])["1"].price).toEqual({ cents: 500, password: "[***]" });
    expect(json(["m"], {}, { price: () => new Money() }).price).toEqual({ cents: 500, password: "[***]" });
    expect(json(["m", { price: new Broken() }])["1"].price).toEqual({ password: "[***]" });
  });

  test("the default log object keeps Map, Set, URL, RegExp and typed arrays", () => {
    const values = { list: ["a", new Map([["k", 1]])], set: new Set([1]), url: new URL("http://a.b/c"), made: () => new URL("http://d.e/f"), re: /x/ };
    expect(json(["m"], {}, values)).toMatchObject({ list: ["a", {}], set: {}, url: "http://a.b/c", made: "http://d.e/f", re: {} });
  });
});

describe("masking what an error holds", () => {
  const MASK: Settings = { maskValuesOfKeys: ["password", "Authorization"] };

  test.each([
    ["an object cause", { cause: { step: 1, err: withCause("db", { user: "ann", password: "SECRET" }) } }],
    ["a list in the cause", { cause: { errors: [withCause("db", { user: "ann", password: "SECRET" })] } }],
  ])("the object cause of an error inside %s", (_name, { cause }) => {
    for (const type of ["json", "pretty"] as const) {
      const text = print(type, [withCause("job", cause)], MASK);
      expect(text).toContain("ann");
      expect(text).not.toContain("SECRET");
    }
  });

  test('errorFields "all" prints nested errors masked in pretty output', () => {
    const settings: Settings = { ...MASK, errorFields: "all", prettyInspectOptions: { depth: 6 } };
    for (const args of [
      ["m", { err: new ClientError("boom") }],
      ["m", [new ClientError("boom")]],
    ]) {
      expect(pretty(args, settings)).toContain("RESPONSE");
      expect(pretty(args, settings)).not.toContain("SECRET");
    }
    const assigned = Object.assign(new Error("boom"), { cause: { password: "SECRET" } });
    expect(pretty(["m", { err: assigned }], settings)).not.toContain("SECRET");
  });

  test('errorFields "all" without a mask passes errors on unchanged', () => {
    const err = Object.assign(new ClientError("boom"), { retry: () => 1, tag: Symbol("t") });
    const args = ["m", { err }];
    expect(limitNestedErrors(args, { errorFields: "all" })).toBe(args);
  });
});

describe("a log object that is logged again by another logger", () => {
  class Money {
    amount = 3;
    toJSON() {
      return { amount: this.amount, password: "SECRET" };
    }
  }
  const forward = (type: "json" | "pretty", ...args: unknown[]): string => {
    const lines: string[] = [];
    const app = new Logger<ILogObj>({ type: "hidden", maskValuesOfKeys: ["other"] });
    app.attachTransport(({ _meta, ...rest }) => void lines.push(print(type, ["m", rest])));
    app.error(...args);
    return lines.join();
  };

  test("does not show the toJSON made for the copy", () => {
    const text = forward("pretty", "paid", { price: new Money() });
    expect(text).toContain("amount: 3");
    expect(text).not.toContain("toJSON");
  });

  test("masks the toJSON result with the keys of the second logger", () => {
    const text = forward("json", "paid", { price: new Money() });
    expect(text).toContain('"amount":3');
    expect(text).not.toContain("SECRET");
  });

  test("still shows the simple properties of an error", () => {
    const nested = forward("pretty", "m", Object.assign(new ClientError("boom"), { cause: { step: 1 } }));
    expect(nested).toContain("E_CLIENT");
    expect(nested).not.toContain("SECRET");
    const text = pretty([new Logger<ILogObj>({ type: "hidden" }).error(new ClientError("boom"))]);
    expect(text).toContain("E_CLIENT");
    expect(text).toContain("45_error_fields.test.ts");
    expect(text).not.toContain("SECRET");
  });

  test("keeps nativeError hidden", () => {
    const second = new Logger<ILogObj>({ type: "hidden" });
    const lines: string[] = [];
    second.attachTransport((logObj) => void lines.push(JSON.stringify(logObj)));
    const first = new Logger<ILogObj>({ type: "hidden" });
    first.attachTransport((logObj) => void second.error("m", logObj));
    first.error(new ClientError("boom"));
    expect(lines[0]).toContain("boom");
    expect(lines[0]).not.toContain("SECRET");
  });
});

describe("class instances returned by the default log object", () => {
  class Session {
    #id = 7;
    user: Fields;
    constructor(user: Fields = { name: "ann" }) {
      this.user = user;
    }
    get id() {
      return this.#id;
    }
  }
  class Vault {
    #secret = { password: "SECRET" };
    toJSON() {
      return this.#secret;
    }
  }
  const recordOf = (logObj: Fields): Fields => new Logger<ILogObj>({ type: "hidden" }, logObj).info("m") as Fields;

  test("stay usable when the mask has nothing to change", () => {
    const session = new Session();
    const when = new Date(0);
    const members = new Map([["ann", session]]);
    const record = recordOf({ nested: () => ({ list: [session] }), re: /ab+c/, bytes: new Uint8Array([1, 2]), members: () => members, when: () => when });
    expect(record.nested.list[0]).toBe(session);
    expect(record.nested.list[0].id).toBe(7);
    expect(record.re.source).toBe("ab+c");
    expect(record.bytes.length).toBe(2);
    expect(record.members).toBe(members);
    expect(record.when).toEqual(when);
  });

  test("are masked copies when it does, also through a reference or toJSON", () => {
    const direct = new Session({ password: "SECRET" });
    const loop = new Session({ friend: direct });
    loop.user.self = loop;
    const record = recordOf({ direct: () => direct, loop: () => loop, vault: () => new Vault() });
    expect(record.direct.user.password).toBe("[***]");
    expect(record.loop.user.friend.user.password).toBe("[***]");
    expect(record.loop.user.self).toBe(record.loop);
    expect(JSON.stringify(record.vault)).toBe('{"password":"[***]"}');
    expect(direct.user.password).toBe("SECRET");
  });

  test("hidden properties stay hidden, and a toJSON inside does not turn an instance into a copy", () => {
    class Cookie {
      maxAge = 5;
      toJSON() {
        return { maxAge: this.maxAge };
      }
    }
    class Request {
      #address = "127.0.0.1";
      cookie = new Cookie();
      get address() {
        return this.#address;
      }
    }
    const secret = (target: object) => Object.defineProperty(target, "req", { value: { authorization: "TOKEN" }, enumerable: false });
    const session = secret({ cookie: new Cookie(), userId: 5 });
    const request = secret(new Request()) as Request;
    const changed = secret({ password: "SECRET", cookie: new Cookie() });
    const values = { session: () => session, request: () => request, changed: () => changed };
    const record = recordOf(values);
    expect(record.request).toBe(request);
    expect(record.request.address).toBe("127.0.0.1");
    for (const text of [JSON.stringify(record), print("json", ["m", { session, changed }])]) {
      expect(text).toContain('"maxAge":5');
      expect(text).not.toMatch(/TOKEN|SECRET/);
    }
  });

  test("an object whose toJSON throws matters only where it is printed", () => {
    class Bare {
      a = 1;
      toJSON() {
        throw new Error("not a request");
      }
    }
    class Context {
      #host = "a.b";
      app = { context: new Bare() };
      constructor(readonly shown?: (context: Context) => unknown) {}
      get host() {
        return this.#host;
      }
      toJSON() {
        return this.shown?.(this) ?? { method: "GET" };
      }
    }
    const context = new Context();
    expect(recordOf({ context: () => context }).context).toBe(context);
    expect(recordOf({ context: () => context }).context.host).toBe("a.b");
    const direct = json(["m"], {}, { bare: () => new Bare() });
    expect(direct.bare).toEqual({ a: 1 });
    for (const shown of [({ app }: Context) => app, ({ app }: Context) => ({ list: [app.context] })]) {
      expect(JSON.stringify(json(["m"], {}, { context: () => new Context(shown) }).context)).toContain('{"a":1}');
    }
  });

  test("many instances that refer to each other take no time", () => {
    class Customer {
      #id = 1;
      orders: unknown[] = [];
      toJSON() {
        return { id: this.#id, orders: this.orders };
      }
    }
    class Order {
      #id = 2;
      constructor(readonly customer: Customer) {}
      toJSON() {
        return { id: this.#id, customer: this.customer };
      }
    }
    const customer = new Customer();
    for (let i = 0; i < 200; i++) {
      customer.orders.push(new Order(customer));
    }
    const start = performance.now();
    recordOf({ customer: () => customer });
    const line = print("json", ["m", { customer }]);
    expect(performance.now() - start).toBeLessThan(2000);
    expect(line.length).toBeLessThan(100_000);
  });

  test("an original is not put back inside a copy that stays", () => {
    class Call {
      headers = new Headers({ password: "SECRET" });
      toJSON() {
        return Object.fromEntries(this.headers);
      }
    }
    const headers = new Headers({ id: "1" });
    const record = recordOf({ call: () => new Call(), wrapped: () => ({ headers, toJSON: () => ({ id: 1 }) }) });
    expect(JSON.stringify(record.call)).toBe('{"password":"[***]"}');
    expect(record.wrapped.headers === headers).toBe(false);
  });

  test("subclasses of Date, Array and Map are kept", () => {
    class Day extends Date {
      #zone = "UTC";
      get zone() {
        return this.#zone;
      }
    }
    class List extends Array {}
    const values = { day: new Day(0), list: new List("a"), map: new (class extends Map {})([["a", 1]]) };
    const record = recordOf({ day: () => values.day, list: () => values.list, map: () => values.map });
    expect([record.day, record.list, record.map].map((value, index) => value === Object.values(values)[index])).toEqual([true, true, true]);
    expect(record.day.zone).toBe("UTC");
  });

  test("one whose toJSON returns text is kept if the mask leaves the text alone", () => {
    class Money {
      #amount = 3;
      get amount() {
        return this.#amount;
      }
      toJSON() {
        return `${this.#amount} EUR`;
      }
    }
    const price = new Money();
    const locked = Object.assign(new Money(), { password: "SECRET" });
    const record = recordOf({ price: () => price, locked: () => locked });
    expect(record.price).toBe(price);
    expect(record.locked === locked).toBe(false);
    expect(JSON.stringify(record.locked)).toBe('"3 EUR"');
  });

  test("are masked copies when they cannot be compared", () => {
    const broken = Object.defineProperty(new Session(), "gone", {
      enumerable: true,
      get() {
        throw new Error("gone");
      },
    });
    expect(recordOf({ broken: () => broken }).broken === broken).toBe(false);

    class Endless {
      toJSON() {
        return new Endless();
      }
    }
    const endless = new Endless();
    expect(recordOf({ endless: () => endless }).endless).not.toBe(endless);

    // A getter that returns a new object on every read.
    const holder = Object.defineProperty({}, "a", { enumerable: true, get: () => ({ id: 1 }) });
    const changing = new Session({ list: [holder, holder, holder] });
    expect(recordOf({ changing: () => changing }).changing).not.toBe(changing);
  });
});

test("the result of toJSON is masked", () => {
  class Vault {
    id = 1;
    toJSON() {
      return { id: this.id, password: "SECRET", link: new URL("http://a.b/c") };
    }
  }
  expect(json(["m", new Vault()])["1"]).toMatchObject({ id: 1, password: "[***]", link: "http://a.b/c" });
});

describe("a model as cause", () => {
  class User {
    id = 7;
    hash = "SECRET";
    constructor(readonly shown: (user: User) => unknown = (user) => ({ id: user.id })) {}
    toJSON() {
      return this.shown(this);
    }
  }

  test("prints what its toJSON shows and nothing else", () => {
    for (const format of ["json", "pretty"] as const) {
      const text = print(format, [withCause("boom", new User())]);
      expect(text).toContain("7");
      expect(text).not.toContain("SECRET");
    }
  });

  test("whose toJSON returns text or throws", () => {
    const failing = () => {
      throw new Error("no json");
    };
    for (const shown of [() => "user 7", failing]) {
      const text = print("json", [withCause("boom", new User(shown))], { maskValuesOfKeys: [] });
      expect(text).toContain("boom");
      expect(text).not.toContain('"hash"');
    }
  });
});

describe("a class with toJSON", () => {
  class Doc {
    constructor(readonly data: Fields) {}
    toJSON() {
      return this.data;
    }
  }

  test("that returns an object with a cycle is printed", () => {
    const data: Fields = { id: 1, items: [] };
    data.items.push({ owner: data });
    expect(json(["m", { doc: new Doc(data) }])["1"]).toEqual({ doc: { id: 1, items: [{ owner: "[Circular]" }] } });
  });

  test("shows what a transport changed in the log object", () => {
    let sent = "";
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    const logger = new Logger<Fields>({ type: "json" });
    logger.attachTransport((logObj: Fields) => {
      logObj["1"].user.data = { email: "[gone]" };
      sent = JSON.stringify(logObj["1"]);
    });
    logger.info("m", { user: new Doc({ email: "SECRET" }) });
    spy.mockRestore();
    expect(sent).toBe('{"user":{"email":"[gone]"}}');
  });

  test("is printed completely in every place and every row", () => {
    class Point {
      x = 1;
      toJSON() {
        return { type: "Point", coordinates: [this.x, 2] };
      }
    }
    const point = new Point();
    const whole = { type: "Point", coordinates: [1, 2] };
    expect(json(["m", { from: point, to: point }])["1"]).toEqual({ from: whole, to: whole });
    const items = () => Array.from({ length: 10 }, (_, id) => ({ id }));
    const rows = Array.from({ length: 10_000 }, () => new Doc({ items: items() }));
    expect(json(["m", { rows }])["1"].rows.every((row: Fields) => row.items.length === 10)).toBe(true);
  });
});

describe("an object whose toJSON leads back to it", () => {
  class Node {
    #id = 1;
    links: Node[] = [];
    toJSON() {
      const [left, right, third] = this.links;
      return { id: this.#id, left, right, third };
    }
  }
  const node = new Node();
  const other = new Node();
  node.links = [other, node, other];
  other.links = [node, other, node];

  test("is printed until it repeats", () => {
    const line = print("json", ["m", { node }]);
    expect(line).toContain('"right":"[Circular]"');
    expect(line.length).toBeLessThan(5000);
  });

  test("fails at once, as JSON.stringify does for any cycle, when a transport prints it", () => {
    let error: unknown;
    const logger = new Logger<ILogObj>({ type: "hidden" });
    logger.attachTransport((logObj) => {
      try {
        JSON.stringify(logObj);
      } catch (caught) {
        error = caught;
      }
    });
    logger.info("m", { node });
    expect(String(error)).toMatch(/circular|cyclic/i);
  });
});

test("an endless toJSON does not hang", () => {
  class Endless {
    toJSON() {
      return { a: new Endless(), b: new Endless() };
    }
  }
  const logger = new Logger<ILogObj>({ type: "hidden" });
  let calls = 0;
  logger.attachTransport((logObj) => {
    calls++;
    try {
      JSON.stringify(logObj);
    } catch {
      // too deep, as without tslog
    }
  });
  const start = performance.now();
  logger.info("m", new Endless());
  expect(calls).toBe(1);
  expect(performance.now() - start).toBeLessThan(20_000);
});

test("an object that is logged in several places is printed in each", () => {
  class Money {
    toJSON() {
      return { amount: 3 };
    }
  }
  const price = new Money();
  expect(json(["m", { a: price, b: price, c: price, d: price }])["1"]).toEqual({ a: { amount: 3 }, b: { amount: 3 }, c: { amount: 3 }, d: { amount: 3 } });
});

test("an object that throws for names it does not know keeps its line", () => {
  const env = new Proxy(Object.freeze({ PORT: 1 }), {
    get(target, key) {
      if (typeof key === "symbol" || key in target || ["toJSON", "constructor"].includes(key)) {
        return Reflect.get(target, key);
      }
      throw new ReferenceError(`unknown variable ${key}`);
    },
  });
  expect(json(["m", { env }], { maskValuesOfKeys: [] })["1"]).toEqual({ env: { PORT: 1 } });
});

test("stringifyInline never throws", () => {
  const loop = new ClientError("boom");
  loop.cause = loop;
  const shared = { x: 1 };
  expect(stringifyInline({ a: shared, b: { c: shared } })).toBe('{"a":{"x":1},"b":{"c":{"x":1}}}');
  expect(stringifyInline({ err: loop, n: 1n })).toContain('"cause":"[Circular]"');
  const nameless = Object.defineProperties(new Error("x"), { name: { value: undefined }, message: { value: undefined } });
  const serialized = { name: "Error", message: "", stack: [], nativeError: nameless };
  expect(stringifyInline([serialized])).toBe('[{"name":"Error","message":""}]');
  let nested: Error = new ClientError("innermost");
  for (let i = 0; i < 60; i++) {
    nested = withCause("outer", nested);
  }
  expect(stringifyInline(nested)).not.toContain("innermost");
  const unprintable = {
    toJSON() {
      throw new Error("no json");
    },
    toString() {
      throw new Error("no text");
    },
  };
  expect(stringifyInline(unprintable)).toBe("[unserializable]");
  expect(stringifyInline({ toJSON: () => undefined })).toBe("[object Object]");
  expect([stringifyInline(undefined), stringifyInline(null), stringifyInline(3)]).toEqual(["undefined", "null", "3"]);
});
