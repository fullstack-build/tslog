import { inspect } from "node:util";
import { runInNewContext } from "node:vm";
import { Logger } from "../src/index.node.js";
import { Logger as SlimLogger } from "../src/subpaths/slim.js";

/**
 * pino's `child(bindings, { serializers })`, which Fastify calls on a `loggerInstance`. A serializer often
 * exists to keep secrets out of the log, so most of these tests check that the raw value never gets through.
 */

type Fields = Record<string, unknown>;

const SECRET = "Bearer secret-token";
const request = { method: "GET", url: "/", headers: { authorization: SECRET } };
const req = (value: typeof request) => ({ method: value.method, url: value.url });
const user = (value: { id: number }) => ({ id: value.id });

const hidden = (settings: Fields = {}, logObj?: Fields) => new Logger<Fields>({ type: "hidden", ...settings }, logObj);

/**
 * Like pino's standard serializers: the result has its own prototype and keeps the original under an
 * ENUMERABLE symbol, which JSON skips and inspect prints.
 */
const rawReference = Symbol("pino-raw-err-ref");
const pinoResult = (raw: unknown, fields: Fields): Fields => Object.assign(Object.create({ raw: null }), fields, { [rawReference]: raw });

/** pino's standard error serializer: a copy with everything attached to the error. */
function standardErr(error: Error & Fields): Fields {
  const attached = Object.entries(error).map(([key, value]) => [key, value instanceof Error ? standardErr(value as Error & Fields) : value]);
  return pinoResult(error, { ...Object.fromEntries(attached), type: error.name, message: error.message, stack: error.stack });
}

