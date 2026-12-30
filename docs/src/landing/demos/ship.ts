import { Logger } from "tslog";
import { httpTransport } from "tslog/transports/http";

const log = new Logger({ type: "json", name: "shop" });

log.attachTransport(
  httpTransport({
    url: "https://logs.example.com",
    batchSize: 50,
  }),
);

log.info({ orderId: "ord_42", total: 59.9 }, "paid");
log.warn({ attempt: 2 }, "retrying webhook");
