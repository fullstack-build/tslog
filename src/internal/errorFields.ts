import type { IErrorObject, TErrorFields } from "../interfaces.js";
import { isRealError, safeErrorString, safeGetCause } from "./errorUtils.js";

/**
 * The one rule for what is printed of an error besides `name`, `message`, `stack` and `cause`
 * (the `errors.fields` setting), shared by the JSON, pino, OpenTelemetry and pretty output.
 */

/** Handled by every output on its own, never as an extra field. */
const BUILT_IN = new Set(["name", "message", "stack", "cause", "nativeError", "__proto__"]);

/**
 * Positional metadata that Firefox (fileName/lineNumber/columnNumber) and WebKit (line/column/sourceURL) put on
 * every error. It repeats the first stack frame, so it is only printed when it is asked for by name.
 */
const ENGINE_POSITION = new Set(["fileName", "lineNumber", "columnNumber", "line", "column", "sourceURL"]);

/** An object that is neither an error nor a date: what the default rule leaves out. */
function isData(value: unknown): boolean {
  return typeof value === "object" && value !== null && !(value instanceof Date) && !isRealError(value);
}

/**
 * The extra own properties of `error` that `rule` lets through. Never throws: a property with a throwing getter is
 * skipped. Functions, symbols and `undefined` are left out under every rule.
 *
 * The `errors` of an AggregateError are errors too, so every rule but `false` keeps them, with any plain object
 * among them shown as `"[Object]"`. An object that is only named like an error (`{ name: "SyncError", rows: [] }`)
 * is the caller's own data and keeps all its fields.
 */
export function errorFields(error: object, rule: TErrorFields = "primitive"): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const all = rule === "all" || !isRealError(error);
  if (rule === false && !all) {
    return out;
  }
  const names = !all && Array.isArray(rule) ? rule : undefined;
  let keys: string[];
  try {
    keys = names ?? Object.keys(error);
  } catch {
    return out;
  }
  for (const key of new Set([...keys, "errors"])) {
    if (BUILT_IN.has(key) || (names === undefined && ENGINE_POSITION.has(key))) {
      continue;
    }
    try {
      const value = Object.hasOwn(error, key) ? (error as Record<string, unknown>)[key] : undefined;
      if (value === undefined || typeof value === "function" || typeof value === "symbol") {
        continue;
      }
      if (all || names?.includes(key) || typeof value !== "object" || value === null || value instanceof Date) {
        out[key] = value;
      } else if (key === "errors" && Array.isArray(value) && !value.every(isData)) {
        out[key] = value.some(isData) ? value.map((item) => (isData(item) ? "[Object]" : item)) : value;
      }
    } catch {
      // a throwing getter skips that property, keeps the rest
    }
  }
  return out;
}

/** The entries of an AggregateError's `errors`, or nothing when that property holds no error at all. */
export function containedErrors(errors: unknown): unknown[] {
  return Array.isArray(errors) && errors.some(isRealError) ? errors : [];
}

/** Recognize a serialized {@link IErrorObject}: the native error plus parsed frames. Plain user objects never match. */
export function isErrorObject(value: unknown): value is IErrorObject {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  try {
    return isRealError(candidate.nativeError) && typeof candidate.name === "string" && Array.isArray(candidate.stack);
  } catch {
    // a Proxy that throws for names it does not know
    return false;
  }
}

/** The printable form of a serialized error: its own members without `nativeError`, then the fields `rule` allows. */
export function printableError(error: IErrorObject, rule: TErrorFields | undefined): Record<string, unknown> {
  const { nativeError, ...own } = error as unknown as Record<string, unknown>;
  return { ...own, ...errorFields(nativeError as Error, rule), ...own };
}

/**
 * Attach the native error to its serialized form. A real error is hidden from enumeration, so that a transport
 * running `JSON.stringify(record)` only prints the serialized form, while `record.nativeError` still works.
 */
export function setNativeError<T extends object>(target: T, nativeError: unknown): T {
  return Object.defineProperty(target, "nativeError", { value: nativeError, enumerable: !isRealError(nativeError), writable: true, configurable: true });
}

/** Carry a hidden `nativeError` from `source` to a spread copy of it (a spread drops hidden properties). */
export function keepNativeError<T extends object>(source: object, copy: T): T {
  const nativeError = (source as Partial<IErrorObject>).nativeError;
  return nativeError === undefined || Object.hasOwn(copy, "nativeError") ? copy : setNativeError(copy, nativeError);
}

