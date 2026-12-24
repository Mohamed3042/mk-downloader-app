import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { Readable, Writable } from 'node:stream';
import { execFileSync } from 'node:child_process';
import {
  tagFromLocation, compareTags, isNewerTag, assetName, sumFor, isAllowedUrl, createNetwork, ToolUpdater, assertContained, findExecutable, machoFiles, signTree, MAX_ZIP_BYTES,
  type HttpGet, type Network
} from '../electron/tool-update';
import { treeDigest } from '../electron/tree-digest';
import { localize } from '../electron/engine-text';

const sha = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mk-upd-'));
const ZIP = Buffer.from('pretend zip bytes');

test('tag from a Location header', () => {
  assert.equal(tagFromLocation('https://github.com/yt-dlp/yt-dlp/releases/tag/2026.11.03'), '2026.11.03');
  assert.equal(tagFromLocation('/yt-dlp/yt-dlp/releases/tag/2026.11.03.1'), '2026.11.03.1');
  for (const bad of [undefined, '', 'https://evil.test/yt-dlp/yt-dlp/releases/tag/2026.11.03', 'http://github.com/yt-dlp/yt-dlp/releases/tag/2026.11.03', 'https://github.com/yt-dlp/yt-dlp/releases/tag/..%2Fx', 'https://github.com/yt-dlp/yt-dlp/releases/tag/nightly', 'https://github.com/other/repo/releases/tag/2026.11.03', 'https://github.com/yt-dlp/yt-dlp/releases/tag/2026.11.03/extra']) assert.equal(tagFromLocation(bad), undefined, String(bad));
});
test('tag comparison', () => {
  assert.ok(isNewerTag('2026.11.03', '2026.10.26'));
  assert.ok(isNewerTag('2026.11.03.1', '2026.11.03'));
  assert.ok(!isNewerTag('2026.11.03', '2026.11.03'));
  assert.ok(!isNewerTag('2026.11.03', '2026.11.03.1'));
  assert.ok(!isNewerTag('2026.10.26', '2026.11.03'));
  assert.ok(isNewerTag('2026.11.03', ''), 'an unreadable current version counts as older');
  assert.ok(!isNewerTag('junk', '2026.11.03'));
  assert.ok((compareTags('2026.11.03', '2026.10.26') as number) > 0); assert.equal(compareTags('2026.11.03', 'x'), undefined);
});
test('asset names and the sums line', () => {
  assert.equal(assetName('win'), 'yt-dlp_win.zip'); assert.equal(assetName('mac'), 'yt-dlp_macos.zip');
  const a = 'a'.repeat(64), b = 'B'.repeat(64);
  const sums = `${a}  yt-dlp\r\n${b} *yt-dlp_win.zip\n${a}  yt-dlp_win.zip.sig\n`;
  assert.equal(sumFor(sums, 'yt-dlp_win.zip'), 'b'.repeat(64)); assert.equal(sumFor(sums, 'yt-dlp_macos.zip'), undefined); assert.equal(sumFor(sums, 'yt-dlp'), a);
});
test('host allow-list: HTTPS on GitHub hosts only', () => {
  for (const ok of ['https://github.com/x', 'https://objects.githubusercontent.com/a', 'https://release-assets.githubusercontent.com/a']) assert.ok(isAllowedUrl(ok), ok);
  for (const bad of ['http://github.com/x', 'https://evil.test/x', 'https://github.com.evil.test/x', 'https://u:p@github.com/x', 'https://raw.githubusercontent.com/x', 'ftp://github.com/x', 'nonsense']) assert.ok(!isAllowedUrl(bad), bad);
});

