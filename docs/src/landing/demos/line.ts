import { Logger } from "tslog";

const log = new Logger({ type: "json", mask: { keys: ["card"] } });
log.use((ctx) => {
  ctx.meta.region = "eu-1";
  return ctx;
});
log.runInContext({ requestId: "req_2" }, () => log.info("placing order", { id: "ord_42", card: "4242" }));
