import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// @ts-expect-error plain JS shared with the extension, no typings
await import('../extension/lib/strings.js');
const S = (globalThis as any).MKStrings;

/* Language choice, first branch of all: nothing from the app yet, so the browser decides. */
function withBrowserLanguage(language: string | undefined, run: () => void) {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { value: language === undefined ? undefined : { language }, configurable: true });
  try { run(); } finally {
    if (saved) Object.defineProperty(globalThis, 'navigator', saved); else delete (globalThis as any).navigator;
  }
}

test('language: no hello yet, the browser language decides (ar* is Arabic, anything else English)', () => {
  withBrowserLanguage('ar-MA', () => { assert.equal(S.currentLang(), 'ar'); assert.equal(S.isRtl(), true); });
  withBrowserLanguage('ar', () => assert.equal(S.currentLang(), 'ar'));
  withBrowserLanguage('en-US', () => { assert.equal(S.currentLang(), 'en'); assert.equal(S.isRtl(), false); });
  withBrowserLanguage('fr', () => assert.equal(S.currentLang(), 'en'));
  withBrowserLanguage(undefined, () => assert.equal(S.currentLang(), 'en'));
});

test('language: the app\'s hello wins over the browser, and a later hello changes it', () => {
  withBrowserLanguage('ar-MA', () => {
    S.setContext({ lang: 'en' });
    assert.equal(S.currentLang(), 'en', 'hello says English although the browser is Arabic');
    assert.equal(S.t('panel.close'), 'Close');
    S.setContext({ lang: 'ar' });
    assert.equal(S.currentLang(), 'ar');
    assert.equal(S.t('panel.close'), 'إغلاق');
  });
  withBrowserLanguage('en-US', () => {
    S.setContext({ lang: 'ar' });
    assert.equal(S.isRtl(), true, 'hello says Arabic although the browser is English');
    S.setContext({ lang: 'fr' });
    assert.equal(S.currentLang(), 'ar', 'an unknown language in hello is ignored');
    S.setContext({ lang: 'en' });
    assert.equal(S.isRtl(), false);
  });
});

const { en, ar } = S.tables;
const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
/* Strings that are pure Latin tokens on purpose, so they are the same in both languages. */
const SAME_IN_BOTH = new Set(['panel.label', 'format.mp4', 'format.mp3', 'quality.kbps', 'quality.height']);

test('Arabic table: the same keys as English, each with the same placeholders', () => {
  assert.deepEqual(Object.keys(ar).sort(), Object.keys(en).sort());
  for (const key of Object.keys(en)) assert.deepEqual(placeholders(ar[key]), placeholders(en[key]), key);
});

test('Arabic table: Western digits only, no tatweel, no exclamation mark, none of the forbidden words', () => {
  for (const [key, text] of Object.entries<string>(ar)) {
    assert.doesNotMatch(text, /[٠-٩۰-۹]/, `${key}: Arabic-Indic digit`);
    assert.doesNotMatch(text, /ـ/, `${key}: tatweel`);
    assert.doesNotMatch(text, /[!！]/, `${key}: exclamation mark`);
    assert.doesNotMatch(text, /انقر|فقاعة|يرجى/, `${key}: forbidden word`);
    assert.doesNotMatch(text, /[ٌَ-ْ]/, `${key}: a diacritic other than tanween (fatha or kasra)`);
    assert.doesNotMatch(text, /[?]/, `${key}: Latin question mark`);
  }
});

test('Arabic table: nothing is left in English except the written-down Latin tokens', () => {
  for (const key of Object.keys(en)) {
    if (SAME_IN_BOTH.has(key)) { assert.equal(ar[key], en[key], key); continue; }
    assert.notEqual(ar[key], en[key], `${key} is still English`);
    assert.match(ar[key], /[؀-ۿ]/, `${key} has no Arabic letters`);
  }
});

test('Arabic table: platform variants keep their variants', () => {
  for (const key of Object.keys(en)) {
    if (key.endsWith('.win')) assert.ok(`${key.slice(0, -4)}.mac` in ar, key);
    if (key.endsWith('.mac')) assert.ok(`${key.slice(0, -4)}.win` in ar || key === 'action.reveal.mac', key);
  }
  S.setContext({ lang: 'ar', platform: 'win' });
  assert.match(S.t('unverified.body'), /بجوار الساعة/);
  S.setContext({ platform: 'mac' });
  assert.match(S.t('unverified.body'), /شريط القوائم/);
  assert.equal(S.t('footer.hide', { site: 'youtube.com' }), 'إخفاء في youtube.com');
  S.setContext({ lang: 'en', platform: 'win' });
});

