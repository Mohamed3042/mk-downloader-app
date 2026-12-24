import test from 'node:test';
import assert from 'node:assert/strict';
import { STRINGS as WINDOW_EN, STRINGS_AR as WINDOW_AR, makeT, type Entry } from '../src/strings';
import { STRINGS as MAIN_EN, STRINGS_AR as MAIN_AR } from '../electron/strings';
import { ENGINE_TEXT, ENGINE_TEXT_AR } from '../electron/engine-text';
import { shortDate, timeLeft, unitText } from '../src/format';

/** Pure Latin tokens, names and units: they read the same in both languages. */
const LATIN_WINDOW = new Set(['app-name', 'browser-chrome', 'browser-edge', 'browser-brave', 'height', 'kbps', 'percent', 'speed-kb', 'speed-mb', 'size-kb', 'size-mb', 'size-gb', 'about-version']);
const LATIN_MAIN = new Set(['tray-tooltip']);

const texts = (entry: Entry) => typeof entry === 'string' ? [entry] : [entry.win, entry.mac];
const markers = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort().join(',');
const forbidden = [
  [/[٠-٩۰-۹]/, 'an Arabic-Indic digit'],
  [/ـ/, 'a tatweel'],
  [/!/, 'an exclamation mark'],
  [/انقر|فقاعة|يرجى/, 'a word we do not use'],
  [/[ٌَ-ْٰ]/, 'a diacritic other than tanween (the alef in «رابطًا», the word «جارٍ»)']
] as const;
// These are spelled with marks: the sentence about protected video, and the Chrome page's label.
// Also allowed: «شغّل» (one shadda) and the glued prefix in «لـ MK Downloader» (the tatweel that joins a Latin name), nothing else.
const MARKED = ['يُنزَّل', 'مطوّر', 'شغّل', 'اسمح لـ MK'];
const clean = (text: string) => MARKED.reduce((rest, mark) => rest.split(mark).join(''), text);

function checkTable(name: string, english: Record<string, Entry>, arabic: Record<string, Entry>, latin: Set<string>) {
  assert.deepEqual(Object.keys(arabic), Object.keys(english), `${name}: same keys in the same order`);
  for (const key of Object.keys(english)) {
    const en = english[key], ar = arabic[key];
    assert.equal(typeof ar, typeof en, `${name}.${key}: platform variants stay variants`);
    const pairs = typeof en === 'string' ? [[en, ar as string]] : [[en.win, (ar as { win: string; mac: string }).win], [en.mac, (ar as { win: string; mac: string }).mac]];
    for (const [e, a] of pairs) {
      assert.ok(a.trim().length > 0, `${name}.${key}: empty`);
      assert.equal(markers(a), markers(e), `${name}.${key}: placeholders`);
      for (const [pattern, what] of forbidden) assert.ok(!pattern.test(clean(a)), `${name}.${key}: has ${what}`);
      if (!latin.has(key)) assert.notEqual(a, e, `${name}.${key}: Arabic equals English`);
    }
  }
}

test('window: every English key has its Arabic string, with the same placeholders and nothing banned', () => {
  checkTable('window', WINDOW_EN, WINDOW_AR, LATIN_WINDOW);
});

test('main process: every English key has its Arabic string, with the same placeholders and nothing banned', () => {
  checkTable('main', MAIN_EN, MAIN_AR, LATIN_MAIN);
});

test('engine sentences: every ENGINE_TEXT key has its Arabic sentence, with the same placeholders and nothing banned', () => {
  assert.deepEqual(Object.keys(ENGINE_TEXT_AR), Object.keys(ENGINE_TEXT));
  for (const [key, english] of Object.entries(ENGINE_TEXT)) {
    const arabic = ENGINE_TEXT_AR[key];
    assert.equal(markers(arabic), markers(english), key);
    assert.notEqual(arabic, english, key);
    for (const [pattern, what] of forbidden) assert.ok(!pattern.test(clean(arabic)), `${key}: has ${what}`);
  }
});

test('the app speaks the extension\'s words', () => {
  const t = makeT('ar', 'win');
  assert.equal(t('retry'), 'إعادة المحاولة');
  assert.equal(t('resume'), 'إكمال');
  assert.equal(t('show-in-folder'), 'إظهار في المجلد');
  assert.equal(MAIN_AR['tray-quit'], 'إنهاء');
  assert.equal(MAIN_AR['tray-open'], 'فتح MK Downloader');
  assert.equal(MAIN_AR['notify-failed'], 'تعذر التنزيل');
});

test('Arabic time words have the right plural, in Western digits', () => {
  const minutes = [0, 1, 2, 3, 11, 100].map(n => unitText(n, 'minute', 'ar'));
  assert.deepEqual(minutes, ['0 دقيقة', 'دقيقة', 'دقيقتان', '3 دقائق', '11 دقيقة', '100 دقيقة']);
  const seconds = [0, 1, 2, 3, 11, 100].map(n => unitText(n, 'second', 'ar'));
  assert.deepEqual(seconds, ['0 ثانية', 'ثانية', 'ثانيتان', '3 ثوان', '11 ثانية', '100 ثانية']);
  assert.equal(unitText(2, 'hour', 'ar'), 'ساعتان');
  assert.equal(unitText(5, 'minute', 'en'), '5 min');
});

test('time left reads in Arabic', () => {
  const t = makeT('ar', 'win');
  assert.equal(timeLeft(t, 20, 'ar'), 'أقل من دقيقة');
  assert.equal(timeLeft(t, 61, 'ar'), 'باقي دقيقتان');
  assert.equal(timeLeft(t, 300, 'ar'), 'باقي 5 دقائق');
  assert.equal(timeLeft(t, 3600 + 125, 'ar'), 'باقي ساعة و3 دقائق');
  assert.equal(timeLeft(t, 7200, 'ar'), 'باقي ساعتان');
  assert.equal(timeLeft(t, 7199, 'ar'), 'باقي ساعتان');
});

test('a date reads with the month in full and Western digits', () => {
  assert.equal(shortDate('2026-11-03T10:00:00Z', 'ar'), '3 نوفمبر');
  assert.equal(shortDate('2026-11-03T10:00:00Z', 'en'), '3 Nov');
});

test('two English sentences name the next step; native Arabic lines that start with Latin carry a right-to-left mark', () => {
  assert.equal(ENGINE_TEXT['error-page-unreadable'], 'MK Downloader could not find a video on this page. Open it in your browser, press play, then use the blue button.');
  assert.equal(ENGINE_TEXT['job-interrupted-recording'], `Recording interrupted. Press ${WINDOW_EN['save-recording']} to keep what was captured.`);
  for (const key of ['tray-tooltip-active', 'close-hint-title']) assert.ok((MAIN_AR as Record<string, Entry>)[key].toString().startsWith('‏'), key);
});