describe("pino-style child({}, { serializers })", () => {
  test("Fastify's options are not taken for a default log object", () => {
    // Exactly the keys Fastify passes. As log object functions the serializers ran without a value and threw.
    const options = { serializers: { req, res: (reply: { statusCode: number }) => reply.statusCode }, logger: undefined, genReqId: undefined };
    const logger = hidden({ name: "app" }, { service: "checkout" });
    for (const child of [
      logger.child({}, options),
      logger.getSubLogger({}, options),
      new SlimLogger<Fields>({ type: "hidden" }, { service: "checkout" }).child({}, options),
    ]) {
      const record = child.info("Server listening") as Fields;
      expect(record).toMatchObject({ "0": "Server listening", service: "checkout" });
      expect(record).not.toHaveProperty("serializers");
      expect(record).not.toHaveProperty("genReqId");
    }
  });

  test("a real default log object is never mistaken for them", () => {
    const logger = hidden({}, { parent: true });
    const logObjects: Fields[] = [
      { level: "gold", name: "customer" },
      { serializers: ["json"] },
      { serializers: { json: "enabled" } },
      { serializers: null },
      {},
    ];
    for (const logObj of logObjects) {
      const record = logger.child({}, logObj).info("message") as Fields;
      expect(record).not.toHaveProperty("parent");
      expect(record).toMatchObject(logObj);
    }
  });

  test("every serializer runs on its field, in each call shape, and the caller's object stays as it is", () => {
    const child = hidden().child({}, { serializers: { req, user } });
    const fields = { req: request, user: { id: 1, password: SECRET }, other: 1 };
    const expected = { req: { method: "GET", url: "/" }, user: { id: 1 }, other: 1 };

    expect(child.info(fields)).toMatchObject(expected);
    expect(child.info(fields, "message")?.["0"]).toEqual(expected);
    expect(child.info("message", fields)?.["1"]).toEqual(expected);
    expect(child.info("message", 1, fields)?.["2"]).toEqual(expected);
    expect(fields.req).toBe(request);
    expect(fields.user.password).toBe(SECRET);
  });

  test("other arguments, absent fields and inherited fields are left alone", () => {
    const child = hidden().child({}, { serializers: { req: () => "serialized" } });
    const record = child.info("text", ["req"], 1, null, undefined) as Fields;
    expect([record["0"], record["1"], record["2"], record["3"], record["4"]]).toEqual(["text", ["req"], 1, null, undefined]);
    expect(child.info({ req: undefined, other: 1 })).toMatchObject({ req: undefined, other: 1 });
    expect(Object.hasOwn(child.info("message", Object.create({ req: request }))?.["1"] as object, "req")).toBe(false);
  });

  test("serializers inherited through the prototype count: Fastify builds a route's map on its plugin's", () => {
    const plugin = { user };
    const onlyInherited = hidden().child({}, { serializers: Object.create(plugin) });
    const withOwn = hidden().child({}, { serializers: Object.assign(Object.create(plugin), { req }) });
    for (const child of [onlyInherited, withOwn]) {
      const record = child.info({ user: { id: 1, password: SECRET } }) as Fields;
      expect(record.user).toEqual({ id: 1 });
      expect(record).not.toHaveProperty("serializers");
    }
    expect(withOwn.info({ req: request })?.req).toEqual({ method: "GET", url: "/" });
  });

  test("sub-loggers inherit serializers, and their own replace those for the same field", () => {
    const root = hidden();
    const base = root.child({}, { serializers: { req, user } });
    const route = base.child({}, { serializers: { req: (value: typeof request) => Object.keys(value.headers) } });

    // The route's serializer gets the raw request, not the output of the base serializer.
    expect(route.info({ req: request })?.req).toEqual(["authorization"]);
    expect(route.child({ name: "db" }).info({ user: { id: 1, password: SECRET } })?.user).toEqual({ id: 1 });
    // Neither the base logger nor the root is affected.
    expect(base.info({ req: request })?.req).toEqual({ method: "GET", url: "/" });
    expect(root.info({ req: request })?.req).toEqual(request);
  });

  test("bindings are serialized once, for the call that adds them and for later sub-loggers", () => {
    let calls = 0;
    const counting = (value: { id: number }) => {
      calls++;
      return user(value);
    };
    const secretUser = { id: 1, password: SECRET };
    const together = hidden().child({ bindings: { user: secretUser } }, { serializers: { user: counting } });
    const later = hidden()
      .child({}, { serializers: { user: counting } })
      .child({ bindings: { user: secretUser } });
    for (const logger of [together, later, later.child({ bindings: { requestId: "r-1" } })]) {
      expect(logger.info("message")?.user).toEqual({ id: 1 });
    }
    expect(calls).toBe(2);
  });

  test("a field added by middleware is serialized, and the mask applies to what a serializer returns", () => {
    const logger = hidden({ mask: { keys: ["token"] } });
    logger.use((context) => {
      context.args = [{ user: { id: 7, password: SECRET } }];
      return context;
    });
    const child = logger.child({}, { serializers: { user: (value: { id: number }) => ({ id: value.id, token: SECRET }) } });
    expect(child.info("replaced")?.user).toEqual({ id: 7, token: "[***]" });
  });

  test("a failing serializer never lets the raw value through", () => {
    const fail = () => {
      throw new Error("broken serializer");
    };
    const child = hidden().child({}, { serializers: { req: fail, err: fail } });
    expect(child.info({ req: request, other: 1 })).toMatchObject({ req: "[serializer failed]", other: 1 });
    expect(child.error("failed", new Error(SECRET))?.["1"]).toEqual({ error: "[serializer failed]" });
  });

  test("throwing getters and hostile objects neither crash the caller nor leak", () => {
    const child = hidden().child({}, { serializers: { user } });
    const lazy = Object.defineProperty({ user: { id: 1, password: SECRET } } as Fields, "lazy", {
      enumerable: true,
      get: () => {
        throw new Error("lazy");
      },
    });
    const record = child.info("message", lazy) as Fields;
    expect((record["1"] as Fields).user).toEqual({ id: 1 });

    const ownGetter = {
      get user() {
        throw new Error("unreadable");
      },
    };
    expect(child.info("message", ownGetter)?.["1"]).toEqual({ user: "[serializer failed]" });

    const hostile = new Proxy({ user: { id: 1, password: SECRET } } as Fields, {
      ownKeys: () => {
        throw new Error("trap");
      },
    });
    expect(child.info("message", hostile)?.["1"]).toBe("[serializer failed]");
  });

  test("an empty serializer map is one without serializers, not a default log object", () => {
    const base = hidden({}, { service: "checkout" }).child({}, { serializers: { user } });
    for (const serializers of [{}, { req: undefined }]) {
      const record = base.child({}, { serializers }).info({ user: { id: 1, password: SECRET } }) as Fields;
      expect(record).toMatchObject({ service: "checkout", user: { id: 1 } });
      expect(record).not.toHaveProperty("serializers");
    }
  });

  test("a getter that reads a serialized field still sees the raw value", () => {
    const fields = {
      req: request,
      get method() {
        return this.req.method.toLowerCase() + Object.keys(this.req.headers).length;
      },
    };
    expect(
      hidden()
        .child({}, { serializers: { req: () => 1 } })
        .info(fields),
    ).toMatchObject({ req: 1, method: "get1" });
  });

  test("serializers can use helpers of their map through `this`", () => {
    const serializers = {
      pick: (value: typeof request) => value.url,
      req(value: typeof request) {
        return this.pick(value);
      },
    };
    expect(hidden().child({}, { serializers }).info({ req: request })?.req).toBe("/");
  });

  test("built-ins with internal slots that carry a serialized field are logged as plain fields", () => {
    const secretUser = { id: 1, password: SECRET };
    const child = hidden({ mask: { keys: ["other"] } }).child({}, { serializers: { user } });
    for (const value of [new Map([["a", 1]]), new Set([1]), new Date(0), new URL("http://localhost/"), /x/]) {
      const logged = child.info("message", Object.assign(value, { user: secretUser }))?.["1"] as Fields;
      expect(logged.user).toEqual({ id: 1 });
      expect(inspect(logged)).not.toContain(SECRET);
    }
  });

  test("a class that decides how it is printed keeps doing so", () => {
    class Session {
      user = { id: 1, password: SECRET };
      token = SECRET;
      #id = "s-1";
      toJSON() {
        return { session: this.#id };
      }
      [inspect.custom]() {
        return `Session<${this.#id}>`;
      }
    }
    const child = hidden().child({}, { serializers: { user } });
    const copy = child.info("message", new Session())?.["1"] as Session;
    expect(copy).toBeInstanceOf(Session);
    expect(copy.user).toEqual({ id: 1 });
    expect(JSON.stringify(copy)).toBe('{"session":"s-1"}');
    expect(inspect(copy)).toBe("Session<s-1>");
  });
});

describe("pino-style err serializers", () => {
  const failure = () => Object.assign(new Error("boom"), { config: { auth: SECRET }, inner: new Error(SECRET) });
  const hide = () => ({ message: "hidden" });

  test("the one Fastify adds when it wraps the logger is not used, so errors keep tslog's own format", () => {
    const wrapped = hidden().child({}, { serializers: { req, err: standardErr }, logger: undefined, genReqId: undefined });
    const error = failure();
    expect((wrapped.error({ err: error }, "failed")?.["0"] as Fields).err).toBe(error);
    expect(wrapped.error("failed", error)?.["1"]).toMatchObject({ name: "Error", message: "boom", nativeError: error });
    expect(wrapped.info({ req: request })?.req).toEqual({ method: "GET", url: "/" });

    // The user's own, on the logger itself or on a route, is used.
    const own = hidden().child({}, { serializers: { err: hide } });
    const wrappedOwn = own.child({}, { serializers: { req, err: standardErr }, logger: undefined, genReqId: undefined });
    for (const logger of [wrappedOwn, wrapped.child({}, { serializers: { err: hide } })]) {
      expect((logger.error({ err: error }, "failed")?.["0"] as Fields).err).toEqual({ message: "hidden" });
    }
  });

  test("applies to nested errors, to errors passed directly and to the error key", () => {
    const child = hidden().child({}, { serializers: { err: hide } });
    expect(child.error({ err: failure() }, "failed")?.["0"]).toEqual({ err: { message: "hidden" } });
    expect(child.error({ error: failure() }, "failed")?.["0"]).toEqual({ error: { message: "hidden" } });
    expect(child.error("failed", failure())?.["1"]).toEqual({ error: { message: "hidden" } });
    expect(child.error(failure())).toMatchObject({ error: { message: "hidden" } });
    // From another realm (vm, iframe, test runner), where instanceof fails.
    expect(child.error("failed", runInNewContext("new Error('secret')"))?.["1"]).toEqual({ error: { message: "hidden" } });
    // The fallback is for errors only: text under the error key is not an error.
    expect(child.error({ error: "text", other: 1 })).toMatchObject({ error: "text", other: 1 });
  });

  test("a serializer named like the error key wins over err there", () => {
    const child = hidden({ json: { errorKey: "failure" } }).child({}, { serializers: { err: () => "from err", failure: hide } });
    expect(child.error("failed", failure())?.["1"]).toEqual({ failure: { message: "hidden" } });
    expect(child.error({ failure: failure(), err: failure() }, "failed")?.["0"]).toEqual({ failure: { message: "hidden" }, err: "from err" });
  });

  test("may return an error, a primitive or nothing", () => {
    const replacement = new Error("replacement");
    const returning = (value: unknown) => hidden().child({}, { serializers: { err: () => value } });
    expect(returning(replacement).error("failed", failure())?.["1"]).toMatchObject({ message: "replacement", nativeError: replacement });
    expect(returning("text").error({ err: failure() })).toMatchObject({ err: "text" });
    expect((returning(undefined).error({ err: failure() }, "failed")?.["0"] as Fields).err).toBeUndefined();
  });

  test("without one, an error that carries a serialized field stays an error", () => {
    const child = hidden().child({}, { serializers: { req } });
    expect(child.error("failed", Object.assign(new Error("boom"), { req: request }))?.["1"]).toMatchObject({ name: "Error", message: "boom" });
  });

  test("results built on pino's standard serializers never print the original, at any depth", () => {
    const err = (error: Error & Fields) => {
      const result = standardErr(error);
      delete result.config;
      const inner = pinoResult(SECRET, { message: "inner" });
      const loop: Fields = { inner };
      loop.self = loop;
      return Object.assign(result, { inner, aggregateErrors: [inner, 1], loop, at: new Date(0) });
    };
    const lines: string[] = [];
    const logger = hidden({ mask: undefined });
    logger.attachTransport({ format: "pretty", write: (_record, line) => void lines.push(line) });
    const child = logger.child({}, { serializers: { err } });
    const logged = (child.error({ err: failure() }, "failed")?.["0"] as Fields).err as Fields;
    child.error("failed", failure());

    expect(logged).toMatchObject({ type: "Error", message: "boom", inner: { message: "inner" }, aggregateErrors: [{ message: "inner" }, 1], at: new Date(0) });
    expect((logged.loop as Fields).self).toBe(logged.loop);
    expect(inspect(logged, { depth: null })).not.toContain(SECRET);
    expect(lines).toHaveLength(2);
    for (const line of lines) {
      expect(line).toContain("inner");
      expect(line).not.toContain(SECRET);
      expect(line).not.toContain("pino-raw");
    }
  });
});
