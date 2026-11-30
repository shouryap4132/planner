// Renders assets/icon.svg to PNGs with Electron's own Chromium and packs a Windows .ico
// (PNG-compressed entries, supported since Windows Vista). Run: pnpm --filter @pc/desktop icon
import { app, BrowserWindow } from "electron";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const assets = join(dirname(fileURLToPath(import.meta.url)), "../assets");
const svg = readFileSync(join(assets, "icon.svg"), "utf8");
const SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256];

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  // Render once at 512 px (supersampled), then downscale for each size.
  const R = 512;
  const win = new BrowserWindow({ width: R, height: R, show: false, frame: false, transparent: true, useContentSize: true, webPreferences: { offscreen: true } });
  const html = `<html><body style="margin:0;background:transparent;overflow:hidden">${svg.replace("<svg ", `<svg width="${R}" height="${R}" `)}</body></html>`;
  await win.loadURL(`data:text/html;base64,${Buffer.from(html).toString("base64")}`);
  await new Promise((r) => setTimeout(r, 300));
  const big = await win.webContents.capturePage({ x: 0, y: 0, width: R, height: R });
  win.destroy();
  const pngs = SIZES.map((size) => ({ size, png: big.resize({ width: size, height: size, quality: "best" }).toPNG() }));
  writeFileSync(join(assets, "icon.png"), pngs.at(-1).png);
  writeFileSync(join(assets, "icon.ico"), ico(pngs));
  console.log(`Wrote icon.png and icon.ico (${SIZES.join(", ")} px)`);
  app.quit();
});

function ico(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(images.length, 4);
  const dir = Buffer.alloc(16 * images.length);
  let offset = 6 + dir.length;
  images.forEach(({ size, png }, i) => {
    const e = i * 16;
    dir.writeUInt8(size >= 256 ? 0 : size, e);
    dir.writeUInt8(size >= 256 ? 0 : size, e + 1);
    dir.writeUInt16LE(1, e + 4); // colour planes
    dir.writeUInt16LE(32, e + 6); // bits per pixel
    dir.writeUInt32LE(png.length, e + 8);
    dir.writeUInt32LE(offset, e + 12);
    offset += png.length;
  });
  return Buffer.concat([header, dir, ...images.map((x) => x.png)]);
}
