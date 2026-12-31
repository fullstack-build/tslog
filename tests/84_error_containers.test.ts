import { inspect } from "node:util";
import { runInNewContext } from "node:vm";
import { type ISettingsParam, Logger } from "../src/index.js";
import { stringifyInline } from "../src/internal/jsonStringifySafe.js";
import { otelFormat, otlpFormat } from "../src/subpaths/presets/otel.js";
import { pinoFormat } from "../src/subpaths/presets/pino.js";
import { serialize, stdSerializers } from "../src/subpaths/serializers/std.js";
import { Logger as SlimLogger } from "../src/subpaths/slim.js";

/** An invented HTTP client error that attaches its request, and prints it through its own toJSON. */
class ClientError extends Error {
  code = "E_CLIENT";
  config = { headers: { Authorization: "Bearer SECRET" } };
  toJSON() {
    return { message: this.message, config: this.config };
  }
}

const FORMATS = { json: "json", pretty: "pretty", pino: pinoFormat(), otel: otelFormat(), otlp: otlpFormat() } as const;

function print(format: keyof typeof FORMATS, args: unknown[], settings: ISettingsParam<any> = {}, logObj?: object, LoggerClass: any = Logger): string {
  const lines: string[] = [];
  const logger = new LoggerClass({ type: "hidden", stack: { capture: "off" }, ...settings }, logObj);
  logger.attachTransport({ format: FORMATS[format], write: (_record: unknown, line: string) => void lines.push(line) });
  logger.error(...args);
  expect(lines).toHaveLength(1);
  return lines[0];
}

describe.each(Object.keys(FORMATS) as (keyof typeof FORMATS)[])("an error inside something else follows errors.fields in %s output", (format) => {
  const shapes: Record<string, () => unknown[]> = {
    "a cause that is an object": () => [new Error("outer", { cause: { err: new ClientError("boom") } })],
    "a cause that is an array": () => [new Error("outer", { cause: [new ClientError("boom")] })],
    "the cause of a nested error": () => ["m", { err: new Error("outer", { cause: { err: new ClientError("boom") } }) }],
  };

  test.each(Object.entries(shapes))("%s", (_name, args) => {
    const text = print(format, args());
    expect(text).toContain("E_CLIENT");
    expect(text).not.toContain("SECRET");
    expect(print(format, args(), {}, undefined, SlimLogger)).not.toContain("SECRET");
  });

  test("the setting is applied inside a cause", () => {
    const args = shapes["a cause that is an object"];
    expect(print(format, args(), { errors: { fields: "all" } })).toContain("SECRET");
    expect(print(format, args(), { errors: { fields: false } })).not.toContain("E_CLIENT");
  });

  test("a listed field that is an error itself", () => {
    const error = Object.assign(new Error("outer"), { driver: new ClientError("boom") });
    expect(print(format, [error], { errors: { fields: ["driver"] } })).not.toContain("SECRET");
  });
});

describe("an error returned by toJSON", () => {
  const wrapped = (): unknown[] => [
    "m",
    { a: { toJSON: () => new ClientError("boom") }, b: { toJSON: () => ({ err: new ClientError("boom"), gone: undefined }) } },
  ];

  test.each([{}, { json: { stableKeyOrder: true } }, { json: { time: "epoch" as const } }])("is written like any other, with %j", (settings) => {
    const line = JSON.parse(print("json", wrapped(), settings));
    expect(line.a).toMatchObject({ name: "Error", message: "boom", code: "E_CLIENT" });
    expect(line.b.err).toMatchObject({ name: "Error", message: "boom", code: "E_CLIENT" });
    expect(JSON.stringify(line)).not.toContain("SECRET");
    expect(print("json", [wrapped()[1]], settings)).not.toContain("SECRET");
  });

  test("the rest of a toJSON result is written as JSON.stringify does", () => {
    expect(JSON.parse(print("json", wrapped())).b).not.toHaveProperty("gone");
    expect(JSON.parse(print("json", ["m", { at: new Date(0), url: new URL("http://a.b/c") }]))).toMatchObject({
      at: "1970-01-01T00:00:00.000Z",
      url: "http://a.b/c",
    });
  });
});

