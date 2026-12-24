import sharp from 'sharp';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
fs.mkdirSync('build',{recursive:true});
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#205bd8"/><path d="M16 6v15m-6-6 6 6 6-6M8 23v3h16v-3" fill="none" stroke="#fff" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
fs.writeFileSync('build/icon.svg',svg);
await sharp(Buffer.from(svg)).resize(512).png().toFile('build/icon.png');
const png = await sharp(Buffer.from(svg)).resize(256).png().toBuffer();
const ico = Buffer.alloc(22); ico.writeUInt16LE(1,2); ico.writeUInt16LE(1,4); ico.writeUInt16LE(1,10); ico.writeUInt16LE(32,12); ico.writeUInt32LE(png.length,14); ico.writeUInt32LE(22,18);
fs.writeFileSync('build/icon.ico',Buffer.concat([ico,png]));
const mac = await sharp(Buffer.from(svg)).resize(1024).png().toBuffer();
const header = Buffer.alloc(16); header.write('icns'); header.writeUInt32BE(mac.length+16,4); header.write('ic10',8); header.writeUInt32BE(mac.length+8,12);
fs.writeFileSync('build/icon.icns',Buffer.concat([header,mac]));
// macOS menu-bar template images: the same arrow, pure black with alpha, no background.
const glyph = '<path d="M16 6v15m-6-6 6 6 6-6M8 23v3h16v-3" fill="none" stroke="#000" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>';
for (const [file,size] of [['trayTemplate.png',16],['trayTemplate@2x.png',32]]) {
  const tray = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="4 4 24 24">${glyph}</svg>`;
  await sharp(Buffer.from(tray),{density:72*size/24}).resize(size,size).png().toFile(`build/${file}`);
}
// DMG window background (660 x 400 pt, plus @2x): arrow from the app icon to the Applications link and one line of text.
// Drawn by Chromium so the line uses the bundled Manrope.
const { chromium } = await import('playwright');
const manrope = new URL('../node_modules/@fontsource-variable/manrope/files/manrope-latin-wght-normal.woff2',import.meta.url).href;
const page = `<!doctype html><meta charset="utf-8"><style>
@font-face{font-family:Manrope;src:url("${manrope}");font-weight:200 800}
html,body{margin:0;width:660px;height:400px;overflow:hidden;font-family:Manrope,sans-serif}
body{background:linear-gradient(180deg,#f5f7fb,#eef2f7)}
svg{position:absolute;left:0;top:0}
p{position:absolute;left:0;right:0;top:296px;margin:0;text-align:center;font-size:17px;font-weight:600;color:#202e43}
</style>
<svg width="660" height="400" viewBox="0 0 660 400"><path d="M262 170h128m-30-26 30 26-30 26" fill="none" stroke="#205bd8" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/></svg>
<p>Drag MK Downloader into Applications</p>`;
const htmlFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(),'mk-dmg-')),'background.html');
fs.writeFileSync(htmlFile,page);
const browser = await chromium.launch();
for (const [file,scale] of [['dmg-background.png',1],['dmg-background@2x.png',2]]) {
  const ctx = await browser.newContext({viewport:{width:660,height:400},deviceScaleFactor:scale});
  const tab = await ctx.newPage();
  await tab.goto(pathToFileURL(htmlFile).href);
  await tab.evaluate(() => document.fonts.ready);
  await tab.screenshot({path:`build/${file}`});
  await ctx.close();
}
await browser.close();
fs.rmSync(path.dirname(htmlFile),{recursive:true,force:true});
