import { createServer } from "node:http";
import { withRequestId } from "./middleware.ts";
import { placeOrder } from "./orders.ts";

export const server = createServer(withRequestId(placeOrder));