test("tslog/slim limits a nested error in pretty lines", () => {
  const text = print("pretty", ["m", { err: new ClientError("boom") }], {}, undefined, SlimLogger);
  expect(text).toContain('{"err":{"name":"Error","message":"boom","code":"E_CLIENT"}}');
});

test("stdSerializers.err does not print errors attached to a cause", () => {
  const text = JSON.stringify(stdSerializers.err(new Error("outer", { cause: { err: new ClientError("boom") } })));
  expect(text).toContain("boom");
  expect(text).not.toContain("SECRET");
});

describe.each(Object.keys(FORMATS) as (keyof typeof FORMATS)[])("stdSerializers.err in %s output", (format) => {
  const routes: Record<string, (logger: Logger<any>) => Logger<any>> = {
    "use(serialize())": (logger) => logger.use(serialize(stdSerializers)) ?? logger,
    "child() serializers": (logger) => logger.child({}, { serializers: { err: stdSerializers.err } } as any),
  };

  test.each(Object.entries(routes))("masks an object cause and shows simple properties, with %s", (_name, route) => {
    const lines: string[] = [];
    const base = new Logger<any>({ type: "hidden", stack: { capture: "off" }, mask: { keys: ["password"] } });
    base.attachTransport({ format: FORMATS[format], write: (_record, line) => void lines.push(line) });
    const cause = { user: "ann", password: "SECRET", err: new ClientError("inner") };
    route(base).error({ err: Object.assign(new ClientError("boom"), { cause }) }, "m");
    expect(lines).toHaveLength(1);
    for (const text of ["E_CLIENT", "ann", "inner"]) {
      expect(lines[0]).toContain(text);
    }
    expect(lines[0]).not.toContain("SECRET");
  });
});

test("pretty output follows errors.fields for a serialized error", () => {
  const args = () => ["m", { err: stdSerializers.err(new ClientError("boom")) }];
  expect(print("pretty", args())).toContain("code: 'E_CLIENT'");
  expect(print("pretty", args())).not.toContain("SECRET");
  expect(print("pretty", args(), { errors: { fields: false } })).not.toContain("E_CLIENT");
  expect(print("pretty", args(), { errors: { fields: "all" }, pretty: { inspectOptions: { depth: 5 } } })).toContain("SECRET");
});

test("pretty output of a serialized error logged directly", () => {
  const text = print("pretty", [stdSerializers.err(new ClientError("boom"))]);
  expect(text).toContain("boom, E_CLIENT");
  expect(text).toContain("84_error_containers.test.ts");
  expect(text).not.toContain("SECRET");
});

describe("mask.paths and a serialized error", () => {
  const args = (name = "Error") => [{ err: stdSerializers.err(Object.assign(new Error("boom"), { name, token: "SECRET" })) }, "m"];

  test.each(["json", "pretty", "pino"] as const)("a path finds the fields of the native error in %s output", (format) => {
    for (const path of ["err.token", "*.token", "err.*.token"]) {
      expect(print(format, args(), { mask: { paths: [path] } })).not.toContain("SECRET");
      expect(print(format, args("Failure"), { mask: { paths: [path] } })).not.toContain("SECRET");
    }
    expect(print(format, args(), { mask: { paths: ["err.nativeError.token"] } })).not.toContain("SECRET");
    expect(print(format, args(), { mask: { paths: ["err.nativeError"] } })).not.toContain("SECRET");
  });

  test("the native error stays hidden", () => {
    const logger = new Logger<any>({ type: "hidden", mask: { keys: ["password"] } });
    expect(Object.keys((logger.error(args("Failure")[0]) as any).err)).not.toContain("nativeError");
  });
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
  expect(JSON.parse(print("json", ["m", { env }]))).toMatchObject({ env: { PORT: 1 } });
  expect(print("pretty", ["m", { env }])).toContain("PORT: 1");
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
    for (const format of ["json", "pretty", "pino"] as const) {
      const text = print(format, [new Error("boom", { cause: new User() })]);
      expect(text).toContain("7");
      expect(text).not.toContain("SECRET");
    }
  });

  test("whose toJSON returns text or throws", () => {
    const failing = () => {
      throw new Error("no json");
    };
    for (const shown of [() => "user 7", failing]) {
      const text = print("json", [new Error("boom", { cause: new User(shown) })]);
      expect(text).toContain("boom");
      expect(text).not.toContain('"hash"');
    }
  });
});

