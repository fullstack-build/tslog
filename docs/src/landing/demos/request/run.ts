// Plays the browser: opens the shop and clicks "buy" twice.
import { buy } from "./checkout.ts";
import { server } from "./server.ts";

server.listen(0, async () => {
  const { port } = server.address() as { port: number };
  const send = globalThis.fetch;
  globalThis.fetch = (path, init) => send(new URL(String(path), `http://localhost:${port}`), init);
  const order = { id: "ord_42", card: "4242" };
  const first = buy(order);
  await new Promise((done) => setTimeout(done, 40));
  await Promise.all([first, buy(order)]);
  server.close();
});
