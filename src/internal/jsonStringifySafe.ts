import type { IErrorObject, TErrorFields } from "../interfaces.js";
import { errorFields, isErrorObject } from "./errorFields.js";
import { isRealError, safeErrorString, safeGetCause } from "./errorUtils.js";

/** Turns a native or serialized error into the object that is printed for it. */
export type ErrorMapper = (error: Error | IErrorObject) => object;

/** Errors nested deeper than this get only their name and message, so hostile input cannot exhaust the stack. */
const MAX_ERROR_NESTING = 50;

/**
 * The robust serializer: handles bigint, circular refs, undefined, and native Errors.
 *
 * `mapError` turns an error found anywhere in `value` into its JSON form. That happens while its holder is
 * visited, BEFORE `JSON.stringify` reaches it: otherwise an error class with its own `toJSON` would decide
 * what is printed, or lose the line by throwing.
 * A serialized {@link IErrorObject} is mapped in the same step.
 *
 * @param keepUndefined - write `undefined` as `"[undefined]"` (default) instead of dropping the key like native stringify.
 */
export function jsonStringifySafe(value: unknown, mapError: ErrorMapper, keepUndefined = true): string {
  // Ancestor-stack circular detection: pop back to the current holder, then a value that is its own ancestor
  // is a true cycle — shared sibling references serialize fully.
  // `holders` are the emitted objects, `sources` what each was built from (they differ for mapped values).
  const holders: unknown[] = [];
  const sources: object[] = [];
  const sourceOf = new WeakMap<object, object>();
  const replaceError: ErrorMapper = (error) => {
    const native = isRealError(error) ? error : error.nativeError;
    const mapped = sources.length < MAX_ERROR_NESTING ? mapError(error) : nameAndMessage(native);
    sourceOf.set(mapped, native);
    return mapped;
  };
  const replacer = function (this: unknown, _key: string, val: unknown): unknown {
    if (typeof val === "bigint") {
      return `${val}`;
    }
    if (typeof val === "undefined") {
      return keepUndefined ? "[undefined]" : undefined;
    }
    if (typeof val === "object" && val !== null) {
      while (holders.length > 0 && holders[holders.length - 1] !== this) {
        holders.pop();
        sources.pop();
      }
      const source = sourceOf.get(val) ?? val;
      if (sources.includes(source)) {
        return "[Circular]";
      }
      // A `toJSON` that returns an Error is the only way one still arrives here unmapped.
      const emitted = replaceNestedErrors(isAnyError(val) ? replaceError(val) : val, replaceError);
      holders.push(emitted);
      sources.push(source);
      return emitted;
    }
    return val;
  };
  return JSON.stringify(isAnyError(value) ? replaceError(value) : value, replacer);
}

/**
 * One value as text for a message line. Never throws. Primitives are returned as text, everything else as JSON, in
 * which an error shows its name, message, `cause` and the properties `rule` allows.
 */
export function stringifyInline(value: unknown, rule?: TErrorFields): string {
  if (typeof value !== "object") {
    return String(value);
  }
  const inlineError: ErrorMapper = (error) => {
    const native = isRealError(error) ? error : error.nativeError;
    const out = nameAndMessage(native);
    const cause = safeGetCause(native);
    return { ...out, ...errorFields(native, rule), ...(cause != null ? { cause } : {}), ...out };
  };
  try {
    // undefined when a toJSON returns nothing
    return (jsonStringifySafe(value, inlineError, false) as string | undefined) ?? String(value);
  } catch {
    try {
      return String(value);
    } catch {
      return "[unserializable]";
    }
  }
}

function nameAndMessage(error: Error): Record<string, unknown> {
  return { name: safeErrorString(error, "name", "Error"), message: safeErrorString(error, "message", "") };
}

/** An error in either form: native, or serialized as an {@link IErrorObject}. */
function isAnyError(value: unknown): value is Error | IErrorObject {
  return isRealError(value) || isErrorObject(value);
}

/** `holder` itself, or a shallow copy with every error directly inside it replaced. */
function replaceNestedErrors(holder: object, replaceError: ErrorMapper): object {
  let copy: Record<string, unknown> | unknown[] | undefined;
  for (const key of Object.keys(holder)) {
    const item = (holder as Record<string, unknown>)[key];
    if (isAnyError(item)) {
      copy ??= Array.isArray(holder) ? [...holder] : { ...holder };
      (copy as Record<string, unknown>)[key] = replaceError(item);
    }
  }
  return copy ?? holder;
}