test("a hash token is not hashed again when a path with a wildcard is set", () => {
  const args = () => [{ err: stdSerializers.err(Object.assign(new Error("boom"), { userId: "u1" })) }, "m"];
  const token = (paths?: string[]) => JSON.parse(print("json", args(), { mask: { keys: ["userId"], censor: "hash", paths } })).err.userId;
  expect(token()).toMatch(/^\[hash:[0-9a-f]{8}\]$/);
  expect(token(["a.*.b"])).toBe(token());
});

test("serialize() leaves an error with its own user property alone", () => {
  const lines: string[] = [];
  const logger = new Logger<any>({ type: "hidden" });
  logger.use(serialize(stdSerializers));
  logger.attachTransport({ format: "json", write: (_record, line) => void lines.push(line) });
  logger.error(Object.assign(new ClientError("boom"), { user: { id: 7 } }));
  expect(JSON.parse(lines[0]).error).toMatchObject({ message: "boom", code: "E_CLIENT", stack: expect.anything() });
  expect(lines[0]).not.toContain("SECRET");
});

describe("pino output", () => {
  test("keeps a name that was assigned to the error", () => {
    const named = Object.assign(new Error("boom"), { name: "ValidationError" });
    expect(JSON.parse(print("pino", [named])).err).toMatchObject({ type: "Error", name: "ValidationError" });
    expect(JSON.parse(print("pino", [new ClientError("boom")])).err).not.toHaveProperty("name");
  });
});

describe("a class with its own inspect method that holds an error", () => {
  class Account {
    #id = 7;
    token = "SECRET";
    lastError = new ClientError("boom");
    constructor(readonly show: (account: Account) => unknown = (account) => `Account<${account.#id}>`) {}
    [inspect.custom]() {
      return this.show(this);
    }
  }

  test("prints what the method returns", () => {
    expect(print("pretty", ["m", { acc: new Account() }])).toContain("Account<7>");
    expect(print("pretty", ["m", { acc: new Account() }])).not.toContain("SECRET");
  });

  test("errors in the returned object follow errors.fields", () => {
    const text = print("pretty", ["m", new Account(({ lastError }) => ({ lastError }))], { pretty: { inspectOptions: { depth: null } } });
    expect(text).toContain("E_CLIENT");
    expect(text).not.toContain("SECRET");
    expect(print("pretty", ["m", new Account(({ lastError }) => ({ lastError }))])).not.toContain("Bearer");
  });

  test("a back reference does not blow up the line", () => {
    const pool: Record<string, unknown> = new Account(({ token, show, ...rest }) => rest) as any;
    pool.connection = { pool, error: new ClientError("boom"), again: { pool } };
    const text = print("pretty", ["m", { pool }]);
    expect(text.length).toBeLessThan(10_000);
    expect(text).not.toContain("SECRET");
  });

  test("many objects that share an error and a parent are printed once", () => {
    class Service {
      peers: Service[] = [];
      constructor(readonly id: number) {}
      [inspect.custom]() {
        return { id: this.id, peers: this.peers };
      }
    }
    const services = Array.from({ length: 60 }, (_, id) => new Service(id));
    const registry = { services, error: new ClientError("boom") };
    for (const service of services) {
      Object.assign(service, { registry, peers: registry });
    }
    expect(print("pretty", ["m", { registry }]).length).toBeLessThan(10_000);
  });

  test("a Map or Set subclass with private state keeps its content", () => {
    class Headers extends Map {
      #writes = 0;
      set(key: unknown, value: unknown) {
        this.#writes++;
        return super.set(key, value);
      }
    }
    class Tags extends Set {
      #writes = 0;
      add(value: unknown) {
        this.#writes++;
        return super.add(value);
      }
    }
    const map = new Headers();
    map.set("id", 42).set("err", new ClientError("boom"));
    const set = new Tags();
    set.add(43).add(new ClientError("boom"));
    const text = print("pretty", ["m", { map, set }]);
    expect(text).toMatch(/42[^]*43/);
    expect(text).not.toContain("SECRET");
  });

  test("frozen objects and arrays", () => {
    const own = Object.freeze({ token: "SECRET", err: new ClientError("boom"), [inspect.custom]: () => "Own<>" });
    class List extends Array {
      [inspect.custom]() {
        return `List<${this.length}>`;
      }
    }
    const text = print("pretty", ["m", { own, list: List.from([{ token: "SECRET", err: new ClientError("boom") }]) }]);
    expect(text).toContain("Own<>");
    expect(text).toContain("List<1>");
    expect(text).not.toContain("SECRET");
  });

  test("a method that returns the object itself", () => {
    const text = print("pretty", ["m", new Account((account) => account)]);
    expect(text).toContain("lastError");
    expect(text).not.toContain("Bearer");
  });
});

