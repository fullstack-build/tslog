import type { IErrorObject, TErrorFields } from "../interfaces.js";
import { isRealError } from "./errorUtils.js";
import { safeRead } from "./safeRead.js";

/**
 * The one rule for what is printed of an error besides `name`, `message`, `stack` and `cause` (the `errorFields`
 * setting), shared by JSON and pretty output.
 */

/** Handled by the output itself, never as an extra field. */
const BUILT_IN = ["name", "message", "stack", "cause", "nativeError", "__proto__"];

/** Object.hasOwn is missing in the first Node 16 releases and older browsers. */
export const hasOwn = (value: object, key: string): boolean => Object.getOwnPropertyDescriptor(value, key) !== undefined;

/** An object that is neither an error nor a date: what the default rule leaves out. */
function isData(value: unknown): boolean {
  return typeof value === "object" && value !== null && !(value instanceof Date) && !isRealError(value);
}

/** The masking of the logger that owns a settings object: the formatting functions only receive the settings. */
const maskBySettings = new WeakMap<object, (fields: Record<string, unknown>) => Record<string, unknown>>();

/** Remember how the logger that owns `settings` masks the fields of an error. */
export function bindErrorFieldMask(settings: object, mask: (fields: Record<string, unknown>) => Record<string, unknown>): void {
  maskBySettings.set(settings, mask);
}

/** `value` as the logger that owns `settings` masks it. */
export function maskValue(value: unknown, settings: object): unknown {
  return maskBySettings.get(settings)?.({ cause: value }).cause ?? value;
}

/**
 * The extra own properties of `error` that the `errorFields` setting lets through, masked. Never throws: a property
 * with a throwing getter is skipped. Functions, symbols and `undefined` are always left out.
 *
 * The `errors` of an AggregateError are errors too, so every rule but `false` keeps them, with any plain object among
 * them shown as `"[Object]"`. An object that is only named like an error (`{ name: "SyncError", rows: [] }`) is the
 * caller's own data and keeps all its fields.
 */
