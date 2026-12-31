import type { TErrorFields } from "../interfaces.js";
import { errorFields, isErrorObject, maskValue } from "./errorFields.js";
import { isRealError } from "./errorUtils.js";
import { safeRead } from "./safeRead.js";

/** Errors nested deeper than this get only their name and message, so hostile input cannot exhaust the stack. */
export const MAX_ERROR_NESTING = 50;

/** The shortest printable form of an error. */
export function nameAndMessage(error: Error): Record<string, unknown> {
  return { name: safeRead(error, "name") ?? "Error", message: safeRead(error, "message") ?? "" };
}

/**
 * One value as text for a message line. Never throws. Primitives are returned as text, everything else as JSON, in
 * which an error shows its name, message, `cause` and the properties `errorFields` allows, never its own `toJSON`.
 * Circular references become `"[Circular]"` and BigInts strings.
 */
export function stringifyInline(value: unknown, settings: { errorFields?: TErrorFields } = {}): string {
  if (typeof value !== "object") {
    return String(value);
  }
  // `holders` are the emitted objects, `sources` what each was built from (they differ for errors).
  const holders: unknown[] = [];
  const sources: unknown[] = [];
  const sourceOf = new WeakMap<object, Error>();
  const replaceError = (item: unknown): unknown => {
    const error = isErrorObject(item) ? item.nativeError : item;
    if (!isRealError(error)) {
      return item;
    }
    const cause = safeRead(error, "cause");
    const out = nameAndMessage(error);
    if (sources.length >= MAX_ERROR_NESTING) {
      sourceOf.set(out, error);
      return out;
    }
    const fields = errorFields(error, settings);
    if (cause != null) {
      fields.cause = isRealError(cause) ? cause : maskValue(cause, settings);
    }
    const printed = { ...out, ...fields, ...out };
    sourceOf.set(printed, error);
    return printed;
  };
  const replacer = function (this: unknown, _key: string, item: unknown): unknown {
    if (typeof item === "bigint") {
      return String(item);
    }
    if (typeof item !== "object" || item === null) {
      return item;
    }
    // Pop back to the current holder: only a value that is its own ancestor is a cycle.
    while (holders.length > 0 && holders[holders.length - 1] !== this) {
      holders.pop();
      sources.pop();
    }
    const source = sourceOf.get(item) ?? item;
    if (sources.includes(source)) {
      return "[Circular]";
    }
    const emitted = replaceErrorsIn(replaceError(item) as object, replaceError);
    holders.push(emitted);
    sources.push(source);
    return emitted;
  };
  try {
    return (JSON.stringify(replaceError(value), replacer) as string | undefined) ?? String(value);
  } catch {
    try {
      return String(value);
    } catch {
      return "[unserializable]";
    }
  }
}

/**
 * `holder` itself, or a shallow copy with every error directly inside it replaced. That has to happen before
 * `JSON.stringify` reaches the error, because it would call the error's own `toJSON` first.
 */
export function replaceErrorsIn(holder: object, replaceError: (value: unknown) => unknown): object {
  let copy: Record<string, unknown> | unknown[] | undefined;
  for (const key of Object.keys(holder)) {
    const item = (holder as Record<string, unknown>)[key];
    const replaced = replaceError(item);
    if (replaced !== item) {
      copy = copy ?? (Array.isArray(holder) ? [...holder] : { ...holder });
      (copy as Record<string, unknown>)[key] = replaced;
    }
  }
  return copy ?? holder;
}
