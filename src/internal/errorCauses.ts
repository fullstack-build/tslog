import type { TErrorFields } from "../interfaces.js";
import { maskValue } from "./errorFields.js";
import { isRealError } from "./errorUtils.js";
import { safeRead } from "./safeRead.js";
import { stringifyInline } from "./stringifyInline.js";

export interface CollectCauseOptions {
  maxDepth?: number;
  /** The settings of the logger, for causes that are not an Error: they are masked and follow `errorFields`. */
  settings?: { errorFields?: TErrorFields };
}

const DEFAULT_CAUSE_DEPTH = 5;

export function collectErrorCauses(error: unknown, options: CollectCauseOptions = {}): Error[] {
  const maxDepth = options.maxDepth ?? DEFAULT_CAUSE_DEPTH;
  const causes: Error[] = [];
  const visited = new Set<unknown>();
  let current: unknown = error;
  let depth = 0;

  while (current != null && depth < maxDepth) {
    const cause = safeRead(current, "cause");
    if (cause == null || visited.has(cause)) {
      break;
    }
    visited.add(cause);
    causes.push(toError(cause, options.settings));
    current = cause;
    depth += 1;
  }

  return causes;
}

/** Normalize a `cause` into an Error. One that is not an Error is masked, becomes the message as JSON, and its properties are copied over. */
export function toError(value: unknown, settings: { errorFields?: TErrorFields } = {}): Error {
  if (isRealError(value)) {
    return value;
  }
  const masked = maskValue(value, settings);
  const error = new Error(stringifyInline(masked, settings));
  const shown = typeof masked === "object" && masked !== null ? shownProperties(masked) : undefined;
  if (typeof shown === "object" && shown !== null) {
    copyOwnProperties(shown, error);
  }
  return error;
}

/** The properties an object shows: a class with a `toJSON` leaves out what must not be printed. */
function shownProperties(value: object): unknown {
  try {
    const { toJSON } = value as { toJSON?: unknown };
    return typeof toJSON === "function" ? toJSON.call(value, "cause") : value;
  } catch {
    return undefined;
  }
}

/** Copy the enumerable properties of `value`. One with a throwing getter is skipped, and `__proto__` is never set. */
function copyOwnProperties(value: object, target: Error): void {
  let keys: string[] = [];
  try {
    keys = Object.keys(value);
  } catch {
    // a hostile Proxy
  }
  for (const key of keys) {
    const item = safeRead(value, key);
    if (key !== "__proto__" && item !== undefined) {
      Object.defineProperty(target, key, { value: item, enumerable: true, writable: true, configurable: true });
    }
  }
}
