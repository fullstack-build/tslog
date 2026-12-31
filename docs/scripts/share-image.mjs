/**
 * Photographs the built landing page for link previews and writes dist/assets/share.png.
 * Run it after `npm run build`. With `--save` it also replaces public/assets/share.png.
 */
import { copyFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const docs = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(docs, "dist");
// Playwright is installed in the root project.
const { chromium } = createRequire(resolve(docs, "../package.json"))("@playwright/test");

const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };
const server = createServer(async (req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, "http://localhost").pathname));
  const file = join(dist, path.endsWith("/") ? `${path}index.html` : path);
  try {
    const body = await readFile(file);
    res.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream" }).end(body);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((ready) => server.listen(0, "127.0.0.1", ready));

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, reducedMotion: "reduce" });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.addStyleTag({
    content: `
      .top, .lede, .cta, .hero .fine, .hero .card, main > :not(.hero, .stage), .stage .tabs, .say, .source, .cast, .term .rec:first-child { display: none !important; }
      .hero { display: block; max-width: 1080px; padding-block: 32px 12px; text-align: center; }
      .hero::before { content: "tslog"; display: block; margin-bottom: 14px; font: 700 34px/1 var(--f-sans); letter-spacing: -0.04em; }
      h1 { max-width: 820px; margin-inline: auto; font-size: 60px; }
      .hero { position: relative; z-index: 3; }
      .stage { overflow: visible; }
      body { overflow: hidden; }
      .marks-row { display: flex; justify-content: center; gap: 28px; margin-top: 24px; }
      .marks-row .logos { display: contents; }
      .marks-row img { width: 46px; height: 46px; }
      .window { grid-template-columns: 1fr !important; max-width: 860px; margin: auto; }
      .term pre { font-size: 17px; line-height: 1.5; }
    `,
  });
  // Every runtime logo from the page, in one row under the headline.
  await page.evaluate(async () => {
    const row = document.createElement("div");
    row.className = "marks-row";
    row.append(...[...document.querySelectorAll(".runs .logos")].map((logos) => logos.cloneNode(true)));
    document.querySelector("h1").after(row);
    await Promise.all([document.fonts.ready, ...[...row.querySelectorAll("img")].map((img) => img.decode())]);
  });
  const image = join(dist, "assets/share.png");
  await page.screenshot({ path: image });
  if (process.argv.includes("--save")) copyFileSync(image, join(docs, "public/assets/share.png"));
  console.log("Updated the share image");
} finally {
  await browser.close();
  server.close();
}