/* ------------------------------------------------------------------------------------------------ */
/* Pretty output: errors inside logged objects                                                       */
/* ------------------------------------------------------------------------------------------------ */

const CUSTOM_INSPECT = Symbol.for("nodejs.util.inspect.custom");

/** What {@link limitNestedErrors} did so far: the copies it made, and objects that need none, all the way down. */
interface LimitState {
  copies: Map<unknown, object>;
  clean: Set<object>;
}
const newLimitState = (): LimitState => ({ copies: new Map(), clean: new Set() });

/**
 * Apply the rule to every error inside `args` before `inspect` prints them, which would show all own properties.
 *
 * Only an error that would print too much, or a serialized one that would print too little, is replaced, and only
 * the objects leading to it are copied; everything else is passed on by reference, and the caller's objects are
 * never written to. The search follows cycles once. It ignores the inspect depth, because `%o` and `%j` do too.
 *
 * @param state - shared with what the inspect methods of classes return during the same `inspect` call: new copies
 * on every call would hide a cycle from it.
 */
export function limitNestedErrors(args: unknown[], rule: TErrorFields = "primitive", state: LimitState = newLimitState()): unknown[] {
  const { copies, clean } = state;
  const holders = new Map<object, object[]>([[args, []]]);
  const affected = new Set<object>();
  let level: object[] = [args];
  while (level.length > 0) {
    const next: object[] = [];
    for (const holder of level) {
      if (printsWrong(holder, rule)) {
        affected.add(holder);
      }
      for (const child of childrenOf(holder, rule)) {
        if (typeof child !== "object" || child === null || clean.has(child)) {
          continue;
        }
        if (copies.has(child)) {
          affected.add(holder);
          continue;
        }
        const known = holders.get(child);
        if (known !== undefined) {
          known.push(holder);
        } else {
          holders.set(child, [holder]);
          next.push(child);
        }
      }
    }
    level = next;
  }
  // A Set visits entries added while iterating, so this walks all the way up to `args`.
  for (const node of affected) {
    for (const holder of holders.get(node) as object[]) {
      affected.add(holder);
    }
  }
  for (const node of holders.keys()) {
    if (!affected.has(node)) {
      clean.add(node);
    }
  }
  if (affected.size === 0) {
    return args;
  }
  // Create every copy before filling any, so cycles need no recursion.
  for (const node of affected) {
    copies.set(node, emptyCopy(node));
  }
  const copyOf = (value: unknown): unknown => copies.get(value) ?? value;
  for (const node of affected) {
    fillCopy(node, copies.get(node) as object, rule, copyOf, state);
  }
  return copies.get(args) as unknown[];
}

/** The fields that `rule` allows and a serialized error does not show, because its native error is hidden. */
function hiddenFields(error: IErrorObject, rule: TErrorFields): [string, unknown][] {
  return Object.entries(errorFields(error.nativeError, rule)).filter(([key]) => !Object.hasOwn(error, key));
}

/** A copy of a serialized error that shows them. */
export function withHiddenFields(error: IErrorObject, rule: TErrorFields = "primitive"): IErrorObject {
  return keepNativeError(error, { ...error, ...Object.fromEntries(hiddenFields(error, rule)) });
}

/** Whether `inspect` would show more of `error` than the rule allows, or less of a serialized one. */
function printsWrong(error: object, rule: TErrorFields): boolean {
  if (isErrorObject(error)) {
    return hiddenFields(error, rule).length > 0;
  }
  if (rule === "all" || !isRealError(error)) {
    return false;
  }
  try {
    const allowed = errorFields(error, rule);
    return (
      typeof (error as { [CUSTOM_INSPECT]?: unknown })[CUSTOM_INSPECT] === "function" ||
      Object.keys(error).some((key) => !BUILT_IN.has(key) && !Object.hasOwn(allowed, key)) ||
      (Object.hasOwn(error, "errors") && (error as { errors?: unknown }).errors !== allowed.errors)
    );
  } catch {
    return true;
  }
}