function response(status: number, body: Buffer | string = '', headers: Record<string, string> = {}) {
  const aborted = {value: false};
  return {aborted, response: {status, headers, body: Readable.from([Buffer.from(body)]), abort: () => { aborted.value = true; }}};
}
test('redirects are followed only across allowed hosts, with a limit', async () => {
  const seen: string[] = [];
  const routes: Record<string, () => ReturnType<typeof response>> = {
    'https://github.com/a': () => response(302, '', {location: 'https://release-assets.githubusercontent.com/b'}),
    'https://release-assets.githubusercontent.com/b': () => response(200, 'payload'),
    'https://github.com/evil': () => response(302, '', {location: 'https://evil.test/x'}),
    'https://github.com/http': () => response(302, '', {location: 'http://github.com/x'}),
    'https://github.com/loop': () => response(302, '', {location: '/loop'})
  };
  const get: HttpGet = async url => { seen.push(url.toString()); return routes[url.toString()]().response; };
  const net = createNetwork(get);
  assert.equal(await net.text('https://github.com/a', 100), 'payload');
  await assert.rejects(net.text('https://github.com/evil', 100), /not allowed/); assert.ok(!seen.includes('https://evil.test/x'));
  await assert.rejects(net.text('https://github.com/http', 100), /not allowed/);
  await assert.rejects(net.text('https://github.com/loop', 100), /too many/);
  await assert.rejects(net.text('https://evil.test/a', 100), /not allowed/);
});
test('latestLocation does not follow the redirect', async () => {
  const net = createNetwork(async url => { assert.equal(url.toString(), 'https://github.com/yt-dlp/yt-dlp/releases/latest'); return response(302, '', {location: '/yt-dlp/yt-dlp/releases/tag/2026.11.03'}).response; });
  assert.equal(tagFromLocation(await net.latestLocation()), '2026.11.03');
});
test('a download over the cap is aborted and leaves no file', async () => {
  const dir = temp(), file = path.join(dir, 'z.zip');
  const big = response(200, Buffer.alloc(2048), {});
  await assert.rejects(createNetwork(async () => big.response).download('https://github.com/x', file, 1000), /larger than expected/);
  assert.ok(big.aborted.value); assert.ok(!fs.existsSync(file));
  const declared = response(200, 'x', {'content-length': String(MAX_ZIP_BYTES + 1)});
  await assert.rejects(createNetwork(async () => declared.response).download('https://github.com/x', file, MAX_ZIP_BYTES), /larger than expected/);
  assert.ok(declared.aborted.value); assert.ok(!fs.existsSync(file));
  await createNetwork(async () => response(200, 'fine').response).download('https://github.com/x', file, 1000);
  assert.equal(fs.readFileSync(file, 'utf8'), 'fine');
  fs.rmSync(dir, {recursive: true});
});

/** Swaps `fs.createWriteStream` for a slow writer (high-water mark 1, so every chunk waits for drain) that fails on write number `failAt`. */
function fakeDisk(failAt: number) {
  const real = fs.createWriteStream;
  const seen = {maxListeners: 0, stream: undefined as Writable | undefined};
  (fs as any).createWriteStream = (file: string) => {
    fs.writeFileSync(file, 'partial');
    let count = 0;
    const stream: Writable = new Writable({highWaterMark: 1, write(_chunk, _encoding, done) {
      seen.maxListeners = Math.max(seen.maxListeners, stream.listenerCount('drain') + stream.listenerCount('error'));
      if (++count === failAt) { done(); setTimeout(() => stream.destroy(new Error('ENOSPC: disk full')), 0); } else setImmediate(done);
    }});
    seen.stream = stream;
    return stream;
  };
  return {seen, restore: () => { (fs as any).createWriteStream = real; }};
}
const chunks = (count: number, delay = 1) => Readable.from((async function* () { for (let index = 0; index < count; index++) { await new Promise(resolve => setTimeout(resolve, delay)); yield Buffer.alloc(16); } })());
const within = <T>(promise: Promise<T>, ms = 4000) => Promise.race([promise, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('hung')), ms).unref())]);

