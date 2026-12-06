// Exports the PNGs and sheet.png for the Wingman logo with the project's Playwright Chromium.
//   node design/logo/export.mjs
// Reads the SVGs build.py wrote beside this file. Transparent PNGs come from omitBackground.
import { chromium } from "playwright";
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (f) => readFileSync(path.join(here, f), "utf8");
const browser = await chromium.launch();

async function png(svgFile, outFile, w, h, { transparent = true } = {}) {
  const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
  const svg = read(svgFile).replace(/width="[^"]+" height="[^"]+"/, `width="${w}" height="${h}"`);
  await page.setContent(`<!doctype html><html><body style="margin:0;background:transparent">${svg}</body></html>`);
  await page.screenshot({ path: path.join(here, outFile), omitBackground: transparent, clip: { x: 0, y: 0, width: w, height: h } });
  await page.close();
  console.log("wrote design/logo/" + outFile);
}
const size = (f) => read(f).match(/viewBox="0 0 ([\d.]+) ([\d.]+)"/).slice(1, 3).map(Number);
async function scaled(f, k) {
  const [w, h] = size(f);
  await png(f, f.replace(".svg", `@${k}x.png`), Math.round(w * k), Math.round(h * k));
}

await png("wingman-app-icon.svg", "wingman-app-icon-1024.png", 1024, 1024, { transparent: false });
await png("wingman-app-icon.svg", "wingman-app-icon-512.png", 512, 512, { transparent: false });
await png("wingman-app-icon-orange.svg", "wingman-app-icon-orange-1024.png", 1024, 1024, { transparent: false });
await png("favicon.svg", "favicon-32.png", 32, 32);
await png("favicon.svg", "favicon-16.png", 16, 16);
await png("favicon.svg", "favicon-180.png", 180, 180);
for (const f of ["wingman-logo-on-dark.svg", "wingman-logo-on-light.svg", "wingman-logo-stacked-on-dark.svg", "wingman-logo-stacked-on-light.svg"]) await scaled(f, 4);
for (const f of ["wingman-symbol-on-dark.svg", "wingman-symbol-on-light.svg"]) await scaled(f, 8);

const page = await browser.newPage({ viewport: { width: 1920, height: 1400 }, deviceScaleFactor: 1 });
await page.goto(pathToFileURL(path.join(here, "sheet.html")).href);
await page.evaluate(() => document.fonts.ready);
await page.screenshot({ path: path.join(here, "sheet.png"), fullPage: true });
console.log("wrote design/logo/sheet.png");
await browser.close();
