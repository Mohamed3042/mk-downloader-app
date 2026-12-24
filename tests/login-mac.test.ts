import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { plistText, recordedPath, isTemporaryPath, readLogin, enableLogin, disableLogin, loginAction, syncLogin, agentPath, LOGIN_LABEL } from '../electron/login-mac';

const home = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mk-login-'));
const APP = '/Applications/MK Downloader.app/Contents/MacOS/MK Downloader';

test('the plist carries the label, the binary with --hidden, RunAtLoad, Aqua and the bundle id', () => {
  const text = plistText(APP);
  assert.match(text, new RegExp(`<key>Label</key>\\s*<string>${LOGIN_LABEL}</string>`));
  assert.match(text, /<array>\s*<string>\/Applications\/MK Downloader\.app\/Contents\/MacOS\/MK Downloader<\/string>\s*<string>--hidden<\/string>\s*<\/array>/);
  assert.match(text, /<key>RunAtLoad<\/key>\s*<true\/>/);
  assert.match(text, /<key>LimitLoadToSessionType<\/key>\s*<string>Aqua<\/string>/);
  assert.match(text, /<key>AssociatedBundleIdentifiers<\/key>\s*<array>\s*<string>com\.mohamed\.mkdownloader<\/string>/);
  assert.equal(LOGIN_LABEL, 'com.mohamed.mkdownloader.login');
});

test('a path with XML characters is escaped and reads back the same', () => {
  const odd = `/Users/a&b/<x> "q" 'z'/MK Downloader.app/Contents/MacOS/MK Downloader`;
  const text = plistText(odd);
  assert.ok(!text.includes('a&b') && !text.includes('<x>'));
  assert.equal(recordedPath(text), odd);
  assert.equal(recordedPath('not a plist'), undefined);
});

test('temporary paths are the translocated and the mounted ones', () => {
  assert.equal(isTemporaryPath('/private/var/folders/ab/T/AppTranslocation/0123/d/MK Downloader.app/Contents/MacOS/MK Downloader'), true);
  assert.equal(isTemporaryPath('/Volumes/MK Downloader 3.0/MK Downloader.app/Contents/MacOS/MK Downloader'), true);
  assert.equal(isTemporaryPath(APP), false);
  assert.equal(isTemporaryPath('/Users/me/Applications/MK Downloader.app/Contents/MacOS/MK Downloader'), false);
});

test('enable writes the agent under the home folder, disable removes it, read reports both', () => {
  const dir = home();
  assert.deepEqual(readLogin(dir), { enabled: false });
  assert.equal(enableLogin(dir, APP), 'written');
  assert.ok(fs.existsSync(agentPath(dir)));
  assert.deepEqual(readLogin(dir), { enabled: true, path: APP });
  assert.deepEqual(fs.readdirSync(path.dirname(agentPath(dir))), [`${LOGIN_LABEL}.plist`]);
  disableLogin(dir);
  assert.deepEqual(readLogin(dir), { enabled: false });
  disableLogin(dir);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('enable never writes from a temporary path', () => {
  const dir = home();
  assert.equal(enableLogin(dir, '/Volumes/MK/MK Downloader.app/Contents/MacOS/MK Downloader'), 'temporary');
  assert.equal(enableLogin(dir, '/private/var/T/AppTranslocation/x/d/MK Downloader.app/Contents/MacOS/MK Downloader'), 'temporary');
  assert.equal(fs.existsSync(path.join(dir, 'Library')), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('enable reports a failure instead of throwing', () => {
  const dir = home();
  fs.writeFileSync(path.join(dir, 'Library'), 'a file where a folder must go');
  assert.equal(enableLogin(dir, APP), 'failed');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('loginAction: yes writes when missing or moved, no removes, unknown does nothing, temporary never writes', () => {
  const gone = { enabled: false }, same = { enabled: true, path: APP }, old = { enabled: true, path: '/Users/me/Downloads/MK Downloader.app/Contents/MacOS/MK Downloader' };
  assert.equal(loginAction({ choice: true, state: gone, runningPath: APP }), 'write');
  assert.equal(loginAction({ choice: true, state: same, runningPath: APP }), 'none');
  assert.equal(loginAction({ choice: true, state: old, runningPath: APP }), 'write');
  assert.equal(loginAction({ choice: true, state: { enabled: true, path: undefined }, runningPath: APP }), 'write');
  assert.equal(loginAction({ choice: false, state: same, runningPath: APP }), 'remove');
  assert.equal(loginAction({ choice: false, state: gone, runningPath: APP }), 'none');
  assert.equal(loginAction({ choice: undefined, state: same, runningPath: APP }), 'none');
  assert.equal(loginAction({ choice: undefined, state: gone, runningPath: APP }), 'none');
  assert.equal(loginAction({ choice: true, state: gone, runningPath: '/Volumes/x/MK Downloader.app/Contents/MacOS/MK Downloader' }), 'none');
  assert.equal(loginAction({ choice: true, state: old, runningPath: '/private/T/AppTranslocation/x/MK Downloader.app/Contents/MacOS/MK Downloader' }), 'none');
});

test('syncLogin: a moved app rewrites the recorded path, a temporary run leaves the file alone', () => {
  const dir = home();
  const moved = '/Applications/Other/MK Downloader.app/Contents/MacOS/MK Downloader';
  assert.equal(syncLogin(dir, APP, true), 'write');
  assert.equal(syncLogin(dir, APP, true), 'none');
  assert.equal(syncLogin(dir, moved, true), 'write');
  assert.equal(readLogin(dir).path, moved);
  assert.equal(syncLogin(dir, '/Volumes/x/MK Downloader.app/Contents/MacOS/MK Downloader', true), 'none');
  assert.equal(readLogin(dir).path, moved);
  assert.equal(syncLogin(dir, moved, undefined), 'none');
  assert.equal(readLogin(dir).enabled, true);
  assert.equal(syncLogin(dir, moved, false), 'remove');
  assert.equal(readLogin(dir).enabled, false);
  fs.rmSync(dir, { recursive: true, force: true });
});
