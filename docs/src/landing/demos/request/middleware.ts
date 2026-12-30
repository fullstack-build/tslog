import type { IncomingMessage, ServerResponse } from "node:http";
import { requireUser } from "./auth.ts";
import { log } from "./log.ts";

type Handler = (req: IncomingMessage, res: ServerResponse) => Promise<void>;
let count = 0;

export const withRequestId =
  (handler: Handler): Handler =>
  (req, res) => {
    const requestId = `req_${++count}`;
    return log.runInContext({ requestId }, async function handle() {
      log.info(`${req.method} ${req.url}`);
      await requireUser(req);
      await handler(req, res);
      log.info(`sent ${res.statusCode}`);
    });
  };
