import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { Engine } from '../electron/engine';
import { ENGINE_TEXT } from '../electron/engine-text';
import { stopFailedText } from '../src/format';
import React from 'react';
import Server from 'react-dom/server';
import { JobRow } from '../src/rows';

// @ts-expect-error plain JS shared with the extension, no typings
await import('../extension/lib/detect.js');
const D = (globalThis as any).MKDetect;

const wait = async (ok: () => boolean, limit = 10000) => { const start = Date.now(); while (!ok()) { if (Date.now() - start > limit) throw new Error('Timed out'); await new Promise(r => setTimeout(r, 5)); } };
const pause = (ms: number) => new Promise(r => setTimeout(r, ms));
const plainVideo = { id: 'v', title: 'Clip', extractor_key: 'Youtube', formats: [{ url: 'https://cdn.test/a.mp4', ext: 'mp4', protocol: 'https', vcodec: 'h264', acodec: 'aac', height: 720 }] };
const SENTENCE = ENGINE_TEXT['job-stop-failed'];

/**
 * A yt-dlp stand-in whose own process can exit (exitCode set) while 'close' never comes: its ffmpeg grandchild still holds the pipes.
 * `grandchild.end()` is that ffmpeg ending, which lets 'close' through.
 */
function stuckTool(events: string[]) {
  const c: any = new EventEmitter();
  c.stdout = new PassThrough(); c.stderr = new PassThrough();
  c.exitCode = null; c.signalCode = null; c.pid = 515151;
  c.kill = (signal?: string) => { events.push(`kill:${signal ?? 'SIGTERM'}`); c.exitCode = 1; return true; };
  c.grandchildEnds = () => { c.stdout.end(); c.stderr.end(); setTimeout(() => c.emit('close', 1), 1); };
  return c;
}
function rig(options: any = {}) {
  const events: string[] = [];
  let tool: any;
  const stub: any = (file: string, args: string[]) => {
    const name = path.basename(file).replace(/\.exe$/, '');
    if (name === 'yt-dlp' && args.includes('--dump-single-json')) { const c: any = new EventEmitter(); c.stdout = new PassThrough(); c.stderr = new PassThrough(); c.exitCode = null; c.signalCode = null; setTimeout(() => { c.stdout.end(JSON.stringify(plainVideo)); c.stderr.end(); setTimeout(() => c.emit('close', 0), 1); }, 0); return c; }
    tool = stuckTool(events); tool.line = (l: string) => tool.stdout.write(`${l}\n`); tool.line('MK:{"downloaded_bytes":1}');
    return tool;
  };
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mk-stopfail-'));
  const engine = new Engine({ data: path.join(directory, 'data'), downloads: path.join(directory, 'out'), tools: directory, spawn: stub, closeTimeoutMs: 50, ...options });
  return { engine, events, tool: () => tool, directory };
}
/** taskkill that fails (exit 1): the engine then ends yt-dlp alone, and its ffmpeg grandchild lives on. */
const failingTaskkill = (events: string[]): any => (_file: string, args: string[]) => { events.push(`taskkill:${args.join(' ')}`); const k: any = new EventEmitter(); setTimeout(() => k.emit('exit', 1), 0); return k; };

test('Windows: a tool that exited while its grandchild holds the pipes is not "stopped", is never taskkilled by its freed PID again, and is reported', { skip: process.platform !== 'win32' }, async () => {
  const quiet = [console.warn, console.error]; console.warn = () => {}; console.error = () => {};
  try {
    const events: string[] = [];
    const { engine, tool } = rig({ taskkill: failingTaskkill(events), killWaitMs: 40 });
    const [item] = await engine.inspect('https://snap.test/v');
    engine.enqueue([{ media: item, format: 'mp4', quality: 720 }]);
    await wait(() => Boolean(tool()));
    tool().kill = (signal?: string) => { events.push(`kill:${signal ?? 'SIGTERM'}`); tool().exitCode = 1; return true; };
    engine.cancel(engine.jobs[0].jobId);
    await wait(() => engine.jobs[0].code === 'stop-failed');
    assert.equal(engine.jobs[0].error, SENTENCE);
    assert.equal(engine.jobs[0].status, 'cancelled');
    // First taskkill fails, yt-dlp alone is ended. Its PID is no longer held, so the wait ends in the report: no second taskkill
    // (it could end another program that got the PID, with its whole tree), no SIGKILL.
    assert.deepEqual(events, ['taskkill:/pid 515151 /t /f', 'kill:SIGTERM']);
    // The grandchild ends late: 'close' arrives and the report is no longer true.
    tool().grandchildEnds();
    await wait(() => engine.jobs[0].code === undefined);
    assert.equal(engine.jobs[0].error, undefined);
    await engine.close();
  } finally { [console.warn, console.error] = quiet; }
});

