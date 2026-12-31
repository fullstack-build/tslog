import type { TErrorFields } from "../interfaces.js";
import { isRealError, safeGetCause } from "./errorUtils.js";
import { stringifyInline } from "./jsonStringifySafe.js";

export interface CollectCauseOptions {
  maxDepth?: number;
  /** The `errors.fields` rule, for errors inside a `cause` that is not an Error itself. */
  fields?: TErrorFields;
}

const DEFAULT_CAUSE_DEPTH = 5;

export function collectErrorCauses(error: unknown, options: CollectCauseOptions = {}): Error[] {
  const maxDepth = options.maxDepth ?? DEFAULT_CAUSE_DEPTH;
  const causes: Error[] = [];
  const visited = new Set<unknown>();
  let current: unknown = error;
  let depth = 0;

  while (current != null && depth < maxDepth) {
    const cause = safeGetCause(current);
    if (cause == null || visited.has(cause)) {
      break;
    }
    visited.add(cause);
    causes.push(toError(cause, options.fields));
    current = cause;
    depth += 1;
  }

  return causes;
}

/**
 * Normalize a `cause` into an Error. One that is not an Error becomes the message, as JSON, and its properties are
 * copied over. `fields` is the `errors.fields` rule for errors inside it.
 */
export function toError(value: unknown, fields?: TErrorFields): Error {
  if (isRealError(value)) {
    return value;
  }
  const error = new Error(stringifyInline(value, fields));
  const shown = typeof value === "object" && value != null ? shownProperties(value) : undefined;
  if (typeof shown === "object" && shown != null) {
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

/**
 * Copy `value`'s own enumerable properties onto the normalized error, tolerating hostile inputs:
 * a throwing getter/Proxy trap skips that property, and `__proto__` is ignored so a poisoned cause
 * object cannot swap the error's prototype (a plain `Object.assign` would trigger the setter).
 */
function copyOwnProperties(value: object, target: Error): void {
  let keys: string[];
  try {
    keys = Object.keys(value);
  } catch {
    return;
  }
  for (const key of keys) {
    if (key === "__proto__") {
      continue;
    }
    try {
      (target as unknown as Record<string, unknown>)[key] = (value as Record<string, unknown>)[key];
    } catch {
      // a throwing getter/trap on this property — skip it, keep the rest
    }
  }
}