describe("class instances in the default log object, with a mask", () => {
  class Session {
    #id = 7;
    user: Record<string, unknown>;
    constructor(user: Record<string, unknown> = { name: "ann" }) {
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
  const recordOf = (logObj: object): any => {
    const logger = new Logger<any>({ type: "hidden", mask: { keys: ["password"] } }, logObj);
    return logger.info("m");
  };

  test("stay usable when the mask has nothing to change", () => {
    const session = new Session();
    const request = new Request("http://a.b/x");
    const members = new Map([["ann", session]]);
    const record = recordOf({
      nested: () => ({ list: [session] }),
      request: () => request,
      members: () => members,
      when: () => new Date(0),
      own: () => ({ toJSON: () => ({ id: 1 }) }),
    });
    expect(JSON.stringify(record.own)).toBe('{"id":1}');
    expect(record.nested.list[0]).toBe(session);
    expect(record.nested.list[0].id).toBe(7);
    expect(record.request.url).toBe("http://a.b/x");
    expect(record.members).toBe(members);
  });

  test("are masked copies when it does, also through a reference or toJSON", () => {
    const direct = new Session({ password: "SECRET" });
    const loop = new Session({ friend: direct });
    loop.user.self = loop;
    const record = recordOf({
      direct: () => direct,
      loop: () => loop,
      map: () => new Map([[1, direct]]),
      set: () => new Set([direct]),
      vault: () => new Vault(),
    });
    expect(record.direct.user.password).toBe("[***]");
    expect(record.loop.user.friend.user.password).toBe("[***]");
    expect(record.loop.user.self).toBe(record.loop);
    expect(record.map.get(1).user.password).toBe("[***]");
    expect([...record.set][0].user.password).toBe("[***]");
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
    for (const text of [JSON.stringify(record), print("json", ["m", { session, changed }], { mask: { keys: ["password"] } })]) {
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
    const direct = JSON.parse(print("json", ["m"], { mask: { keys: ["password"] } }, { bare: () => new Bare() }));
    expect(direct.bare).toEqual({ a: 1 });
    for (const shown of [({ app }: Context) => app, ({ app }: Context) => ({ list: [app.context] })]) {
      expect(JSON.stringify(JSON.parse(print("json", ["m"], { mask: { keys: ["password"] } }, { context: () => new Context(shown) })).context)).toContain(
        '{"a":1}',
      );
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
    const line = print("json", ["m", { customer }], { mask: { keys: ["password"] } });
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

  test("a value returned by a censor function is never replaced or changed", () => {
    const safe = { headers: new Headers({ id: "masked" }) };
    const run = (value: unknown, censor: () => unknown): any => {
      const holder = new Session({ value });
      const logger = new Logger<any>({ type: "hidden", mask: { paths: ["holder.user.value"], censor } }, { holder: () => holder });
      return (logger.info("m") as any).holder.user.value;
    };
    expect(run({ headers: new Headers({ id: "SECRET" }) }, () => safe)).toBe(safe);
    expect(safe.headers.get("id")).toBe("masked");
    expect(run(new Date(5), () => new Date(0)).getTime()).toBe(0);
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

    // A getter that returns something else on every read.
    const shared = { id: 1 };
    const changing = new Session();
    let reads = 0;
    Object.defineProperty(changing, "a", { enumerable: true, get: () => (reads++ === 0 ? shared : { id: 1 }) });
    Object.defineProperty(changing, "b", { enumerable: true, value: shared });
    expect(recordOf({ changing: () => changing }).changing).not.toBe(changing);
  });
});

describe("default log object", () => {
  const values = { map: ["a", new Map([["k", 1]])], set: new Set([7]), url: new URL("http://a.b/c"), pattern: /x+/, bytes: new Uint8Array([1]) };

  test.each([{}, { mask: { keys: ["password"] } }])("keeps Map, Set, URL, RegExp and typed arrays, with %j", (settings) => {
    expect(JSON.parse(print("json", ["m"], settings, values))).toMatchObject({ map: ["a", {}], set: {}, url: "http://a.b/c", pattern: {} });
    let record: any;
    const logger = new Logger<any>({ type: "hidden", ...settings }, values);
    logger.attachTransport((logObj) => void (record = logObj));
    logger.error("m");
    expect(record.map[1]).toEqual(new Map([["k", 1]]));
    expect(record.map[1]).not.toBe(values.map[1]);
    expect(record.set).toEqual(new Set([7]));
  });
});

test("an error of another realm in the default log object stays an error", () => {
  const last = runInNewContext('Object.assign(new TypeError("foreign"), { config: { token: "SECRET" } })');
  for (const settings of [{}, { mask: { keys: ["password"] } }]) {
    const text = print("json", ["m"], settings, { last });
    expect(JSON.parse(text).last).toMatchObject({ name: "TypeError", message: "foreign" });
    expect(text).not.toContain("SECRET");
  }
});

test("an error below the inspect depth is limited when %j prints it", () => {
  const text = print("pretty", ["%j", { a: { b: { c: { err: new ClientError("boom") } } } }], { pretty: { inspectOptions: { depth: 1 } } });
  expect(text).toContain("boom");
  expect(text).not.toContain("SECRET");
});

test("thousands of nested errors are cut off instead of losing the line", () => {
  let error: Error = new Error("innermost");
  for (let i = 0; i < 3000; i++) {
    error = new AggregateError([error], `level ${i}`);
  }
  for (const format of Object.keys(FORMATS) as (keyof typeof FORMATS)[]) {
    expect(print(format, [error])).toContain("level 2999");
  }
});

test("stringifyInline never throws", () => {
  const loop = Object.assign(new ClientError("boom"), { cause: undefined as unknown });
  loop.cause = loop;
  expect(stringifyInline({ err: loop, n: 1n })).toBe('{"err":{"name":"Error","message":"boom","code":"E_CLIENT","cause":"[Circular]"},"n":"1"}');
  const serialized = { name: "Error", message: "boom", stack: [], nativeError: new ClientError("boom") };
  expect(stringifyInline([serialized])).toBe('[{"name":"Error","message":"boom","code":"E_CLIENT"}]');
  expect(stringifyInline({ toJSON: () => undefined })).toBe("[object Object]");
  expect([stringifyInline(undefined), stringifyInline(null), stringifyInline(Number.NaN)]).toEqual(["undefined", "null", "NaN"]);
});