// ---- The updater, with fakes ----
function rig(options: {download?: Network['download']; bundledGate?: Promise<void>; inUse?: string; zip?: Buffer; sums?: string; tag?: string; printed?: string | Error; unpack?: (zip: string, dir: string) => Promise<void>; auto?: boolean; bundled?: string; platform?: 'win' | 'mac'} = {}) {
  const dir = temp(), calls: string[] = [];
  const zip = options.zip ?? ZIP, tag = options.tag ?? '2026.11.03';
  const net: Network = {
    latestLocation: async () => { calls.push('latest'); return `/yt-dlp/yt-dlp/releases/tag/${tag}`; },
    text: async url => { calls.push(`text ${path.basename(url)}`); return options.sums ?? `${sha(zip)}  yt-dlp_win.zip\n${sha(zip)}  yt-dlp_macos.zip\n`; },
    download: options.download ?? (async (url, file) => { calls.push(`download ${path.basename(url)}`); fs.writeFileSync(file, zip); })
  };
  const engine = {
    override: undefined as string | undefined, versionCalls: 0,
    tool: () => path.join(dir, 'bundled', 'yt-dlp.exe'),
    setYtdlpOverride(file: string | undefined) { this.override = file; calls.push(`override ${file ? path.basename(path.dirname(path.dirname(file))) : 'none'}`); },
    ytdlpVersion: async function () { engine.versionCalls++; return options.inUse ?? '2026.10.26'; }
  };
  const unpack = options.unpack ?? (async (_zip: string, target: string) => { fs.mkdirSync(path.join(target, '_internal'), {recursive: true}); fs.writeFileSync(path.join(target, 'yt-dlp.exe'), 'exe'); fs.writeFileSync(path.join(target, '_internal', 'lib.dll'), 'lib'); });
  const version = async (exe: string) => {
    calls.push(`version ${path.basename(exe)}`);
    if (exe.includes('bundled')) { await options.bundledGate; return options.bundled ?? options.inUse ?? '2026.10.26'; }
    const printed = options.printed ?? tag; if (printed instanceof Error) throw printed; return printed;
  };
  const updater = new ToolUpdater({engine, dataDir: dir, platform: options.platform ?? 'win', autoUpdate: () => options.auto ?? true, net, unpack, version, sign: async () => { calls.push('sign'); }});
  const root = path.join(dir, 'tools-update');
  return {dir, root, engine, updater, calls, cleanup: () => { updater.stop(); fs.rmSync(dir, {recursive: true, force: true}); }};
}