/** Everything `inspect` prints below `holder`. Getters are not called, because `inspect` does not call them either. */
function childrenOf(holder: object, rule: TErrorFields): unknown[] {
  if (isRealError(holder)) {
    const { errors, ...fields } = errorFields(holder, rule);
    return [safeGetCause(holder), ...(Array.isArray(errors) ? errors : [errors]), ...Object.values(fields)];
  }
  if (Array.isArray(holder)) {
    return holder;
  }
  if (ArrayBuffer.isView(holder)) {
    return [];
  }
  const out: unknown[] = [];
  try {
    if (holder instanceof Map) {
      for (const [key, value] of holder) {
        out.push(key, value);
      }
    } else if (holder instanceof Set) {
      for (const value of holder) {
        out.push(value);
      }
    }
    for (const key of Reflect.ownKeys(holder)) {
      out.push(Object.getOwnPropertyDescriptor(holder, key)?.value);
    }
    if (isErrorObject(holder)) {
      out.push(...hiddenFields(holder, rule).map(([, value]) => value));
    }
  } catch {
    // a hostile Proxy: print what could be read so far
  }
  return out;
}

function emptyCopy(node: object): object {
  if (Array.isArray(node)) {
    return [];
  }
  const prototype = Object.getPrototypeOf(node);
  if (isRealError(node)) {
    // Settle `stack` while the prototype is still Error.prototype, see maskError in core/masking.ts.
    const stack = { value: safeStack(node), writable: true, configurable: true };
    return Object.setPrototypeOf(Object.defineProperty(new Error(), "stack", stack), prototype);
  }
  const copy = node instanceof Map ? new Map() : node instanceof Set ? new Set() : {};
  return Object.setPrototypeOf(copy, prototype);
}

function fillCopy(node: object, copy: object, rule: TErrorFields, copyOf: (value: unknown) => unknown, nested: LimitState): void {
  const define = (key: PropertyKey, value: unknown, enumerable: boolean): void => {
    Object.defineProperty(copy, key, { value, enumerable, writable: true, configurable: true });
  };
  if (Array.isArray(node)) {
    (copy as unknown[]).length = node.length;
    node.forEach((item, index) => {
      (copy as unknown[])[index] = copyOf(item);
    });
  }
  if (isRealError(node)) {
    if (CUSTOM_INSPECT in node) {
      // It may print what the rule leaves out.
      define(CUSTOM_INSPECT, undefined, false);
    }
    const isEnumerable = (key: string): boolean => Object.prototype.propertyIsEnumerable.call(node, key);
    for (const key of ["name", "message"] as const) {
      define(key, safeErrorString(node, key, key === "name" ? "Error" : ""), isEnumerable(key));
    }
    if (Object.hasOwn(node, "cause")) {
      define("cause", copyOf(safeGetCause(node)), isEnumerable("cause"));
    }
    for (const [key, value] of Object.entries(errorFields(node, rule))) {
      define(key, key === "errors" && Array.isArray(value) ? value.map(copyOf) : copyOf(value), isEnumerable(key));
    }
    return;
  }
  if (node instanceof Map) {
    for (const [key, value] of node) {
      Map.prototype.set.call(copy, copyOf(key), copyOf(value));
    }
  } else if (node instanceof Set) {
    for (const value of node) {
      Set.prototype.add.call(copy, copyOf(value));
    }
  }
  for (const key of Array.isArray(node) ? [] : Reflect.ownKeys(node)) {
    if (key === CUSTOM_INSPECT) {
      continue;
    }
    const descriptor = Object.getOwnPropertyDescriptor(node, key) as PropertyDescriptor;
    Object.defineProperty(copy, key, "value" in descriptor ? { ...descriptor, value: copyOf(descriptor.value) } : descriptor);
  }
  if (isErrorObject(node)) {
    for (const [key, value] of hiddenFields(node, rule)) {
      define(key, copyOf(value), true);
    }
  }
  const inspect = (node as { [CUSTOM_INSPECT]?: unknown })[CUSTOM_INSPECT];
  if (typeof inspect === "function") {
    // A class decides itself what it shows. Its method runs on the original, whose private state the copy lacks.
    const value = (...options: unknown[]): unknown => {
      const shown: unknown = inspect.apply(node, options);
      return shown === node ? copy : limitNestedErrors([shown], rule, nested)[0];
    };
    define(CUSTOM_INSPECT, value, false);
  }
}

function safeStack(error: Error): unknown {
  try {
    return error.stack;
  } catch {
    return undefined;
  }
}
