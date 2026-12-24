import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createHash } from 'node:crypto';
import { Engine } from '../electron/engine';
import { treeDigest } from '../electron/tree-digest';

const exe = process.platform === 'win32' ? '.exe' : '';
const temp = (name: string) => fs.mkdtempSync(path.join(os.tmpdir(), `mk-${name}-`));
const sha = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');

/** A tools folder of tiny fake files with a matching manifest. With `tree`, yt-dlp is a folder. */
async function makeTools(options: {tree?: boolean} = {}) {
  const tools = temp('tools'), data = temp('tooldata');
  const files: Record<string, string> = {};
  const names = options.tree ? ['ffmpeg', 'ffprobe', 'deno'] : ['yt-dlp', 'ffmpeg', 'ffprobe', 'deno'];
  for (const name of names) { fs.writeFileSync(path.join(tools, name + exe), `binary ${name}`); files[name + exe] = sha(`binary ${name}`); }
  const manifest: any = { files };
  if (options.tree) {
    const dir = path.join(tools, 'yt-dlp');
    fs.mkdirSync(path.join(dir, '_internal', 'deep'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'ytdlp-main'), 'main program');
    fs.writeFileSync(path.join(dir, '_internal', 'lib.bin'), 'library');
    fs.writeFileSync(path.join(dir, '_internal', 'deep', 'x.dat'), 'deep');
    manifest.trees = { 'yt-dlp': { exe: 'ytdlp-main', digest: await treeDigest(dir) } };
  }
  fs.writeFileSync(path.join(tools, 'manifest.json'), JSON.stringify(manifest));
  return { tools, data, engine: new Engine({ tools, data, downloads: path.join(data, 'out') }), manifest };
}
const reads = async (work: () => Promise<unknown>) => {
  const original = fs.createReadStream; let count = 0;
  (fs as any).createReadStream = (...args: any[]) => { count++; return (original as any)(...args); };
  try { await work(); } finally { (fs as any).createReadStream = original; }
  return count;
};

test('tree digest known answer: a.txt = hello, sub/b.bin = 00 01 02', async () => {
  const dir = temp('vector');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'hello');
  fs.mkdirSync(path.join(dir, 'sub')); fs.writeFileSync(path.join(dir, 'sub', 'b.bin'), Buffer.from([0, 1, 2]));
  const lines = `a.txt\0${sha('hello')}\nsub/b.bin\0${sha(Buffer.from([0, 1, 2]))}\n`;
  assert.equal(sha(lines), '3c831f2c8aa5bdb25a131ee7309c86fca7279e70adf6c4e7508b2f3ff1fa0d5c');
  assert.equal(await treeDigest(dir), '3c831f2c8aa5bdb25a131ee7309c86fca7279e70adf6c4e7508b2f3ff1fa0d5c');
});
test('tree digest ignores creation order, sees symlinks, and changes with any edit, add or removal', async () => {
  const one = temp('order1'), two = temp('order2');
  for (const name of ['b', 'a', 'c']) fs.writeFileSync(path.join(one, name), name);
  for (const name of ['c', 'a', 'b']) fs.writeFileSync(path.join(two, name), name);
  const base = await treeDigest(one);
  assert.equal(base, await treeDigest(two)); assert.equal(base, await treeDigest(one));
  fs.writeFileSync(path.join(two, 'a'), 'x'); assert.notEqual(await treeDigest(two), base);
  fs.writeFileSync(path.join(two, 'a'), 'a'); assert.equal(await treeDigest(two), base);
  fs.writeFileSync(path.join(two, 'd'), 'd'); assert.notEqual(await treeDigest(two), base);
  fs.rmSync(path.join(two, 'd')); fs.rmSync(path.join(two, 'c')); assert.notEqual(await treeDigest(two), base);
  fs.writeFileSync(path.join(two, 'c'), 'c');
  try { fs.symlinkSync('a', path.join(two, 'link')); } catch { return; /* This OS does not allow symlinks here. */ }
  const linked = await treeDigest(two);
  assert.notEqual(linked, base);
  fs.rmSync(path.join(two, 'link')); fs.symlinkSync('b', path.join(two, 'link'));
  assert.notEqual(await treeDigest(two), linked);
});