test('a newer tag installs, activates and records the tree digest', async () => {
  const t = rig();
  await t.updater.start(); await t.updater.warmed;
  assert.equal(t.updater.status().version, '2026.10.26'); assert.equal(t.updater.status().updated, false);
  const result = await t.updater.check({force: true});
  assert.deepEqual(result, {installed: true});
  const status = t.updater.status();
  assert.equal(status.version, '2026.11.03'); assert.equal(status.updated, true); assert.equal(status.checking, false); assert.equal(status.error, undefined); assert.ok(status.lastCheck);
  const folder = path.join(t.root, '2026.11.03', 'yt-dlp');
  assert.equal(t.engine.override, path.join(folder, 'yt-dlp.exe'));
  const active = JSON.parse(fs.readFileSync(path.join(t.root, 'active.json'), 'utf8'));
  assert.deepEqual(active, {version: '2026.11.03', dir: '2026.11.03/yt-dlp', exe: 'yt-dlp.exe', digest: await treeDigest(folder)});
  assert.deepEqual(fs.readdirSync(path.join(t.root, '2026.11.03')), ['yt-dlp'], 'the zip is deleted');
  t.cleanup();
});
test('the same or an older tag does nothing', async () => {
  for (const inUse of ['2026.11.03', '2026.12.01']) {
    const t = rig({inUse});
    await t.updater.start(); await t.updater.warmed;
    assert.deepEqual(await t.updater.check(), {installed: false});
    assert.ok(!t.calls.some(call => call.startsWith('download')));
    assert.equal(t.engine.override, undefined); assert.ok(!fs.existsSync(path.join(t.root, '2026.11.03')));
    t.cleanup();
  }
});
test('a wrong zip hash is rejected and leaves nothing behind', async () => {
  const t = rig({sums: `${'0'.repeat(64)}  yt-dlp_win.zip\n`});
  await t.updater.start(); await t.updater.warmed;
  assert.deepEqual(await t.updater.check(), {installed: false});
  assert.match(t.updater.status().error!, /checksum/);
  assert.equal(t.engine.override, undefined);
  assert.deepEqual(fs.existsSync(t.root) ? fs.readdirSync(t.root) : [], []);
  t.cleanup();
});
test('no checksum line for the asset is rejected', async () => {
  const t = rig({sums: `${sha(ZIP)}  something-else.zip\n`});
  await t.updater.start(); await t.updater.warmed;
  await t.updater.check(); assert.match(t.updater.status().error!, /no checksum/); assert.ok(!t.calls.some(call => call.startsWith('download')));
  t.cleanup();
});
test('a build whose --version does not print the tag is rejected', async () => {
  const t = rig({printed: '2026.01.01'});
  await t.updater.start(); await t.updater.warmed;
  assert.deepEqual(await t.updater.check(), {installed: false});
  assert.match(t.updater.status().error!, /expected version/);
  assert.equal(t.engine.override, undefined); assert.ok(!fs.existsSync(path.join(t.root, '2026.11.03'))); assert.ok(!fs.existsSync(path.join(t.root, 'active.json')));
  t.cleanup();
});
test('a file that cannot be started is dropped with the security-software message', async () => {
  const t = rig({printed: new Error('spawn EPERM')});
  await t.updater.start(); await t.updater.warmed;
  await t.updater.check();
  assert.equal(t.updater.status().error, 'Security software blocked the engine update.');
  assert.equal(t.engine.override, undefined); assert.ok(!fs.existsSync(path.join(t.root, '2026.11.03')));
  t.cleanup();
});
test('an entry that unpacks outside the target folder is rejected', async () => {
  const t = rig({unpack: async (_zip, target) => { fs.mkdirSync(target, {recursive: true}); fs.writeFileSync(path.join(target, 'yt-dlp.exe'), 'exe'); fs.writeFileSync(path.join(target, '..', 'escaped.txt'), 'x'); }});
  await t.updater.start(); await t.updater.warmed;
  await t.updater.check(); assert.match(t.updater.status().error!, /outside/);
  assert.equal(t.engine.override, undefined); assert.ok(!fs.existsSync(path.join(t.root, '2026.11.03')));
  t.cleanup();
});
test('a symlink whose target leaves the folder is refused, one that stays inside is kept', () => {
  const dir = temp(), inner = path.join(dir, 'tree'); fs.mkdirSync(path.join(inner, 'sub'), {recursive: true}); fs.writeFileSync(path.join(inner, 'a.txt'), 'a'); fs.writeFileSync(path.join(dir, 'outside.txt'), 'o');
  try { fs.symlinkSync('../a.txt', path.join(inner, 'sub', 'ok')); fs.symlinkSync('../../outside.txt', path.join(inner, 'sub', 'bad')); }
  catch { fs.rmSync(dir, {recursive: true}); return; }
  assert.throws(() => assertContained(inner), /link that leaves/);
  fs.unlinkSync(path.join(inner, 'sub', 'bad')); assertContained(inner);
  fs.rmSync(dir, {recursive: true});
});
test('the executable is found by name, also one folder down', () => {
  const dir = temp(); fs.mkdirSync(path.join(dir, 'pack')); fs.writeFileSync(path.join(dir, 'pack', 'yt-dlp.exe'), 'x');
  assert.equal(findExecutable(dir, 'win'), 'pack/yt-dlp.exe');
  fs.writeFileSync(path.join(dir, 'YT-DLP.EXE'), 'x'); assert.equal(findExecutable(dir, 'win'), 'YT-DLP.EXE');
  fs.rmSync(dir, {recursive: true});
  const none = temp(); fs.writeFileSync(path.join(none, 'readme.txt'), 'x'); assert.equal(findExecutable(none, 'win'), undefined); fs.rmSync(none, {recursive: true});
});
test('an install never deletes the previous override folder; the next start does', async () => {
  const first = rig();
  await first.updater.start(); await first.updater.warmed;
  await first.updater.check(); // installs 2026.11.03
  const inUse = path.join(first.root, '2026.11.03', 'yt-dlp', 'yt-dlp.exe');
  // A newer engine arrives while jobs may still run with 2026.11.03.
  const inner = first.updater as any;
  inner.net = {...inner.net, latestLocation: async () => '/yt-dlp/yt-dlp/releases/tag/2026.11.20'};
  inner.version = async (exe: string) => exe.includes('bundled') ? '2026.10.26' : '2026.11.20';
  await first.updater.check();
  assert.equal(first.updater.status().version, '2026.11.20');
  assert.ok(fs.existsSync(inUse), 'the folder of the override a running job may use is still there');
  assert.deepEqual(fs.readdirSync(first.root).sort(), ['2026.11.03', '2026.11.20', 'active.json']);
  first.updater.stop();
  // Next start: the old folder and junk go, the current one stays.
  fs.mkdirSync(path.join(first.root, 'junk'), {recursive: true});
  const again = new ToolUpdater({engine: first.engine, dataDir: first.dir, platform: 'win', autoUpdate: () => false, version: async exe => exe.includes('bundled') ? '2026.10.26' : '2026.11.20', net: {} as Network});
  await again.start(); await again.warmed;
  assert.deepEqual(fs.readdirSync(first.root).sort(), ['2026.11.20', 'active.json']);
  again.stop(); first.cleanup();
});
test('start-up: a superseded override is never handed to the engine before it is deleted', async () => {
  const first = rig();
  await first.updater.start(); await first.updater.warmed; await first.updater.check();
  first.updater.stop();
  first.calls.length = 0; first.engine.override = undefined;
  const again = new ToolUpdater({engine: first.engine, dataDir: first.dir, platform: 'win', autoUpdate: () => false, version: async () => '2026.12.01', net: {} as Network});
  await again.start(); await again.warmed;
  assert.ok(first.calls.every(call => call === 'override none'), first.calls.join(' | '));
  assert.ok(!fs.existsSync(path.join(first.root, '2026.11.03')));
  again.stop(); first.cleanup();
});
test('start-up: an override that is newer than the bundled engine is handed over once the bundled version is known', async () => {
  const first = rig();
  await first.updater.start(); await first.updater.warmed; await first.updater.check();
  first.updater.stop();
  first.engine.override = undefined;
  const again = new ToolUpdater({engine: first.engine, dataDir: first.dir, platform: 'win', autoUpdate: () => false, version: async () => '2026.10.26', net: {} as Network});
  await again.start(); await again.warmed;
  assert.equal(first.engine.override, path.join(first.root, '2026.11.03', 'yt-dlp', 'yt-dlp.exe'));
  again.stop(); first.cleanup();
});
test('only one check runs at a time', async () => {
  const t = rig();
  await t.updater.start(); await t.updater.warmed;
  const [first, second] = [t.updater.check(), t.updater.check()];
  assert.equal(first, second);
  await first;
  assert.equal(t.calls.filter(call => call === 'latest').length, 1);
  t.cleanup();
});
test('a failed check reports a plain error and clears it on the next good one', async () => {
  const t = rig();
  await t.updater.start(); await t.updater.warmed;
  const latest = t.updater['net'].latestLocation;
  t.updater['net'].latestLocation = async () => { throw new Error('getaddrinfo ENOTFOUND github.com'); };
  await t.updater.check(); assert.equal(t.updater.status().error, 'Could not check for an engine update. Try again later.');
  t.updater['net'].latestLocation = latest;
  await t.updater.check(); assert.equal(t.updater.status().error, undefined);
  t.cleanup();
});
test('start-up: a stored override that still matches its digest is activated and older folders go', async () => {
  const first = rig();
  await first.updater.start(); await first.updater.warmed; await first.updater.check();
  first.updater.stop();
  fs.mkdirSync(path.join(first.root, 'old'), {recursive: true});
  const again = new ToolUpdater({engine: first.engine, dataDir: first.dir, platform: 'win', autoUpdate: () => false, version: async exe => exe.includes('bundled') ? '2026.10.26' : '2026.11.03', net: {} as Network});
  first.engine.override = undefined; first.engine.versionCalls = 0;
  await again.start(); await again.warmed;
  assert.equal(first.engine.override, path.join(first.root, '2026.11.03', 'yt-dlp', 'yt-dlp.exe'));
  assert.equal(again.status().version, '2026.11.03'); assert.equal(again.status().bundled, '2026.10.26'); assert.equal(again.status().updated, true);
  assert.ok(!fs.existsSync(path.join(first.root, 'old')));
  assert.equal(first.engine.versionCalls, 1, 'the engine is asked for its version once');
  again.stop(); first.cleanup();
});
test('start-up: a tampered override is deleted and the bundled tool is used', async () => {
  const first = rig();
  await first.updater.start(); await first.updater.warmed; await first.updater.check();
  first.updater.stop();
  fs.writeFileSync(path.join(first.root, '2026.11.03', 'yt-dlp', '_internal', 'lib.dll'), 'TAMPERED');
  first.engine.override = 'stale';
  const again = new ToolUpdater({engine: first.engine, dataDir: first.dir, platform: 'win', autoUpdate: () => false, version: async () => '2026.10.26', net: {} as Network});
  await again.start(); await again.warmed;
  assert.equal(first.engine.override, undefined);
  assert.ok(!fs.existsSync(path.join(first.root, '2026.11.03'))); assert.ok(!fs.existsSync(path.join(first.root, 'active.json')));
  assert.equal(again.status().updated, false); assert.equal(again.status().version, '2026.10.26');
  again.stop(); first.cleanup();
});
test('start-up: a record that points outside the update folder is refused', async () => {
  const t = rig();
  fs.mkdirSync(t.root, {recursive: true});
  fs.writeFileSync(path.join(t.root, 'active.json'), JSON.stringify({version: '2026.11.03', dir: '../bundled', exe: 'yt-dlp.exe', digest: 'x'}));
  await t.updater.start(); await t.updater.warmed;
  assert.equal(t.engine.override, undefined); assert.ok(!fs.existsSync(path.join(t.root, 'active.json')));
  t.cleanup();
});
test('start-up: an app that now bundles an equal or newer engine drops the stored one', async () => {
  const first = rig();
  await first.updater.start(); await first.updater.warmed; await first.updater.check();
  first.updater.stop();
  const again = new ToolUpdater({engine: first.engine, dataDir: first.dir, platform: 'win', autoUpdate: () => false, version: async () => '2026.12.01', net: {} as Network});
  await again.start(); await again.warmed;
  assert.equal(first.engine.override, undefined); assert.equal(again.status().version, '2026.12.01'); assert.equal(again.status().updated, false);
  assert.ok(!fs.existsSync(path.join(first.root, 'active.json')));
  again.stop(); first.cleanup();
});
test('schedule: first check after the delay and only with automatic updates on; force always runs', async () => {
  const on = rig(), off = rig({auto: false});
  for (const t of [on, off]) { (t.updater as any).options.firstCheckMs = 20; (t.updater as any).options.intervalMs = 1_000_000; await t.updater.start(); await t.updater.warmed; }
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.ok(on.calls.includes('latest')); assert.ok(!off.calls.includes('latest'));
  assert.deepEqual(await off.updater.check({force: true}), {installed: true});
  on.cleanup(); off.cleanup();
});
test('the outdated hook installs a newer engine at most once per 10 minutes', async () => {
  let clock = 1_000_000;
  const t = rig(); (t.updater as any).now = () => clock;
  await t.updater.start(); await t.updater.warmed;
  assert.equal(await t.updater.outdated('job'), true);
  assert.equal(await t.updater.outdated('job'), false, 'within 10 minutes');
  clock += 11 * 60 * 1000;
  assert.equal(await t.updater.outdated('job'), false, 'nothing newer now');
  assert.equal(t.calls.filter(call => call === 'latest').length, 2);
  t.cleanup();
});
test('the outdated hook installs nothing while automatic updates are off', async () => {
  const t = rig({auto: false});
  await t.updater.start(); await t.updater.warmed;
  assert.equal(await t.updater.outdated('job'), false);
  assert.ok(!t.calls.includes('latest') && !t.calls.some(call => call.startsWith('download')));
  assert.equal(t.updater.status().version, '2026.10.26');
  t.cleanup();
});
test('the outdated hook says false when nothing newer exists', async () => {
  const t = rig({inUse: '2026.11.03'});
  await t.updater.start(); await t.updater.warmed;
  assert.equal(await t.updater.outdated('job'), false);
  t.cleanup();
});
test('mac: the executable is signed before it is run, found without an exec bit', async () => {
  const t = rig({platform: 'mac', unpack: async (_zip, target) => { fs.mkdirSync(target, {recursive: true}); fs.writeFileSync(path.join(target, 'yt-dlp_macos'), 'exe', {mode: 0o755}); }});
  await t.updater.start(); await t.updater.warmed;
  await t.updater.check();
  assert.ok(t.calls.indexOf('sign') > 0 && t.calls.indexOf('sign') < t.calls.lastIndexOf('version yt-dlp_macos'));
  t.cleanup();
});

