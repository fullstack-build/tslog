import type { IErrorObject } from "../interfaces.js";
import { isErrorObject } from "./errorFields.js";
import { isRealError } from "./errorUtils.js";
import { MAX_ERROR_NESTING, nameAndMessage, replaceErrorsIn } from "./stringifyInline.js";

type ErrorMapper = (error: Error | IErrorObject) => object;

/**
 * Circular-safe JSON.stringify.
 *
 * @param mapError - turns an error, native or serialized, into the object printed for it. It runs while the object
 * holding the error is visited, BEFORE `JSON.stringify` reaches the error: otherwise an error class with its own
 * `toJSON` would print whatever it has attached. An error that was
 * printed before, or is nested very deeply, gets only its name and message.
 */
export function jsonStringifyRecursive(obj: unknown, mapError?: ErrorMapper) {
  const cache = new Set();
  /** How many errors an object is nested in, for objects that came out of one. */
  const nesting = new WeakMap<object, number>();
  const replaceError = (value: unknown, depth: number): unknown => {
    if (mapError == null || !(isRealError(value) || isErrorObject(value))) {
      if (depth > 0 && typeof value === "object" && value !== null) {
        nesting.set(value, depth);
      }
      return value;
    }
    // Mapping creates a new object each time, so remember the error itself.
    const source = isRealError(value) ? value : value.nativeError;
    if (cache.has(source) || depth >= MAX_ERROR_NESTING) {
      return nameAndMessage(source);
    }
    cache.add(source);
    const mapped = mapError(value);
    nesting.set(mapped, depth + 1);
    return mapped;
  };
  const replacer = (_key: string, value: unknown): unknown => {
    if (typeof value === "object" && value !== null) {
      if (cache.has(value)) {
        // Circular reference found, discard key
        return "[Circular]";
      }
      // Store value in our collection
      cache.add(value);
      const depth = nesting.get(value) ?? 0;
      // An error only arrives here itself when a `toJSON` returned it.
      return replaceErrorsIn(replaceError(value, depth) as object, (item) => replaceError(item, depth));
    }
    if (typeof value === "bigint") {
      return `${value}`;
    }
    if (typeof value === "undefined") {
      return "[undefined]";
    }
    return value;
  };
  return JSON.stringify(replaceError(obj, 0), replacer);
}
