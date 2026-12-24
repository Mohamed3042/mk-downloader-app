import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createHash } from 'node:crypto';
import { Engine } from '../electron/engine';
test('restart keeps never-started jobs queued and marks started ones interrupted, without changing saved files', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(),'mk-state-test-'));
  const jobs = ['queued','downloading','converting','done'].map((status,i)=>({jobId:String(i),title:'Fixture',status,file:'/original/file.mp4'}));
  fs.writeFileSync(path.join(directory,'state.json'),JSON.stringify({jobs,directory}));
  const engine = new Engine({data:directory,downloads:directory,tools:directory});
  assert.deepEqual(engine.jobs.map(j=>j.status),['queued','interrupted','interrupted','done']);
  assert.equal(engine.jobs[3].file,'/original/file.mp4');
  engine.clearHistory(); assert.equal(engine.jobs.length,3); assert.ok(engine.jobs.every(j=>j.status==='queued'||j.status==='interrupted')); // Recoverable jobs must survive clearing completed history.
});
test('renderer cannot submit fabricated download metadata', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(),'mk-input-test-'));
  const engine = new Engine({data:directory,downloads:directory,tools:directory});
  assert.throws(()=>engine.enqueue([{media:{url:'https://example.com',id:'made-up'} as any,format:'mp4',quality:0}]),/Check this link again/);
  assert.equal(engine.jobs.length,0);
});
test('corrupt history is preserved as a backup', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(),'mk-corrupt-test-'));
  fs.writeFileSync(path.join(directory,'state.json'),'broken json');
  const engine = new Engine({data:directory,downloads:directory,tools:directory});
  assert.match(engine.startupError!,/backup/);
  assert.ok(fs.readdirSync(directory).some(f=>f.startsWith('state.json.backup-')));
});

