import { DatabaseSync } from "node:sqlite";
import { log } from "./log.ts";

const db = new DatabaseSync(":memory:");
db.exec("create table orders (id text primary key)");

export function query(sql: string, ...values: string[]) {
  try {
    const { changes } = db.prepare(sql).run(...values);
    log.debug(sql, { rows: changes });
  } catch (error) {
    log.error("query failed", error);
    throw error;
  }
}