export function errorFields(error: object, settings: { errorFields?: TErrorFields }): Record<string, unknown> {
  const rule = settings.errorFields ?? "primitive";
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
    try {
      const value = !BUILT_IN.includes(key) && hasOwn(error, key) ? (error as Record<string, unknown>)[key] : undefined;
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
  const mask = maskBySettings.get(settings);
  return mask != null ? mask(out) : out;
}

/** The entries of an AggregateError's `errors`, or nothing when that property holds no error at all. */
export function containedErrors(errors: unknown): unknown[] {
  return Array.isArray(errors) && errors.some(isRealError) ? errors : [];
}

/** Recognize a serialized {@link IErrorObject}: the native error plus parsed frames. Plain user objects never match. */
export function isErrorObject(value: unknown): value is IErrorObject {
  const candidate = value as Partial<IErrorObject> | null | undefined;
  return typeof candidate === "object" && isRealError(safeRead(candidate, "nativeError")) && Array.isArray(safeRead(candidate, "stack"));
}

/** The printable form of a serialized error: its own members without `nativeError`, then the fields the setting allows. */
export function printableError(error: IErrorObject, settings: { errorFields?: TErrorFields }): Record<string, unknown> {
  const { nativeError, ...own } = error as unknown as Record<string, unknown>;
  return { ...own, ...errorFields(nativeError as Error, settings), ...own };
}

/**
 * Attach the native error to its serialized form. A real error is hidden from enumeration, so that a transport
 * running `JSON.stringify(logObj)` only prints the serialized form, while `logObj.nativeError` still works.
 */
export function setNativeError<T extends object>(target: T, nativeError: unknown): T {
  return Object.defineProperty(target, "nativeError", { value: nativeError, enumerable: !isRealError(nativeError), writable: true, configurable: true });
}

/** Carry a hidden `nativeError` from `source` to a spread copy of it (a spread drops hidden properties). A frozen copy stays as it is. */
export function keepNativeError<T>(source: unknown, copy: T): T {
  if (isErrorObject(source) && typeof copy === "object" && copy !== null && Object.isExtensible(copy) && !hasOwn(copy, "nativeError")) {
    setNativeError(copy, source.nativeError);
  }
  return copy;
}

/** The fields that the setting allows and a serialized error does not show, because its native error is hidden. */
function hiddenFields(error: IErrorObject, fieldsOf: (error: Error) => Record<string, unknown>): [string, unknown][] {
  return Object.entries(fieldsOf(error.nativeError)).filter(([key]) => key !== "cause" && !hasOwn(error, key));
}

/** A copy of a serialized error that shows them. */
export function withHiddenFields(error: IErrorObject, settings: { errorFields?: TErrorFields }): IErrorObject {
  return keepNativeError(error, { ...error, ...Object.fromEntries(hiddenFields(error, (native) => errorFields(native, settings))) });
}

/** How deep `inspect` prints `args`. A `%j` in the message writes its argument as JSON, which knows no limit. */
export function inspectedDepth(args: unknown[], depth: number | null | undefined): number | null | undefined {
  return typeof args[0] === "string" && args[0].includes("%j") ? null : depth;
}

/**
 * Apply the setting to every error inside `args` before `inspect` prints them, which would show all own properties.
 *
 * Only an error that would print too much, or a serialized one that would print too little, is replaced, and only the objects leading to it are copied; everything else
 * is passed on by reference, and the caller's objects are never written to. The search follows cycles once and stops
 * where `inspect` does.
 */
export function limitNestedErrors(args: unknown[], settings: { errorFields?: TErrorFields }, inspectDepth: number | null = 2): unknown[] {
  // Masking creates new objects, so every error's fields are read once and reused.
  const known = new Map<Error, Record<string, unknown>>();
  const fieldsOf = (error: Error): Record<string, unknown> => {
    const fields = known.get(error) ?? inspectedFields(error, settings);
    known.set(error, fields);
    return fields;
  };
  const holders = new Map<object, object[]>([[args, []]]);
  const affected = new Set<object>();
  let level: object[] = [args];
  for (let depth = -1; level.length > 0 && depth <= (inspectDepth ?? Number.POSITIVE_INFINITY); depth++) {
    const next: object[] = [];
    for (const holder of level) {
      if (
        isErrorObject(holder)
          ? hiddenFields(holder, fieldsOf).length > 0
          : isRealError(holder) && printsTooMuch(holder, fieldsOf(holder), settings.errorFields === "all")
      ) {
        affected.add(holder);
      }
      for (const child of childrenOf(holder, fieldsOf)) {
        if (typeof child !== "object" || child === null) {
          continue;
        }
        const parents = holders.get(child);
        if (parents !== undefined) {
          parents.push(holder);
        } else {
          holders.set(child, [holder]);
          next.push(child);
        }
      }
    }
    level = next;
  }
  if (affected.size === 0) {
    return args;
  }
  // A Set visits entries added while iterating, so this walks all the way up to `args`.
  for (const node of affected) {
    for (const holder of holders.get(node) as object[]) {
      affected.add(holder);
    }
  }
  // Create every copy before filling any, so cycles need no recursion.
  const copies = new Map<unknown, object>();
  for (const node of affected) {
    copies.set(node, emptyCopy(node));
  }
  const copyOf = (value: unknown): unknown => copies.get(value) ?? value;
  for (const [node, copy] of copies) {
    fillCopy(node as object, copy, fieldsOf, copyOf);
  }
  return copies.get(args) as unknown[];
}

/** What `inspect` may show of `error` besides its name and message: the allowed fields, and a `cause` that was assigned to it. */
function inspectedFields(error: Error, settings: { errorFields?: TErrorFields }): Record<string, unknown> {
  const fields = errorFields(error, settings);
  const cause = Object.getOwnPropertyDescriptor(error, "cause")?.enumerable === true ? safeRead(error, "cause") : undefined;
  return cause === undefined ? fields : { ...fields, cause: isRealError(cause) ? cause : maskValue(cause, settings) };
}

/** Whether `inspect` would show something of `error` that is not in `fields` or was replaced by the mask. A function has nothing to hide. */
function printsTooMuch(error: Error, fields: Record<string, unknown>, allowFunctions: boolean): boolean {
  try {
    return Object.keys(error).some((key) => {
      const value = (error as unknown as Record<string, unknown>)[key];
      return (
        (key === "cause" || !BUILT_IN.includes(key)) && value !== fields[key] && !(allowFunctions && (typeof value === "function" || typeof value === "symbol"))
      );
    });
  } catch {
    return true;
  }
}

/** Everything `inspect` prints below `holder`. Getters are not called, because `inspect` does not call them either. */
function childrenOf(holder: object, fieldsOf: (error: Error) => Record<string, unknown>): unknown[] {
  if (isRealError(holder)) {
    return Object.values(fieldsOf(holder));
  }
  if (Array.isArray(holder)) {
    return holder;
  }
  if (ArrayBuffer.isView(holder)) {
    return [];
  }
  try {
    const values: unknown[] = Object.keys(holder).map((key) => Object.getOwnPropertyDescriptor(holder, key)?.value);
    return isErrorObject(holder) ? [...values, ...hiddenFields(holder, fieldsOf).map(([, value]) => value)] : values;
  } catch {
    // a hostile Proxy: nothing can be read from it
    return [];
  }
}

function emptyCopy(node: object): object {
  if (Array.isArray(node)) {
    return [];
  }
  const prototype = Object.getPrototypeOf(node);
  return isRealError(node) ? Object.setPrototypeOf(new Error(), prototype) : Object.create(prototype);
}

function fillCopy(node: object, copy: object, fieldsOf: (error: Error) => Record<string, unknown>, copyOf: (value: unknown) => unknown): void {
  if (Array.isArray(node)) {
    (copy as unknown[]).length = node.length;
    node.forEach((item, index) => {
      (copy as unknown[])[index] = copyOf(item);
    });
    return;
  }
  if (isRealError(node)) {
    const source = node as unknown as Record<string, unknown>;
    const fields = fieldsOf(node);
    for (const key of ["name", "message", ...Object.keys(fields)]) {
      const enumerable = Object.prototype.propertyIsEnumerable.call(node, key);
      const value = hasOwn(fields, key) ? copyOf(fields[key]) : safeRead(source, key);
      Object.defineProperty(copy, key, { value, enumerable, writable: true, configurable: true });
    }
    return;
  }
  for (const key of Object.keys(node)) {
    const descriptor = Object.getOwnPropertyDescriptor(node, key) as PropertyDescriptor;
    Object.defineProperty(copy, key, "value" in descriptor ? { ...descriptor, value: copyOf(descriptor.value) } : descriptor);
  }
  for (const [key, value] of isErrorObject(node) ? hiddenFields(node, fieldsOf) : []) {
    Object.defineProperty(copy, key, { value: copyOf(value), enumerable: true, writable: true, configurable: true });
  }
}