test('Windows: the same when Node reports the tool\'s end as a signal (signalCode set, exitCode null)', { skip: process.platform !== 'win32' }, async () => {
  const quiet = [console.warn, console.error]; console.warn = () => {}; console.error = () => {};
  try {
    const events: string[] = [];
    const { engine, tool } = rig({ taskkill: failingTaskkill(events), killWaitMs: 40 });
    const [item] = await engine.inspect('https://snap.test/v');
    engine.enqueue([{ media: item, format: 'mp4', quality: 720 }]);
    await wait(() => Boolean(tool()));
    tool().kill = (signal?: string) => { events.push(`kill:${signal ?? 'SIGTERM'}`); tool().signalCode = signal ?? 'SIGTERM'; return true; };
    engine.cancel(engine.jobs[0].jobId);
    await wait(() => engine.jobs[0].code === 'stop-failed');
    assert.deepEqual(events, ['taskkill:/pid 515151 /t /f', 'kill:SIGTERM']);
    tool().grandchildEnds();
    await wait(() => engine.jobs[0].code === undefined);
    await engine.close();
  } finally { [console.warn, console.error] = quiet; }
});

test('Windows: a tool still running at the end of the wait is taskkilled again with its tree, then SIGKILLed, and reported if it stays', { skip: process.platform !== 'win32' }, async () => {
  const quiet = [console.warn, console.error]; console.warn = () => {}; console.error = () => {};
  try {
    const events: string[] = [];
    const { engine, tool } = rig({ taskkill: failingTaskkill(events), killWaitMs: 40 });
    const [item] = await engine.inspect('https://snap.test/v');
    engine.enqueue([{ media: item, format: 'mp4', quality: 720 }]);
    await wait(() => Boolean(tool()));
    // A tool that ignores every kill: its own process stays alive.
    tool().kill = (signal?: string) => { events.push(`kill:${signal ?? 'SIGTERM'}`); return true; };
    engine.cancel(engine.jobs[0].jobId);
    await wait(() => engine.jobs[0].code === 'stop-failed');
    assert.deepEqual(events, ['taskkill:/pid 515151 /t /f', 'kill:SIGTERM', 'taskkill:/pid 515151 /t /f', 'kill:SIGKILL']);
    tool().grandchildEnds();
    await wait(() => engine.jobs[0].code === undefined);
    await engine.close();
  } finally { [console.warn, console.error] = quiet; }
});

test('Windows: a second Stop on a tool that already exited (pipes still held) waits and reports instead of resolving at once', { skip: process.platform !== 'win32' }, async () => {
  const quiet = [console.warn, console.error]; console.warn = () => {}; console.error = () => {};
  try {
    const events: string[] = [];
    const { engine, tool } = rig({ taskkill: failingTaskkill(events), killWaitMs: 30 });
    engine.enqueueDirect({ url: 'https://snap.test/l', format: 'mp4', quality: 0, live: true } as any);
    await wait(() => Boolean(tool()) && engine.jobs[0].status === 'downloading');
    tool().exitCode = 1; // yt-dlp died on its own; its ffmpeg records on.
    engine.stop(engine.jobs[0].jobId);
    await wait(() => engine.jobs[0].code === 'stop-failed');
    assert.equal(engine.jobs[0].error, SENTENCE);
    // yt-dlp had already exited: its PID is never taskkilled, at the Stop or at the end of the wait.
    assert.deepEqual(events, []);
    tool().grandchildEnds();
    // The recording then ends its own way (here: nothing was captured); the stop-failed report is gone either way.
    await wait(() => engine.jobs[0].code !== 'stop-failed');
    await wait(() => ['done', 'error'].includes(engine.jobs[0].status));
    assert.notEqual(engine.jobs[0].error, SENTENCE);
    await engine.close();
  } finally { [console.warn, console.error] = quiet; }
});

