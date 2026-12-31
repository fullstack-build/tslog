import { Logger } from "tslog";

const logger = new Logger({ pretty: { template: "{{name}}  {{logLevelName}}\t{{filePathWithLine}}\t" } });
let clicks = 0;

export async function buy(order: { id: string; card: string }) {
  const requestId = `req_${++clicks}`;
  const log = logger.child({ name: requestId });
  log.info("buy clicked");
  const headers = { "x-request-id": requestId };
  const res = await fetch("/orders", { method: "POST", headers, body: JSON.stringify(order) });
  if (!res.ok) log.error(`order failed with ${res.status}`);
}
