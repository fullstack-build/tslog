import { Logger } from "tslog";

const log = new Logger({ name: "shop" });

class PaymentError extends Error {
  name = "PaymentError";
}

function charge(order: { total: number }) {
  throw new PaymentError(`card declined for ${order.total}`);
}

const order = { id: "ord_42", total: 59.9 };
log.info("order received", order);

try {
  charge(order);
} catch (error) {
  log.error("checkout failed", error);
}
