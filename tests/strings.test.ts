import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { STRINGS, STRINGS_AR, str, makeStrings, type StringKey } from '../electron/strings';

test('every entry has text for both platforms and no empty sentence', () => {
  for (const key of Object.keys(STRINGS) as StringKey[]) for (const platform of ['win', 'mac'] as const) assert.ok(str(key, 'en', platform).length > 0, key);
});

test('the words differ by platform where they must', () => {
  assert.equal(str('tray-login', 'en', 'win'), 'Start with Windows');
  assert.equal(str('tray-login', 'en', 'mac'), 'Open at login');
  assert.equal(str('restart-device', 'en', 'win'), 'Restart your PC');
  assert.equal(str('restart-device', 'en', 'mac'), 'Restart your Mac');
  assert.match(str('close-hint-body', 'en', 'win'), /tray/);
  assert.match(str('close-hint-body', 'en', 'mac'), /menu bar/);
  assert.doesNotMatch(str('close-hint-body', 'en', 'mac'), /\btray\b/);
});

test('Windows wording never appears in a Mac sentence', () => {
  for (const key of Object.keys(STRINGS) as StringKey[]) if (key !== 'login-blocked-win') assert.doesNotMatch(str(key, 'en', 'mac'), /Windows|\bPC\b/, key);
});

test('Arabic falls back to English for a key its table lacks', () => {
  assert.equal(str('tray-quit', 'ar', 'win', undefined, {}), 'Quit');
  assert.equal(str('tray-quit', 'ar', 'win'), 'إنهاء');
});

test('an Arabic entry wins, per platform, and a missing key still falls back', () => {
  const table = { 'tray-quit': 'خروج', 'tray-login': { win: 'ويندوز', mac: 'ماك' } };
  assert.equal(str('tray-quit', 'ar', 'win', undefined, table), 'خروج');
  assert.equal(str('tray-login', 'ar', 'mac', undefined, table), 'ماك');
  assert.equal(str('tray-open', 'ar', 'mac', undefined, table), 'Open MK Downloader');
  assert.equal(str('tray-quit', 'en', 'win', undefined, table), 'Quit');
});

test('values fill their markers and unknown markers stay visible', () => {
  assert.equal(str('tray-tooltip-active', 'en', 'win', { count: 3 }), 'MK Downloader: 3 active');
  assert.equal(str('tray-tooltip-active', 'en', 'win', { other: 1 }), 'MK Downloader: {count} active');
});

test('makeStrings reads the language each time and survives a broken reader', () => {
  let lang: 'en' | 'ar' = 'en';
  const t = makeStrings(() => lang, 'mac');
  assert.equal(t('tray-login'), 'Open at login');
  const real = STRINGS_AR['tray-quit'];
  STRINGS_AR['tray-quit'] = 'خروج';
  try {
    assert.equal(t('tray-quit'), 'Quit');
    lang = 'ar';
    assert.equal(t('tray-quit'), 'خروج');
  } finally { STRINGS_AR['tray-quit'] = real; }
  assert.equal(t('tray-quit'), 'إنهاء');
  assert.equal(makeStrings(() => { throw new Error('no'); }, 'win')('tray-quit'), 'Quit');
});

test('main.ts and bridge.ts hold no sentence of their own', () => {
  const root = path.resolve('electron');
  for (const file of ['main.ts', 'bridge.ts']) {
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    for (const entry of Object.values(STRINGS)) for (const sentence of typeof entry === 'string' ? [entry] : [entry.win, entry.mac]) if (sentence !== 'MK Downloader') assert.ok(!source.includes(`'${sentence}'`), `${file} still has '${sentence}'`);
  }
});
