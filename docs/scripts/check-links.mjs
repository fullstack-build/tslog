/** Fails the build when a link on the landing page points to a page or heading that no longer exists. */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const dist = resolve(dirname(fileURLToPath(import.meta.url)), "../dist");
const home = readFileSync(join(dist, "index.html"), "utf-8");
const broken = [];
let count = 0;
for (const href of new Set([...home.matchAll(/<a\b[^>]*?\shref="([/#][^"]*)"/g)].map((m) => m[1]))) {
  count++;
  const [path, hash] = href.split("#");
  const file = path === "" ? join(dist, "index.html") : join(dist, path.endsWith("/") ? `${path}index.html` : path);
  if (!existsSync(file) || (hash && !readFileSync(file, "utf-8").includes(`id="${decodeURIComponent(hash)}"`))) broken.push(href);
}
if (!count) throw new Error("check-links: found no links on the landing page.");
if (broken.length) throw new Error(`check-links: these links on the landing page lead nowhere: ${broken.join(", ")}`);
console.log(`check-links: ${count} landing page links work`);
