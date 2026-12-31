import type { IncomingMessage, ServerResponse } from "node:http";
import { json } from "node:stream/consumers";
import { setTimeout as wait } from "node:timers/promises";
import { query } from "./db.ts";
import { log } from "./log.ts";

export async function placeOrder(req: IncomingMessage, res: ServerResponse) {
  const order = (await json(req)) as { id: string; card: string };
  log.info("placing order", order);
  await wait(100); // stands in for a stock check
  try {
    query("insert into orders values (?)", order.id);
    res.writeHead(201).end();
  } catch {
    res.writeHead(500).end();
  }
}