const uuid = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
function saved(directory: string, jobs: any[]) {
  fs.writeFileSync(path.join(directory, 'state.json'), JSON.stringify({ directory, jobs: jobs.map((j, i) => ({ jobId: uuid(i + 1), title: `T${i}`, url: `https://s.test/${i}`, format: 'mp4', quality: 0, directory, progress: 0, ...j })) }));
}
function hangingYtdlp() {
  const runs: string[][] = [];
  const stub: any = (_file: string, args: string[]) => {
    const child: any = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
    child.kill = () => { child.stdout.end(); child.stderr.end(); setTimeout(() => child.emit('close', 1), 5); };
    runs.push(args); return child;
  };
  return { stub, runs };
}
const settle = (ms = 80) => new Promise(resolve => setTimeout(resolve, ms));
test('jobs that never started run after the tool check; started ones wait for Resume', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mk-restart-'));
  saved(directory, [{ status: 'queued' }, { status: 'downloading', resumable: true }, { status: 'queued', resumable: true }]);
  const tools = fs.mkdtempSync(path.join(os.tmpdir(), 'mk-restart-tools-'));
  const exe = process.platform === 'win32' ? '.exe' : '';
  const files: any = {};
  for (const name of ['yt-dlp', 'ffmpeg', 'ffprobe', 'deno']) { fs.writeFileSync(path.join(tools, name + exe), name); files[name + exe] = createHash('sha256').update(name).digest('hex'); }
  fs.writeFileSync(path.join(tools, 'manifest.json'), JSON.stringify({ files }));
  const { stub, runs } = hangingYtdlp();
  const engine = new Engine({ data: directory, downloads: directory, tools, spawn: stub });
  assert.deepEqual(engine.jobs.map(j => j.status), ['queued', 'interrupted', 'interrupted']);
  await settle(); assert.equal(runs.length, 0); // nothing runs before the tool check
  await engine.verifyTools(); await settle();
  assert.equal(runs.length, 1);
  assert.equal(engine.jobs[0].status, 'downloading');
  await engine.close();
});
test('resumeAll retries every interrupted and paused job and leaves the rest alone', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mk-resumeall-'));
  saved(directory, [{ status: 'interrupted', resumable: true }, { status: 'paused', resumable: true }, { status: 'done', file: '/x.mp4' }, { status: 'error', error: 'boom' }]);
  const { stub, runs } = hangingYtdlp();
  const engine = new Engine({ data: directory, downloads: directory, tools: directory, spawn: stub });
  engine.resumeAll(); await settle();
  assert.equal(runs.length, 2);
  assert.deepEqual(engine.jobs.map(j => j.status), ['downloading', 'downloading', 'done', 'error']);
  await engine.close();
});
test('a corrupt history whose backup cannot be copied still starts, and the notice clears after the next good save', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mk-nobackup-'));
  fs.writeFileSync(path.join(directory, 'state.json'), 'broken json');
  const original = fs.copyFileSync;
  (fs as any).copyFileSync = () => { throw new Error('disk full'); };
  let engine: Engine;
  try { engine = new Engine({ data: directory, downloads: directory, tools: directory }); } finally { (fs as any).copyFileSync = original; }
  assert.match(engine.startupError!, /could not be read/);
  engine.setDirectory(directory); // a good save
  assert.equal(engine.startupError, undefined);
});
test('a one-time save failure sets the banner and the next good save clears it', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mk-savefail-'));
  const engine = new Engine({ data: directory, downloads: directory, tools: directory });
  const original = fs.writeFileSync;
  (fs as any).writeFileSync = () => { throw new Error('ENOSPC'); };
  try { engine.setDirectory(directory); } finally { (fs as any).writeFileSync = original; }
  assert.match(engine.startupError!, /could not be saved/);
  engine.setDirectory(directory);
  assert.equal(engine.startupError, undefined);
});
/** A row with the fields version 2.1 writes to state.json. */
const row21 = (i: number, directory: string, status = 'done') => ({ id: `id${i}`, url: `https://s.test/${i}`, title: `Clip ${i}`, thumbnail: 'https://s.test/t.jpg', site: 'YouTube', heights: [360, 720], hasAudio: true, hasVideo: true, playlistIndex: 1, jobId: uuid(i + 1), format: 'mp4', quality: 720, status, progress: 100, directory, createdAt: '2026-10-01T10:00:00.000Z', live: false, fromBrowser: false, hasContext: false, hadCookies: false, resumable: false, duration: 60, file: path.join(directory, `Clip ${i}.mp4`) });
test('a 2.1 history over the cap is backed up byte for byte before it is trimmed', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mk-cap21-'));
  const text = JSON.stringify({ jobs: Array.from({ length: 510 }, (_, i) => row21(i, directory)), directory });
  fs.writeFileSync(path.join(directory, 'state.json'), text);
  const engine = new Engine({ data: directory, downloads: directory, tools: directory });
  assert.equal(engine.jobs.length, 500);
  const backups = fs.readdirSync(directory).filter(f => f.startsWith('state.json.backup-'));
  assert.equal(backups.length, 1);
  assert.equal(fs.readFileSync(path.join(directory, backups[0]), 'utf8'), text);
  assert.equal(fs.readFileSync(path.join(directory, 'state.json'), 'utf8'), text); // not rewritten by loading
});
test('a 2.1 history under the cap is left alone and no backup is written', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mk-cap21-'));
  const text = JSON.stringify({ jobs: Array.from({ length: 27 }, (_, i) => row21(i, directory, i % 2 ? 'cancelled' : 'done')), directory });
  fs.writeFileSync(path.join(directory, 'state.json'), text);
  const engine = new Engine({ data: directory, downloads: directory, tools: directory });
  assert.equal(engine.jobs.length, 27);
  assert.deepEqual(fs.readdirSync(directory), ['state.json']);
  assert.equal(fs.readFileSync(path.join(directory, 'state.json'), 'utf8'), text);
});
test('history keeps at most 500 rows: oldest finished first, active rows never', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mk-cap-'));
  const jobs = Array.from({ length: 560 }, (_, i) => ({ status: i < 3 ? 'downloading' : i % 7 === 0 ? 'paused' : 'done' }));
  jobs.push({ status: 'paused' }, { status: 'paused' }); // oldest rows are active and must survive
  saved(directory, jobs);
  const engine = new Engine({ data: directory, downloads: directory, tools: directory });
  assert.equal(engine.jobs.length, 500);
  assert.equal(engine.jobs.filter(j => j.status === 'paused').length, jobs.filter(j => j.status === 'paused').length);
  assert.equal(engine.jobs.at(-1)!.status, 'paused');
});