test('a saved "could not be stopped" report is dropped when the jobs are loaded at start-up', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mk-stopfail-'));
  const data = path.join(directory, 'data'); fs.mkdirSync(data);
  const base = { url: 'https://snap.test/v', title: 'Clip', site: 'x', heights: [], hasAudio: true, hasVideo: true, format: 'mp4', quality: 0, progress: 40, directory, createdAt: new Date().toISOString() };
  fs.writeFileSync(path.join(data, 'state.json'), JSON.stringify({ directory, jobs: [
    { ...base, id: 'a', jobId: '00000000-0000-4000-8000-000000000001', status: 'cancelled', code: 'stop-failed', error: SENTENCE },
    { ...base, id: 'b', jobId: '00000000-0000-4000-8000-000000000002', status: 'paused', code: 'stop-failed', error: SENTENCE },
    { ...base, id: 'c', jobId: '00000000-0000-4000-8000-000000000003', status: 'error', code: 'failed', error: 'Other' }] }));
  const engine = new Engine({ data, downloads: directory, tools: directory });
  const [a, b, c] = engine.jobs;
  assert.equal(a.code, undefined); assert.equal(a.error, undefined); assert.equal(a.status, 'cancelled');
  assert.equal(b.code, undefined); assert.equal(b.error, undefined); assert.equal(b.status, 'paused');
  assert.equal(c.code, 'failed'); assert.equal(c.error, 'Other');
});

test('the window shows the sentence only for the stop-failed key, never for any other job.error', () => {
  assert.equal(stopFailedText({ code: 'stop-failed', error: SENTENCE }), SENTENCE);
  // A cancelled job that was reconnecting keeps its old error: not shown.
  assert.equal(stopFailedText({ error: ENGINE_TEXT['job-reconnecting'] }), undefined);
  assert.equal(stopFailedText({ code: 'failed', error: 'x' }), undefined);
});

test('the extension panel matches the stop-failed key only, never any other job.error', () => {
  assert.equal(D.stopFailed({ status: 'paused', code: 'stop-failed', error: SENTENCE }), true);
  assert.equal(D.stopFailed({ status: 'downloading', live: true, code: 'stop-failed', error: SENTENCE }), true);
  assert.equal(D.stopFailed({ status: 'paused', error: 'Reconnecting' }), false);
  assert.equal(D.stopFailed(null), false);
});

const render = (job: any) => Server.renderToStaticMarkup(React.createElement(JobRow, { job, act: async () => {}, previewUrl: undefined, onPreview: () => {}, onSignIn: () => {} }));
const rowJob = (extra: any) => ({ jobId: '00000000-0000-4000-8000-000000000009', id: 'v', url: 'https://snap.test/v', title: 'Clip', site: 'x', heights: [], hasAudio: true, hasVideo: true, format: 'mp4', quality: 0, progress: 40, directory: 'C:/d', createdAt: '2026-12-06T00:00:00Z', ...extra });
test('the window row says the tool could not be stopped on cancelled, paused and recording rows with the key', () => {
  for (const extra of [{ status: 'cancelled' }, { status: 'paused' }, { status: 'downloading', live: true, elapsed: 5 }]) {
    const html = render(rowJob({ ...extra, code: 'stop-failed', error: SENTENCE }));
    assert.ok(html.includes(SENTENCE), `${extra.status}: ${html}`);
  }
  // Without the key, the same rows show their usual status, never job.error.
  const cancelled = render(rowJob({ status: 'cancelled', error: ENGINE_TEXT['job-reconnecting'] }));
  assert.ok(!cancelled.includes(ENGINE_TEXT['job-reconnecting']) && cancelled.includes('Cancelled'), cancelled);
  assert.ok(!render(rowJob({ status: 'paused', error: SENTENCE })).includes(SENTENCE));
  assert.ok(render(rowJob({ status: 'downloading', live: true, elapsed: 5 })).includes('Recording'));
});
