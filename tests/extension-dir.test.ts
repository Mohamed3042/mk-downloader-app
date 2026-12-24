import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extensionDir, prepareExtensionDir, type ExtensionDirInput } from '../electron/extension-dir';

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mk-extdir-'));
  const input: ExtensionDirInput = {packaged: true, platform: 'mac', resourcesPath: path.join(root, 'res'), appPath: path.join(root, 'app'), userDataPath: path.join(root, 'data')};
  const bundle = path.join(input.resourcesPath, 'extension');
  fs.mkdirSync(path.join(bundle, 'icons'), {recursive: true});
  fs.writeFileSync(path.join(bundle, 'manifest.json'), '{"version":"3.0.0"}');
  fs.writeFileSync(path.join(bundle, 'background.js'), 'one');
  fs.writeFileSync(path.join(bundle, 'icons', 'a.png'), 'png');
  return {root, input, bundle, copy: path.join(input.userDataPath, 'extension')};
}

test('three cases: packaged Windows, packaged macOS, unpackaged', () => {
  const {root, input} = setup();
  assert.equal(extensionDir({...input, platform: 'win'}), path.join(input.resourcesPath, 'extension'));
  assert.equal(extensionDir(input), path.join(input.userDataPath, 'extension'));
  assert.equal(extensionDir({...input, packaged: false}), path.join(input.appPath, 'extension'));
  assert.equal(extensionDir({...input, packaged: false, platform: 'win'}), path.join(input.appPath, 'extension'));
  fs.rmSync(root, {recursive: true});
});
test('Windows and unpackaged runs do no copying', () => {
  const {root, input, bundle} = setup();
  assert.equal(prepareExtensionDir({...input, platform: 'win'}), bundle);
  assert.ok(!fs.existsSync(input.userDataPath));
  fs.rmSync(root, {recursive: true});
});
test('macOS first run copies the bundle, including sub-folders', () => {
  const {root, input, copy} = setup();
  assert.equal(prepareExtensionDir(input), copy);
  assert.equal(fs.readFileSync(path.join(copy, 'icons', 'a.png'), 'utf8'), 'png');
  assert.equal(fs.readFileSync(path.join(copy, 'background.js'), 'utf8'), 'one');
  fs.rmSync(root, {recursive: true});
});
test('macOS re-syncs when the manifest differs and keeps pairing.json', () => {
  const {root, input, bundle, copy} = setup();
  prepareExtensionDir(input);
  fs.writeFileSync(path.join(copy, 'pairing.json'), 'KEEP');
  fs.writeFileSync(path.join(copy, 'stale.js'), 'old');
  fs.writeFileSync(path.join(bundle, 'manifest.json'), '{"version":"3.0.1"}');
  fs.writeFileSync(path.join(bundle, 'background.js'), 'two');
  assert.equal(prepareExtensionDir(input), copy);
  assert.equal(fs.readFileSync(path.join(copy, 'manifest.json'), 'utf8'), '{"version":"3.0.1"}');
  assert.equal(fs.readFileSync(path.join(copy, 'background.js'), 'utf8'), 'two');
  assert.equal(fs.readFileSync(path.join(copy, 'pairing.json'), 'utf8'), 'KEEP');
  assert.ok(!fs.existsSync(path.join(copy, 'stale.js')));
  assert.deepEqual(fs.readdirSync(input.userDataPath), ['extension']);
  fs.rmSync(root, {recursive: true});
});
test('macOS leaves an up-to-date copy alone', () => {
  const {root, input, copy} = setup();
  prepareExtensionDir(input);
  fs.writeFileSync(path.join(copy, 'marker'), 'x');
  prepareExtensionDir(input);
  assert.ok(fs.existsSync(path.join(copy, 'marker')));
  fs.rmSync(root, {recursive: true});
});
test('a bundled pairing.json never overwrites the copy and a missing bundle falls back without throwing', () => {
  const {root, input, bundle, copy} = setup();
  fs.writeFileSync(path.join(bundle, 'pairing.json'), 'BUNDLED');
  prepareExtensionDir(input);
  assert.ok(!fs.existsSync(path.join(copy, 'pairing.json')));
  fs.rmSync(bundle, {recursive: true});
  assert.equal(prepareExtensionDir(input), copy);
  fs.rmSync(copy, {recursive: true});
  // Packaged macOS never hands out the sealed bundle folder: pairing.json must not be written into it.
  assert.equal(prepareExtensionDir(input), null);
  fs.rmSync(root, {recursive: true});
});
test('the extension asks for no more permissions than it needs, and every script its manifest names is there', () => {
  const root = new URL('../extension/', import.meta.url);
  const manifest = JSON.parse(fs.readFileSync(new URL('manifest.json', root), 'utf8'));
  assert.deepEqual(manifest.permissions, ['storage', 'webRequest', 'cookies', 'scripting', 'contextMenus']);
  assert.deepEqual(manifest.host_permissions, ['http://*/*', 'https://*/*']);
  for (const extra of ['optional_permissions', 'optional_host_permissions', 'externally_connectable', 'web_accessible_resources']) assert.equal(manifest[extra], undefined, extra);
  for (const script of [manifest.background.service_worker, ...manifest.content_scripts.flatMap((entry: any) => entry.js)]) assert.ok(fs.existsSync(new URL(script, root)), script);
  const inPage = manifest.content_scripts.filter((entry: any) => entry.world === 'MAIN');
  assert.deepEqual(inPage.map((entry: any) => entry.js), [['ear.js']], 'one script stands in the page itself');
  assert.doesNotMatch(fs.readFileSync(new URL('ear.js', root), 'utf8').replace(/\/\*[^]*?\*\//g, ''), /chrome\.|127\.0\.0\.1|pairing/, 'and it knows nothing of the app');
});