test('the real unpack step (tar.exe) extracts a zip on Windows', { skip: process.platform !== 'win32' }, async () => {
  const { unpackZip } = await import('../electron/tool-update');
  const work = temp(), src = path.join(work, 'src'), out = path.join(work, 'out');
  fs.mkdirSync(path.join(src, '_internal'), {recursive: true}); fs.writeFileSync(path.join(src, 'yt-dlp.exe'), 'exe'); fs.writeFileSync(path.join(src, '_internal', 'a.bin'), 'bin');
  const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  execFileSync(tar, ['-a', '-cf', path.join(work, 'x.zip'), '-C', src, '.']);
  await unpackZip('win')(path.join(work, 'x.zip'), out);
  assert.equal(fs.readFileSync(path.join(out, 'yt-dlp.exe'), 'utf8'), 'exe'); assert.equal(fs.readFileSync(path.join(out, '_internal', 'a.bin'), 'utf8'), 'bin');
  assert.equal(await treeDigest(out), await treeDigest(src));
  fs.rmSync(work, {recursive: true});
});

// ---- More cases ----
test('a write that fails mid-download ends the check with an error and leaves nothing behind', async () => {
  const disk = fakeDisk(3);
  const download: Network['download'] = (url, file, max) => createNetwork(async () => ({status: 200, headers: {}, body: chunks(50, 30), abort: () => {}})).download(url, file, max);
  const t = rig({download});
  try {
    await t.updater.start(); await t.updater.warmed;
    const result = await within(t.updater.check({force: true}));
    assert.deepEqual(result, {installed: false});
    assert.ok(t.updater.status().error); assert.equal(t.updater.status().checking, false);
    assert.ok(!fs.existsSync(path.join(t.root, '2026.11.03')), 'no partial file or folder is left');
    // A second check runs again instead of returning a stuck promise.
    const again = await within(t.updater.check({force: true}));
    assert.deepEqual(again, {installed: false}); assert.equal(t.updater.status().checking, false);
    assert.ok(t.updater.status().error);
  } finally { disk.restore(); t.cleanup(); }
});
test('a long download with back-pressure keeps the listener count small', async () => {
  const disk = fakeDisk(Infinity), dir = temp(), file = path.join(dir, 'z.zip');
  try {
    await within(createNetwork(async () => ({status: 200, headers: {}, body: chunks(60), abort: () => {}})).download('https://github.com/x', file, 1_000_000));
    assert.ok(disk.seen.maxListeners <= 4, `listeners on the write stream: ${disk.seen.maxListeners}`);
    assert.ok(disk.seen.stream!.listenerCount('error') <= 1 && disk.seen.stream!.listenerCount('drain') === 0);
  } finally { disk.restore(); fs.rmSync(dir, {recursive: true, force: true}); }
});
test('a warm-up that is still running cannot delete an engine installed meanwhile', async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const t = rig({bundledGate: gate, inUse: '2026.10.26'});
  try {
    // A stored, valid override at the same version as the bundled engine: the warm-up will want to drop it.
    const old = path.join(t.root, '2026.10.26', 'yt-dlp');
    fs.mkdirSync(old, {recursive: true}); fs.writeFileSync(path.join(old, 'yt-dlp.exe'), 'old');
    fs.writeFileSync(path.join(t.root, 'active.json'), JSON.stringify({version: '2026.10.26', dir: '2026.10.26/yt-dlp', exe: 'yt-dlp.exe', digest: await treeDigest(old)}));
    await t.updater.start();
    const checking = t.updater.check({force: true});
    setTimeout(release, 150);
    assert.deepEqual(await within(checking), {installed: true});
    await within(t.updater.warmed);
    const status = t.updater.status();
    assert.equal(status.version, '2026.11.03'); assert.equal(status.updated, true);
    assert.equal(JSON.parse(fs.readFileSync(path.join(t.root, 'active.json'), 'utf8')).version, '2026.11.03');
    assert.ok(fs.existsSync(path.join(t.root, '2026.11.03', 'yt-dlp', 'yt-dlp.exe')));
    assert.equal(t.engine.override, path.join(t.root, '2026.11.03', 'yt-dlp', 'yt-dlp.exe'));
  } finally { t.cleanup(); }
});