test('tool(yt-dlp) resolves to the tree executable, and an override wins', async () => {
  const { tools, engine } = await makeTools({ tree: true });
  assert.equal(engine.tool('yt-dlp'), path.join(tools, 'yt-dlp', 'ytdlp-main'));
  assert.equal(engine.tool('ffmpeg'), path.join(tools, 'ffmpeg' + exe));
  engine.setYtdlpOverride(path.join(tools, 'newer', 'yt-dlp'));
  assert.equal(engine.tool('yt-dlp'), path.join(tools, 'newer', 'yt-dlp'));
  engine.setYtdlpOverride(undefined);
  assert.equal(engine.tool('yt-dlp'), path.join(tools, 'yt-dlp', 'ytdlp-main'));
});
test('legacy single-file layout still verifies', async () => {
  const { tools, engine } = await makeTools();
  assert.equal(engine.tool('yt-dlp'), path.join(tools, 'yt-dlp' + exe));
  await engine.verifyTools();
});
test('a tree passes, then fails for a changed byte, an added file or a removed file, naming yt-dlp', async () => {
  const { tools, data, engine } = await makeTools({ tree: true });
  await engine.verifyTools();
  const lib = path.join(tools, 'yt-dlp', '_internal', 'lib.bin');
  fs.writeFileSync(lib, 'librarY'); fs.utimesSync(lib, new Date(), new Date(Date.now() + 5000));
  await assert.rejects(engine.verifyTools(), /Bundled yt-dlp failed its integrity check/);
  fs.writeFileSync(lib, 'library'); fs.utimesSync(lib, new Date(), new Date(Date.now() + 9000));
  await engine.verifyTools();
  const extra = path.join(tools, 'yt-dlp', 'extra.txt');
  fs.writeFileSync(extra, 'x');
  await assert.rejects(engine.verifyTools(), /Bundled yt-dlp failed/);
  fs.rmSync(extra); await engine.verifyTools();
  fs.rmSync(path.join(tools, 'yt-dlp', '_internal', 'deep', 'x.dat'));
  await assert.rejects(engine.verifyTools(), /Bundled yt-dlp failed/);
  assert.ok(fs.existsSync(path.join(data, 'tool-hashes.json')));
});
test('the hash cache skips unchanged files and catches a changed one', async () => {
  const { tools, engine } = await makeTools({ tree: true });
  const first = await reads(() => engine.verifyTools());
  assert.equal(first, 6); // ffmpeg, ffprobe, deno and the three tree files
  assert.equal(await reads(() => engine.verifyTools()), 0);
  const ffmpeg = path.join(tools, 'ffmpeg' + exe);
  fs.writeFileSync(ffmpeg, 'binary ffmpeX'); fs.utimesSync(ffmpeg, new Date(), new Date(Date.now() + 7000));
  await assert.rejects(engine.verifyTools(), /Bundled ffmpeg failed its integrity check/);
  // A failed file is never remembered as good.
  fs.writeFileSync(ffmpeg, 'binary ffmpeX'); fs.utimesSync(ffmpeg, new Date(), new Date(Date.now() + 7000));
  await assert.rejects(engine.verifyTools(), /Bundled ffmpeg failed/);
});
test('the hash cache also covers the single-file layout', async () => {
  const { engine } = await makeTools();
  assert.equal(await reads(() => engine.verifyTools()), 4);
  assert.equal(await reads(() => engine.verifyTools()), 0);
});

test('recheckTools sets the start-up error with the cause and no Error: prefix, then clears it', async () => {
  const { tools, engine } = await makeTools();
  await engine.recheckTools(); assert.equal(engine.startupError, undefined);
  const ffprobe = path.join(tools, 'ffprobe' + exe);
  const saved = fs.readFileSync(ffprobe);
  fs.rmSync(ffprobe);
  await engine.recheckTools();
  assert.match(engine.startupError!, /^Bundled ffprobe is missing/); assert.ok(!/Error:/.test(engine.startupError!));
  fs.writeFileSync(ffprobe, 'tampered');
  await engine.recheckTools();
  assert.match(engine.startupError!, /^Bundled ffprobe failed its integrity check/);
  fs.writeFileSync(ffprobe, saved);
  await engine.recheckTools();
  assert.equal(engine.startupError, undefined);
});
test('recheckTools leaves a history message alone', async () => {
  const { engine } = await makeTools();
  engine.startupError = 'Previous history could not be read. A backup has been kept.';
  await engine.recheckTools();
  assert.match(engine.startupError!, /Previous history/);
});

test('ytdlpVersion runs --version on the yt-dlp in use and trims the output', async () => {
  const calls: { file: string; args: string[] }[] = [];
  const stub: any = (file: string, args: string[]) => {
    calls.push({ file, args });
    const child: any = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.kill = () => {};
    setTimeout(() => { child.stdout.write('2026.11.05\n'); child.stdout.end(); child.stderr.end(); setTimeout(() => child.emit('close', 0), 5); }, 0);
    return child;
  };
  const directory = temp('version');
  const engine = new Engine({ tools: directory, data: directory, downloads: directory, spawn: stub });
  engine.setYtdlpOverride(path.join(directory, 'new-yt-dlp'));
  assert.equal(await engine.ytdlpVersion(), '2026.11.05');
  assert.equal(calls[0].file, path.join(directory, 'new-yt-dlp')); assert.ok(calls[0].args.includes('--version'));
});
test('ytdlpVersion gives up after its timeout', async () => {
  const stub: any = () => {
    const child: any = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
    child.kill = () => { child.stdout.end(); child.stderr.end(); setTimeout(() => child.emit('close', 1), 5); };
    return child;
  };
  const directory = temp('version2');
  const engine = new Engine({ tools: directory, data: directory, downloads: directory, spawn: stub });
  (engine as any).execute = ((original: any) => function (this: any, id: string, bin: string, args: string[], onLine: any, timeout: number, lease: any) { assert.equal(timeout, 15000); return original.call(this, id, bin, args, onLine, 40, lease); })((engine as any).execute);
  await assert.rejects(engine.ytdlpVersion());
});
