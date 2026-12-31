import type { IErrorObject, IStackFrame } from "../interfaces.js";
import { buildStackTrace } from "./stackTrace.js";

type StackParser = (line: string) => IStackFrame | undefined;

/** A genuine Error of any realm (`node:vm`, an iframe), as opposed to an object that is only named like one. */
export function isRealError(value: unknown): value is Error {
  return value instanceof Error || (typeof value === "object" && value !== null && Object.prototype.toString.call(value) === "[object Error]");
}

export function toErrorObject(error: Error, parseLine: StackParser): IErrorObject {
  return {
    nativeError: error,
    name: error.name ?? "Error",
    message: error.message ?? "",
    stack: buildStackTrace(error, parseLine),
  };
}