test('updater failures come out in Arabic for lang ar and stay English otherwise', async () => {
  const cases: {sums?: string; printed?: string | Error; match: RegExp; arabic: RegExp}[] = [
    {sums: 'nothing', match: /no checksum/, arabic: /بصمة تحقق/},
    {sums: `${sha('other')}  yt-dlp_win.zip\n`, match: /did not match its checksum/, arabic: /لا تطابق/},
    {printed: '2020.01.01', match: /expected version/, arabic: /الإصدار المتوقع/},
    {printed: new Error('blocked'), match: /Security software/, arabic: /برنامج الحماية/}
  ];
  for (const item of cases) {
    const t = rig({sums: item.sums, printed: item.printed});
    (t.updater as any).options.translate = (message: string) => localize(message, 'ar');
    await t.updater.start(); await t.updater.warmed; await t.updater.check();
    assert.match(t.updater.status().error!, item.arabic);
    assert.doesNotMatch(t.updater.status().error!, /[A-Za-z]{4,}/);
    (t.updater as any).options.translate = (message: string) => localize(message, 'en');
    assert.match(t.updater.status().error!, item.match);
    t.cleanup();
  }
  const down = rig();
  (down.updater as any).net = {latestLocation: async () => { throw new Error('offline'); }};
  (down.updater as any).options.translate = (message: string) => localize(message, 'ar');
  await down.updater.start(); await down.updater.warmed; await down.updater.check();
  assert.match(down.updater.status().error!, /تعذر البحث عن تحديث/);
  down.cleanup();
});
test('mac signing (pure parts): finds every .so/.dylib, repairs only failing signatures; not run on a Mac', async () => {
  const dir = temp(), tree = path.join(dir, 'yt-dlp');
  fs.mkdirSync(path.join(tree, '_internal', 'lib'), {recursive: true});
  const exe = path.join(tree, 'yt-dlp_macos'), good = path.join(tree, '_internal', 'good.so'), bad = path.join(tree, '_internal', 'lib', 'bad.dylib');
  for (const file of [exe, good, bad, path.join(tree, '_internal', 'data.txt')]) fs.writeFileSync(file, 'x');
  assert.deepEqual(machoFiles(tree, exe).sort(), [bad, exe, good].sort());
  const calls: string[] = [];
  await signTree(exe, tree, async args => {
    calls.push(args.join(' '));
    if (args[0] === '-v' && args[1] !== good) throw new Error('invalid signature');
  });
  assert.ok(calls.includes(`-v ${good}`) && !calls.includes(`--force --sign - ${good}`));
  assert.ok(calls.includes(`--force --sign - ${bad}`) && calls.includes(`--force --sign - ${exe}`));
  if (process.platform !== 'win32') assert.equal(fs.statSync(exe).mode & 0o777, 0o755);
  fs.rmSync(dir, {recursive: true, force: true});
});
test('the executable is found on macOS even without an exec bit', () => {
  const dir = temp();
  fs.writeFileSync(path.join(dir, 'yt-dlp_macos'), 'x', {mode: 0o644}); fs.writeFileSync(path.join(dir, 'README'), 'x');
  assert.equal(findExecutable(dir, 'mac'), 'yt-dlp_macos');
  fs.rmSync(dir, {recursive: true, force: true});
});