test('Latin runs inside Arabic text are cut out, without the full stop that ends the sentence', () => {
  const cut = (text: string) => S.splitLatin(text).filter((part: any) => part.latin).map((part: any) => part.text);
  assert.deepEqual(cut('MK Downloader لا يعمل'), ['MK Downloader']);
  assert.deepEqual(cut('ينتهي في MK Downloader.'), ['MK Downloader']);
  assert.deepEqual(cut('الأفضل حتى 1080p'), ['1080p']);
  assert.deepEqual(cut('8.4 MB/s · باقي 5 ثوانٍ'), ['8.4 MB/s', '5']);
  assert.deepEqual(cut('43%'), ['43%']);
  assert.deepEqual(cut('مجلد «Downloads/MK Downloader».'), ['Downloads/MK Downloader']);
  assert.deepEqual(S.splitLatin('لا شيء').map((part: any) => part.latin), [false]);
  assert.equal(S.splitLatin('a MB. بعد').map((part: any) => part.text).join(''), 'a MB. بعد', 'nothing is lost');
});

/* ---- Graphite colours: contrast of every pair the panel draws ---- */

const source = fs.readFileSync(new URL('../extension/lib/ui.js', import.meta.url), 'utf8');

function tokens(block: string) {
  return Object.fromEntries([...block.matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{3,6})/g)].map((match) => [match[1], match[2]]));
}
const light = tokens(source.slice(source.indexOf(':host {'), source.indexOf('@media (prefers-color-scheme: dark)')));
const dark = tokens(source.slice(source.indexOf('@media (prefers-color-scheme: dark)'), source.indexOf('*, *::before')));

function luminance(hex: string) {
  const full = hex.length === 4 ? `#${[...hex.slice(1)].map((c) => c + c).join('')}` : hex;
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(full.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrast(a: string, b: string) {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}

test('graphite tokens: the values are in place', () => {
  assert.equal(light.ink, '#1c1f24');
  assert.equal(light.muted, '#5c636e');
  assert.equal(light.line, '#dfe2e6');
  assert.equal(light.soft, '#f6f7f8');
  assert.equal(light.tint, '#eaf1ff');
  assert.equal(light.waiting, '#8a5a00');
  assert.equal(light.command, '#205bd8');
  assert.deepEqual([dark.surface, dark.soft, dark.ink, dark.muted, dark.line, dark.tint, dark.blue, dark.command, dark['command-hover'], dark.waiting],
    ['#191b1e', '#141517', '#eceef1', '#a4a9b3', '#2c2f35', '#1c2a47', '#8db5ff', '#346de4', '#2f62d2', '#f0c36a']);
});

test('graphite tokens: every text pair reaches 4.5:1 in light and dark', () => {
  for (const [name, palette] of [['light', light], ['dark', dark]] as const) {
    const all = { ...light, ...palette } as Record<string, string>;
    const pairs: Array<[string, string]> = [
      ['ink', 'surface'], ['ink', 'soft'], ['ink', 'tint'], ['muted', 'surface'], ['muted', 'soft'], ['muted', 'tint'],
      ['blue', 'surface'], ['blue', 'tint'], ['blue', 'soft'], ['waiting', 'surface'], ['waiting', 'soft'],
      ['on-command', 'command'], ['danger', 'surface'], ['success', 'surface']
    ];
    /* The hover fill of the dark command is #2f62d2: white on it is 5.5:1. */
    assert.ok(contrast(all['on-command'], all['command-hover']) >= 4.5, `${name}: command hover`);
    for (const [front, back] of pairs) assert.ok(contrast(all[front], all[back]) >= 4.5, `${name}: ${front} on ${back} = ${contrast(all[front], all[back]).toFixed(2)}`);
  }
});

/* ---- Speed and time left from the app's numbers ---- */

// @ts-expect-error plain JS shared with the extension, no typings
await import('../extension/lib/detect.js');
const D = (globalThis as any).MKDetect;

test('numbers present: speed in KB/s or MB/s, time left in words (Arabic with Western digits)', () => {
  assert.equal(D.formatSpeed(8_400_000), '8.4 MB/s');
  assert.equal(D.formatSpeed(850_000), '850 KB/s');
  assert.match(D.formatEta(12, 'ar'), /^12 /);
  assert.doesNotMatch(D.formatEta(12, 'ar'), /[٠-٩]/);
  assert.match(D.formatEta(12, 'ar'), /ثانية|ثوان/);
  assert.match(D.formatEta(300, 'ar'), /^5 دقائق$/);
  assert.match(D.formatEta(120, 'ar'), /دقيقتان/);
  assert.match(D.formatEta(125, 'en'), /3 min/);
  assert.match(D.formatEta(7300, 'ar'), /ساعة|ساعات/);
});

test('numbers absent: the formatters answer nothing, so the own text of the app is shown as it is', () => {
  for (const value of [undefined, null, NaN, -1, 'x']) {
    assert.equal(D.formatEta(value, 'ar'), '');
  }
  for (const value of [undefined, null, NaN, 0, -5]) assert.equal(D.formatSpeed(value), '');
});
