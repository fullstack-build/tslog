import type { IncomingMessage } from "node:http";
import { setTimeout as wait } from "node:timers/promises";
import { log } from "./log.ts";

export async function requireUser(_req: IncomingMessage) {
  await wait(100); // stands in for a session lookup
  log.debug("signed in", { user: "ada" });
}
