// Renders docs/install-guide/guide.html into docs/install-guide/out/:
// a four-page A4 PDF (English install and button pages, then the same two in Arabic) and one PNG per page at about 1654 x 2339.
// Usage: node scripts/install-guide.mjs            (fails on any overflow; writes the PDF and the four PNGs)
//        node scripts/install-guide.mjs --draft    (lists problems, writes full-height PNGs to the temp folder only)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const guideDir = path.join(root, 'docs', 'install-guide');
const outDir = path.join(guideDir, 'out');
const draft = process.argv.includes('--draft');
/** English install page, English button page, then the same two in Arabic. */
export const PAGES = 4;
const draftDir = path.join(os.tmpdir(), 'mk-install-guide-draft');

/** The version named in the steps for a Mac app you built yourself. */
export const MAC_VERSION = '3.2.0';

/** Fills in the versions and embeds every font the page names, so the page renders the same with no file access. */
export function prepareGuide(html, version, baseDir = guideDir, macVersion = MAC_VERSION) {
  const filled = html.replaceAll('{{macVersion}}', macVersion).replaceAll('{{version}}', version);
  return filled.replace(/url\((\.\.\/[^)]+\.woff2)\)/g, (_, rel) => {
    const file = path.resolve(baseDir, rel);
    return `url(data:font/woff2;base64,${fs.readFileSync(file).toString('base64')})`;
  });
}

/** Counts the pages of a PDF Chromium wrote. */
export function pdfPageCount(pdf) {
  return (pdf.toString('latin1').match(/\/Type\s*\/Page(?!s)/g) || []).length;
}

async function main() {
  const { chromium } = await import('playwright');
  const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
  const html = prepareGuide(fs.readFileSync(path.join(guideDir, 'guide.html'), 'utf8'), version);
  fs.mkdirSync(draft ? draftDir : outDir, { recursive: true });

  // A4 is 793.7 x 1122.5 CSS px; this scale makes each page 1654 x 2339 px (the extra .4 survives rounding down).
  const scale = 1654.4 / (210 / 25.4 * 96);
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 794, height: 1123 }, deviceScaleFactor: scale });
    await page.setContent(html, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);

    const { problems, room } = await page.evaluate(() => {
      const out = [], room = [];
      if (document.querySelector('[data-drawing]:empty')) out.push('a drawing slot is empty');
      if (!document.fonts.check('16px "Source Sans 3 Variable"') || !document.fonts.check('16px "Manrope Variable"') || !document.fonts.check('16px "IBM Plex Sans Arabic"', 'ب')) out.push('a font did not load');
      for (const p of document.querySelectorAll('.page')) {
        if (p.scrollHeight > p.clientHeight + 1) out.push(`${p.lang} page overflows by ${p.scrollHeight - p.clientHeight}px`);
        const foot = p.querySelector('.foot');
        room.push(`${p.lang}: ${Math.round(foot.getBoundingClientRect().top - foot.previousElementSibling.getBoundingClientRect().bottom - 12)}px free above the footer`);
        for (const el of p.querySelectorAll('.t, h1, h2, p, figcaption, .file')) if (el.scrollWidth > el.clientWidth + 1) out.push(`${p.lang}: text wider than its box: ${el.textContent.trim().slice(0, 40)}`);
      }
      return { problems: out, room };
    });
    console.log(room.join('\n'));
    if (problems.length && !draft) throw new Error(problems.join('\n'));
    if (draft) {
      console.log(problems.join('\n'));
      await page.addStyleTag({ content: '.page{height:auto;min-height:297mm;overflow:visible}' });
    }

    // One page at a time from the top of the window, so each PNG is exactly one A4 page in whole device pixels.
    for (const [i, name] of ['EN-1', 'EN-2', 'AR-1', 'AR-2'].entries()) {
      const size = await page.evaluate((keep) => {
        const all = [...document.querySelectorAll('.page')];
        all.forEach((p, n) => { p.style.display = n === keep ? '' : 'none'; });
        const r = all[keep].getBoundingClientRect();
        return { width: Math.ceil(r.width), height: r.height }; // the sliver past 210 mm is the same page colour
      }, i);
      await page.screenshot({ path: path.join(draft ? draftDir : outDir, `MK-Downloader-Install-Guide-${name}.png`), clip: { x: 0, y: 0, ...size } });
    }
    await page.evaluate(() => document.querySelectorAll('.page').forEach((p) => { p.style.display = ''; }));
    if (draft) return;
    await page.emulateMedia({ media: 'print' });
    const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
    const count = pdfPageCount(pdf);
    if (count !== PAGES) throw new Error(`the PDF has ${count} pages, not ${PAGES}`);
    fs.writeFileSync(path.join(outDir, 'MK-Downloader-Install-Guide.pdf'), pdf);
  } finally {
    await browser.close();
  }
  if (draft) { console.log(`draft PNGs in ${draftDir}`); return; }
  for (const f of fs.readdirSync(outDir)) console.log(`${f}  ${Math.round(fs.statSync(path.join(outDir, f)).size / 1024)} KB`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((err) => { console.error(err.message); process.exit(1); });
}
