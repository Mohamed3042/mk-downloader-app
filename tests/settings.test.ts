import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SettingsStore } from '../electron/settings';

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mk-set-'));
const read = (dir: string) => JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'));

test('defaults follow the locale: ar* is Arabic, anything else English', () => {
  for (const [locale, language] of [['ar', 'ar'], ['ar-SA', 'ar'], ['AR-MA', 'ar'], ['en-US', 'en'], ['fr', 'en'], ['', 'en']] as const) {
    const dir = temp();
    assert.deepEqual(new SettingsStore(dir, locale).get(), {language, afterPaste: 'ask', engineAutoUpdate: true, setupDismissed: false, closeHintShown: false });
    fs.rmSync(dir, {recursive: true});
  }
});
test('patch keeps valid keys, drops unknown keys and wrong types, and saves', () => {
  const dir = temp(), store = new SettingsStore(dir, 'en-US');
  const bounds = {x: 10, y: 20, width: 1040, height: 720};
  const result = store.patch({language: 'ar', afterPaste: 'auto', engineAutoUpdate: false, setupDismissed: true, closeHintShown: true, windowBounds: bounds, evil: 1});
  assert.deepEqual(result, {language: 'ar', afterPaste: 'auto', engineAutoUpdate: false, setupDismissed: true, closeHintShown: true, windowBounds: bounds});
  assert.ok(!('evil' in read(dir)));
  store.patch({language: 'fr', afterPaste: 'sometimes', engineAutoUpdate: 'yes', setupDismissed: 1, closeHintShown: null, windowBounds: {x: 1, y: 2, width: 0, height: 5}});
  assert.deepEqual(store.get(), result);
  store.patch({windowBounds: {x: 'a', y: 2, width: 5, height: 5}}); assert.deepEqual(store.get().windowBounds, bounds);
  store.patch('nonsense'); store.patch(null); store.patch([1]); assert.deepEqual(store.get(), result);
  assert.deepEqual(new SettingsStore(dir, 'en').get(), result);
  assert.deepEqual(fs.readdirSync(dir), ['settings.json']);
  fs.rmSync(dir, {recursive: true});
});
test('an explicit undefined window size clears it', () => {
  const dir = temp(), store = new SettingsStore(dir, 'en');
  store.patch({windowBounds: {x: 0, y: 0, width: 800, height: 600}});
  assert.ok(store.patch({windowBounds: undefined}).windowBounds === undefined);
  assert.ok(!('windowBounds' in read(dir)));
  fs.rmSync(dir, {recursive: true});
});
test('listeners hear a change, not a no-op, and can unsubscribe', () => {
  const dir = temp(), store = new SettingsStore(dir, 'en'), heard: string[] = [];
  const off = store.onChange(s => heard.push(s.afterPaste));
  store.patch({afterPaste: 'auto'}); store.patch({afterPaste: 'auto'}); store.patch({bogus: 1});
  off(); store.patch({afterPaste: 'ask'});
  assert.deepEqual(heard, ['auto']);
  fs.rmSync(dir, {recursive: true});
});
test('a corrupt file gives defaults and is rewritten; a partly bad file keeps its good keys', () => {
  const dir = temp();
  fs.writeFileSync(path.join(dir, 'settings.json'), '{broken');
  assert.equal(new SettingsStore(dir, 'ar').get().language, 'ar');
  assert.equal(read(dir).language, 'ar');
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({language: 'en', afterPaste: 7, engineAutoUpdate: false, junk: true}));
  const store = new SettingsStore(dir, 'ar');
  assert.equal(store.get().language, 'en'); assert.equal(store.get().afterPaste, 'ask'); assert.equal(store.get().engineAutoUpdate, false);
  fs.rmSync(dir, {recursive: true});
});
test('a folder that cannot be written still works for the run', () => {
  const dir = temp(), store = new SettingsStore(path.join(dir, 'missing'), 'en');
  assert.equal(store.patch({afterPaste: 'auto'}).afterPaste, 'auto');
  fs.rmSync(dir, {recursive: true});
});

test('private targets are allowed only for a test instance (MK_TEST_DATA set)', async () => {
  const { allowPrivateTargetsFor } = await import('../electron/settings');
  assert.equal(allowPrivateTargetsFor({MK_TEST_DATA: 'some-test-folder'}), true);
  assert.equal(allowPrivateTargetsFor({}), false);
  assert.equal(allowPrivateTargetsFor({MK_TEST_DATA: ''}), false);
  assert.equal(allowPrivateTargetsFor({MK_TEST_DATA: undefined}), false);
});
