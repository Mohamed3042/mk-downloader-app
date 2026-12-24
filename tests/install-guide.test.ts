import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// @ts-expect-error plain JavaScript module without types
import { prepareGuide, pdfPageCount, PAGES, MAC_VERSION } from '../scripts/install-guide.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = fs.readFileSync(path.join(root, 'docs', 'install-guide', 'guide.html'), 'utf8');
const version: string = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const pages = html.split('<article class="page"').slice(1);

test('the guide never names the version by hand: the script fills it in', () => {
  assert.ok(!html.includes(version), `guide.html contains ${version}`);
  assert.ok(html.includes('MK-Downloader-{{version}}-win-x64.exe'));
  assert.ok(html.includes('MK-Downloader-{{macVersion}}-mac-universal.dmg'));
  const ready = prepareGuide(html, version);
  assert.ok(!ready.includes('{{'), 'a placeholder is left');
  assert.ok(ready.includes(`MK-Downloader-${version}-win-x64.exe`));
  // The Mac steps name the version of the Mac app, which has a line of its own.
  assert.ok(ready.includes(`MK-Downloader-${MAC_VERSION}-mac-universal.dmg`));
  assert.ok(!/url\(\.\.\//.test(ready), 'a font is not embedded');
});

test('four pages, English then Arabic, with the same steps in each section', () => {
  assert.equal(pages.length, PAGES);
  assert.match(pages[0], /^ lang="en" dir="ltr"/);
  assert.match(pages[1], /^ lang="en" dir="ltr"/);
  assert.match(pages[2], /^ lang="ar" dir="rtl"/);
  assert.match(pages[3], /^ lang="ar" dir="rtl"/);
  const count = (page: string, section: string, item: string) => {
    const part = page.split(`data-section="${section}"`)[1].split('</section>')[0];
    return (part.match(new RegExp(`class="${item}"`, 'g')) || []).length;
  };
  for (const [first, second] of [[0, 1], [2, 3]]) {
    assert.equal(count(pages[first], 'windows', 'step'), 3);
    assert.equal(count(pages[first], 'mac', 'step'), 4);
    assert.equal(count(pages[second], 'bubble', 'step'), 5);
    assert.equal(count(pages[second], 'tips', 'tip'), 3);
    for (const drawing of ['smartscreen-1', 'smartscreen-2', 'dmg', 'privacy']) assert.ok(pages[first].includes(`data-drawing="${drawing}"`), drawing);
    assert.ok(pages[second].includes('data-drawing="bubble"'));
  }
});

test('the English pages say what it does and cover each step a new user meets', () => {
  const [one, two] = pages;
  for (const phrase of ['MP4 video', 'MP3 audio', 'blue button', 'Run anyway', 'More info', 'next to the clock']) assert.ok(one.includes(phrase), phrase);
  assert.ok(/starts with Windows/.test(one));
  for (const phrase of ['Developer mode', 'Load unpacked', 'Leave that folder where it is', 'Do not</b> turn Developer mode off', 'Keep MK Downloader running', 'Press play first, then click the blue button', 'A site that asks for a sign-in', 'protected (DRM) video and music']) assert.ok(two.includes(phrase), phrase);
});

test('the Arabic pages keep to the chosen words', () => {
  const ar = pages[2] + pages[3];
  assert.ok(!/[٠-٩]/.test(ar), 'Eastern Arabic digits');
  assert.ok(!/انقر|يرجى|قم ب/.test(ar), 'a word we do not use');
  assert.ok(ar.includes('«إضافة الزر الأزرق»'));
  assert.ok(ar.includes('يبقى <bdi>MK Downloader</bdi> بجوار الساعة'));
  assert.ok(ar.includes('<bdi>Open Anyway</bdi> (فتح على أية حال)'));
  assert.ok(ar.includes('الفيديو المحمي (<bdi>DRM</bdi>) لا يُنزَّل أبدًا.'));
  for (const phrase of ['<bdi>Developer mode</bdi>', '<bdi>Load unpacked</bdi>']) assert.ok(pages[3].includes(phrase), phrase);
});

test('the PDF page counter counts pages, not the page tree', () => {
  assert.equal(pdfPageCount(Buffer.from('<< /Type /Pages /Kids [] >> << /Type /Page >> << /Type/Page >>')), 2);
});
