import { buildStackTrace } from "../env/stackTrace.js";
import type { IErrorObject, IStackFrame } from "../interfaces.js";

type StackParser = (line: string) => IStackFrame | undefined;

/**
 * Read a value's `cause` property without EVER throwing: `cause` is user-controlled and may be a
 * hostile getter/Proxy trap. Returns `undefined` on any failure so the pipeline degrades to
 * "no cause" instead of crashing the caller's `logger.error(...)`.
 */
export function safeGetCause(value: unknown): unknown {
  try {
    return (value as { cause?: unknown })?.cause;
  } catch {
    return undefined;
  }
}

/**
 * Read a string-valued own/inherited property (`name`/`message`) off an Error without throwing —
 * hostile getters may have been copied onto it from a user-supplied cause object. Non-string values
 * and throwing reads yield `fallback`.
 */
export function safeErrorString(error: Error, key: "name" | "message", fallback: string): string {
  try {
    const value = (error as unknown as Record<string, unknown>)[key];
    return typeof value === "string" ? value : fallback;
  } catch {
    return fallback;
  }
}

/**
 * A genuine Error of any realm (`node:vm`, an iframe, a test runner's sandbox). Deliberately stricter than
 * the runtime's `isError`, which also accepts any object whose `name` ends in "Error": a nested user object
 * like `{ name: "SyncError", count: 3 }` must keep its own fields.
 */
export function isRealError(value: unknown): value is Error {
  return value instanceof Error || (typeof value === "object" && value !== null && Object.prototype.toString.call(value) === "[object Error]");
}

export function toErrorObject(error: Error, parseLine: StackParser): IErrorObject {
  return {
    nativeError: error,
    name: safeErrorString(error, "name", "Error"),
    message: safeErrorString(error, "message", ""),
    stack: buildStackTrace(error, parseLine),
  };
}
