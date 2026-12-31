import { keepNativeError } from "../internal/errorFields.js";

/** pino's serializer map: field name → function that returns what should be logged for that field. */
export type Serializers = Record<string, (value: unknown) => unknown>;

/** What {@link serializeFields} needs to know about the logger. */
export interface SerializeContext {
  serializers: Serializers;
  /** The field an Error is logged under (`json.errorKey`). */
  errorKey: string;
  isError: (value: unknown) => boolean;
}

const FAILED = "[serializer failed]";

/** `util.inspect.custom`, spelled out so this module needs no Node import. */
const INSPECT = Symbol.for("nodejs.util.inspect.custom");

/**
 * Support for pino's `child(bindings, { serializers })` call, which is how Fastify wraps a `loggerInstance`.
 *
 * tslog reads the second argument as the sub-logger's default log object, whose functions run on every log
 * call: the serializers would run without their value and throw. Dropping them is not an option either, since
 * `log.info({ req })` would then print the raw request with all of its headers. So they are applied like pino
 * does: to the top-level fields of logged objects and to bindings, where a sub-logger's serializer replaces
 * the inherited one for the same field.
 *
 * @returns the inherited serializers extended by those in `value`, or `undefined` when `value` is an ordinary
 * log object.
 */
export function mergePinoSerializers(value: unknown, inherited: Serializers | undefined): Serializers | undefined {
  const map = (value as { serializers?: unknown } | null | undefined)?.serializers;
  if (typeof map !== "object" || map === null || Array.isArray(map)) {
    return undefined;
  }
  const merged: Serializers = { ...inherited };
  let functions = 0;
  let others = 0;
  // for...in on purpose: Fastify puts the serializers of a plugin on the prototype of those of its routes.
  for (const key in map) {
    const serializer = (map as Record<string, unknown>)[key];
    if (typeof serializer === "function") {
      functions++;
      // Only Fastify's own wrapping call passes `genReqId`. The `err` in it is not the user's choice but
      // pino's standard one, which copies everything attached to an error. tslog's error format stays instead.
      if (key !== "err" || !Object.hasOwn(value as object, "genReqId")) {
        merged[key] = serializer as Serializers[string];
      }
    } else if (serializer !== undefined) {
      others++;
    }
  }
  // An empty map is one without serializers. A map of plain values belongs to somebody's log object.
  return functions > 0 || others === 0 ? merged : undefined;
}

/**
 * Apply the serializers to one log argument (or to a bag of bindings) and return the result. The original is
 * never changed.
 */
export function serializeFields<T>(arg: T, context: SerializeContext): T;
export function serializeFields(arg: unknown, context: SerializeContext): unknown {
  if (typeof arg !== "object" || arg === null || Array.isArray(arg)) {
    return arg;
  }
  const { serializers, errorKey, isError } = context;
  try {
    // As in pino, `err` also covers the error key when that has no serializer of its own.
    const errorSerializer = Object.hasOwn(serializers, errorKey) ? errorKey : "err";
    if (isError(arg)) {
      if (!Object.hasOwn(serializers, errorSerializer)) {
        return arg;
      }
      const result = serialize(serializers, errorSerializer, () => arg);
      return isError(result) ? result : { [errorKey]: result };
    }
    const source = arg as Record<PropertyKey, unknown>;
    const replaced: PropertyDescriptorMap = {};
    const replace = (field: string, serializer: string): void => {
      replaced[field] = { value: serialize(serializers, serializer, () => source[field]), enumerable: true, writable: true, configurable: true };
    };
    for (const key of Object.keys(serializers)) {
      if (Object.hasOwn(arg, key)) {
        replace(key, key);
      }
    }
    if (errorSerializer === "err" && Object.hasOwn(serializers, "err") && Object.hasOwn(arg, errorKey) && isError(source[errorKey])) {
      replace(errorKey, "err");
    }
    if (Object.keys(replaced).length === 0) {
      return arg;
    }
    // Copied by descriptor: getters of other fields must not run here, and a class keeps its prototype. What
    // still runs code later (getters, toJSON, a custom inspect) stays bound to the original, because it may
    // read #private fields or the raw value of a serialized one.
    const fields: PropertyDescriptorMap = Object.getOwnPropertyDescriptors(arg);
    for (const key of Object.keys(fields)) {
      const { get, enumerable } = fields[key];
      if (get !== undefined) {
        fields[key] = { get: get.bind(arg), enumerable, configurable: true };
      }
    }
    for (const name of ["toJSON", INSPECT]) {
      const method = source[name];
      if (typeof method === "function") {
        fields[name as string] = { value: method.bind(arg), enumerable: false, writable: true, configurable: true };
      }
    }
    // A Map, Date or URL keeps its content in internal slots, which a copy lacks: with their prototype it
    // would throw later. Such a copy becomes a plain object with the fields.
    const prototype = Object.prototype.toString.call(arg) === "[object Object]" ? Object.getPrototypeOf(arg) : Object.prototype;
    return Object.create(prototype, { ...fields, ...replaced });
  } catch {
    // A hostile object (Proxy, throwing getter) must neither crash the caller nor get past the serializers.
    return FAILED;
  }
}

/** Run one serializer. A failure never falls back to the raw value: hiding parts of it is what it is for. */
function serialize(serializers: Serializers, name: string, read: () => unknown): unknown {
  try {
    const value = read();
    // Called on the map, so serializers can share helpers through `this`.
    return value === undefined ? value : withoutRawReferences(serializers[name](value), new Map());
  } catch {
    return FAILED;
  }
}

/**
 * pino's standard serializers keep the original request, response or error on their result, under a symbol.
 * JSON skips symbols, but inspect prints them, so pretty output would show everything the serializer left out.
 */
function withoutRawReferences(value: unknown, copies: Map<object, unknown>): unknown {
  if (typeof value !== "object" || value === null) {
    return value;
  }
  if (copies.has(value)) {
    return copies.get(value);
  }
  if (Array.isArray(value)) {
    const items: unknown[] = [];
    copies.set(value, items);
    for (const item of value) {
      items.push(withoutRawReferences(item, copies));
    }
    return items;
  }
  const prototype = Object.getPrototypeOf(value);
  const isPlain = prototype === Object.prototype || prototype === null;
  // Class instances (Date, Map, ...) are values of their own; pino's results have a prototype too.
  if (!isPlain && !Object.getOwnPropertySymbols(value).some((symbol) => symbol.description?.startsWith("pino-raw-"))) {
    return value;
  }
  const copy: Record<string, unknown> = {};
  copies.set(value, copy);
  for (const [key, item] of Object.entries(value)) {
    copy[key] = withoutRawReferences(item, copies);
  }
  // Hidden from output, but the error rule needs it.
  return keepNativeError(value, copy);
}
