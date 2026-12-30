import { createServer } from "node:http";
import { withRequestId } from "./middleware.ts";
import { placeOrder } from "./orders.ts";

const server = createServer(withRequestId(placeOrder));

server.listen(0, async () => {
  const { port } = server.address() as { port: number };
  const send = () => fetch(`http://localhost:${port}/orders`, { method: "POST", body: '{"id":"ord_42","card":"4242"}' });
  const first = send();
  await new Promise((done) => setTimeout(done, 40));
  await Promise.all([first, send()]);
  server.close();
});
