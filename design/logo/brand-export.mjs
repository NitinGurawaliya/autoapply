// Renders design/logo/brand/brand-sheet.html to brand-sheet.png and the chosen options to 4x PNGs.
//   node design/logo/brand-export.mjs
import { chromium } from "playwright";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const here = path.join(path.dirname(fileURLToPath(import.meta.url)), "brand");
const browser = await chromium.launch();

const page = await browser.newPage({ viewport: { width: 1920, height: 1200 }, deviceScaleFactor: 1 });
await page.goto(pathToFileURL(path.join(here, "brand-sheet.html")).href);
await page.screenshot({ path: path.join(here, "brand-sheet.png"), fullPage: true });
console.log("wrote design/logo/brand/brand-sheet.png");

for (const f of readdirSync(here).filter((f) => /-on-(dark|light)\.svg$/.test(f))) {
  const svg = readFileSync(path.join(here, f), "utf8");
  const [, w, h] = svg.match(/viewBox="0 0 ([\d.]+) ([\d.]+)"/);
  const W = Math.round(Number(w) * 4), H = Math.round(Number(h) * 4);
  const p = await browser.newPage({ viewport: { width: W, height: H } });
  await p.setContent(`<!doctype html><body style="margin:0;background:transparent">${svg.replace(/width="[^"]+" height="[^"]+"/, `width="${W}" height="${H}"`)}</body>`);
  await p.screenshot({ path: path.join(here, f.replace(".svg", "@4x.png")), omitBackground: true });
  await p.close();
}
console.log("wrote the @4x PNGs");
await browser.close();
