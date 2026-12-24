import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BrowserLink } from '../electron/browser-link';

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mk-link-'));

test('a first run is empty and not corrupt', () => {
  const dir = temp(), link = new BrowserLink(dir);
  assert.equal(link.wasCorrupt, false); assert.equal(link.connected('chrome'), false); assert.equal(link.others, false); assert.equal(link.startWithWindows, undefined);
  fs.rmSync(dir, {recursive: true});
});
test('chrome, edge and other are recorded once and survive a restart', () => {
  const dir = temp(), link = new BrowserLink(dir);
  assert.equal(link.markConnected('chrome'), true); assert.equal(link.markConnected('chrome'), false);
  assert.equal(link.markConnected('other'), true); assert.equal(link.markConnected('other'), false);
  link.startWithWindows = false;
  const again = new BrowserLink(dir);
  assert.equal(again.connected('chrome'), true); assert.equal(again.connected('edge'), false); assert.equal(again.others, true); assert.equal(again.startWithWindows, false);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'browser.json'), 'utf8')), {chrome: true, others: true, startWithWindows: false});
  fs.rmSync(dir, {recursive: true});
});
test('writes go by tmp + rename and leave no temp file', () => {
  const dir = temp(), link = new BrowserLink(dir);
  link.markConnected('edge');
  assert.deepEqual(fs.readdirSync(dir), ['browser.json']);
  fs.rmSync(dir, {recursive: true});
});
test('a corrupt file starts empty, says so, and is repaired by the next save', () => {
  for (const text of ['{nope', '', '[1]', 'null', '"x"']) {
    const dir = temp();
    fs.writeFileSync(path.join(dir, 'browser.json'), text);
    const link = new BrowserLink(dir);
    assert.equal(link.wasCorrupt, true, JSON.stringify(text)); assert.equal(link.startWithWindows, undefined); assert.equal(link.connected('chrome'), false);
    link.markConnected('chrome');
    assert.equal(new BrowserLink(dir).wasCorrupt, false); assert.equal(new BrowserLink(dir).connected('chrome'), true);
    fs.rmSync(dir, {recursive: true});
  }
});
test('a folder that cannot be written does not throw', () => {
  const dir = temp(), link = new BrowserLink(path.join(dir, 'missing'));
  assert.equal(link.markConnected('chrome'), true);
  fs.rmSync(dir, {recursive: true});
});
