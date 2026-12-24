import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { ENGINE_TEXT, ENGINE_TEXT_AR, localize, text } from '../electron/engine-text';
import { Engine } from '../electron/engine';

const FAKE: Record<string, string> = {
  'error-media-unavailable': 'AR: media unavailable',
  'tools-missing': 'AR: {name} is missing',
  'app-closing': 'AR: closing',
};

test('keys are kebab-case and unique, sentences are unique and non-empty', () => {
  const keys = Object.keys(ENGINE_TEXT), sentences = Object.values(ENGINE_TEXT);
  assert.ok(keys.length > 60);
  for (const key of keys) assert.match(key, /^[a-z]+(?:-[a-z0-9]+)*$/);
  assert.equal(new Set(keys).size, keys.length);
  assert.equal(new Set(sentences).size, sentences.length);
  for (const sentence of sentences) assert.ok(sentence.trim().length > 3);
  assert.ok(Object.isFrozen(ENGINE_TEXT));
});

test('an empty table changes nothing, and the real table translates', () => {
  assert.equal(localize(ENGINE_TEXT['app-closing'], 'ar', {}), ENGINE_TEXT['app-closing']);
  assert.equal(localize(ENGINE_TEXT['app-closing'], 'ar'), ENGINE_TEXT_AR['app-closing']);
  assert.equal(localize(text('tools-missing', {name: 'yt-dlp'}), 'ar'), ENGINE_TEXT_AR['tools-missing'].replace('{name}', 'yt-dlp'));
});

test('text fills placeholders and leaves unknown ones alone', () => {
  assert.equal(text('tools-missing', {name: 'ffmpeg'}), 'Bundled ffmpeg is missing (an antivirus may have removed it). Reinstall MK Downloader.');
  assert.equal(text('accounts-label-browser', {browser: 'firefox'}), 'firefox session');
  assert.equal(text('tools-broken'), 'Bundled {name} failed its integrity check. Reinstall MK Downloader.');
  assert.equal(text('app-closing'), 'The app is closing.');
});

test('the two sign-in sentences no longer say Accounts or session', () => {
  assert.equal(text('error-needs-signin'), 'This site needs you to be signed in.');
  assert.equal(text('error-needs-signin-help'), 'This site needs you to be signed in. Sign in to it in your browser and use the bubble, or add a sign-in in Settings.');
  for (const sentence of Object.values(ENGINE_TEXT)) assert.doesNotMatch(sentence, /Accounts|signed-in session/);
});

test('localize translates plain and placeholder sentences from an injected table', () => {
  assert.equal(localize(ENGINE_TEXT['error-media-unavailable'], 'ar', FAKE), 'AR: media unavailable');
  assert.equal(localize(text('tools-missing', {name: 'yt-dlp'}), 'ar', FAKE), 'AR: yt-dlp is missing');
  assert.equal(localize(text('tools-missing', {name: 'a (b).exe'}), 'ar', FAKE), 'AR: a (b).exe is missing');
});

test('localize leaves English, unknown text, raw tool text and odd input alone and never throws', () => {
  assert.equal(localize(ENGINE_TEXT['error-media-unavailable'], 'en', FAKE), ENGINE_TEXT['error-media-unavailable']);
  assert.equal(localize('ERROR: [x] 1: HTTP Error 500', 'ar', FAKE), 'ERROR: [x] 1: HTTP Error 500');
  assert.equal(localize('The app is closing. Really.', 'ar', FAKE), 'The app is closing. Really.');
  assert.equal(localize('', 'ar', FAKE), '');
  assert.equal(localize(undefined as any, 'ar', FAKE), undefined);
  assert.equal(localize(42 as any, 'ar', FAKE), 42);
  assert.equal(localize('x', 'ar', null as any), 'x');
  assert.equal(localize(ENGINE_TEXT['app-closing'], 'ar', {'app-closing': 5} as any), ENGINE_TEXT['app-closing']);
  assert.equal(localize('Bundled  is missing (an antivirus may have removed it). Reinstall MK Downloader.', 'ar', FAKE), 'Bundled  is missing (an antivirus may have removed it). Reinstall MK Downloader.');
});

// Messages that never reach a person are the only ones allowed to stay literal.
const INTERNAL = new Set([
  'Invalid history', // engine.ts constructor: caught at once, the person sees startup-history-unreadable
  'Unsupported redirect', // session-relay.ts: caught by the relay itself, answered as HTTP 502
  'Too many redirects', 'Private redirect', 'Too long', 'Unreadable list', // session-relay.ts: same
  'HTTP Error ${remote.status}', // session-relay.ts list(): worded like yt-dlp's own, so that the job retry reads it the same way
  'getaddrinfo EAI_AGAIN ${host}', // engine.ts refuseReaderTarget: a failed lookup, worded like the tools' own so classifyError and the job retry read it the same way
]);

test('no sentence is left as a literal in engine.ts, media.ts, accounts.ts or session-relay.ts', () => {
  const found: string[] = [];
  for (const file of ['engine.ts', 'media.ts', 'accounts.ts', 'session-relay.ts']) {
    const source = fs.readFileSync(path.join(process.cwd(), 'electron', file), 'utf8');
    const patterns = [
      /new Error\(\s*(['"`])((?:(?!\1)[^\\]|\\.)*)\1/g,
      /new CodedError\([^,()]+,\s*(['"`])((?:(?!\1)[^\\]|\\.)*)\1/g,
      /\b(?:error|startupError|transientError|errors|message)\s*[=:]\s*(['"`])((?:(?!\1)[^\\]|\\.)*)\1/g,
    ];
    for (const pattern of patterns) for (const match of source.matchAll(pattern)) {
      if (match[2].includes(' ') && !INTERNAL.has(match[2])) found.push(`${file}: ${match[0]}`);
    }
  }
  assert.deepEqual(found, []);
});

// --- What leaves the engine ---

function child() {
  const c: any = new EventEmitter();
  c.stdout = new PassThrough(); c.stderr = new PassThrough();
  c.finish = (code: number, message = '') => { if (c.done) return; c.done = true; if (message) c.stderr.write(message); c.stdout.end(); c.stderr.end(); setTimeout(() => c.emit('close', code), 5); };
  c.kill = () => c.finish(1);
  return c;
}
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mk-engine-text-'));
const wait = async (ok: () => boolean, limit = 10000) => { const start = Date.now(); while (!ok()) { if (Date.now() - start > limit) throw new Error('Timed out'); await new Promise(resolve => setTimeout(resolve, 10)); } };
const NOT_FOUND = 'ERROR: [youtube] abc: Video unavailable. This video is not available';

/** The real Arabic table, put back after a test that injects fake sentences. */
const REAL: Record<string, string> = {...ENGINE_TEXT_AR};

function rig(lang: {value: 'en' | 'ar'}) {
  const stub: any = () => { const c = child(); setTimeout(() => c.finish(1, NOT_FOUND), 0); return c; };
  const directory = temp();
  const engine = new Engine({data: path.join(directory, 'data'), downloads: path.join(directory, 'out'), tools: directory, spawn: stub, lang: () => lang.value});
  return {engine, directory, state: () => fs.readFileSync(path.join(directory, 'data', 'state.json'), 'utf8')};
}
const request = {url: 'https://site.test/watch/1', title: 'Page', format: 'mp4' as const, quality: 720};

test('a failed job reads Arabic in snapshot and change events while state.json holds English', async () => {
  Object.assign(ENGINE_TEXT_AR, FAKE);
  try {
    const lang = {value: 'ar' as 'en' | 'ar'};
    const {engine, state} = rig(lang);
    const events: any[] = [];
    engine.on('change', snapshot => events.push(snapshot));
    const finished: any[] = [];
    engine.on('finished', job => finished.push(job));
    engine.enqueueDirect(request);
    await wait(() => engine.jobs[0].status === 'error' && finished.length === 1);
    await wait(() => (engine as any).active.size === 0);
    assert.equal(engine.jobs[0].error, ENGINE_TEXT['error-media-unavailable']);
    assert.equal(engine.snapshot().jobs[0].error, 'AR: media unavailable');
    assert.equal(finished[0].error, 'AR: media unavailable');
    assert.equal(engine.jobView(engine.jobs[0].jobId)!.error, 'AR: media unavailable');
    assert.equal(engine.jobViews()[0].error, 'AR: media unavailable');
    assert.equal(events.at(-1).jobs[0].error, 'AR: media unavailable');
    assert.ok(state().includes(ENGINE_TEXT['error-media-unavailable']));
    assert.ok(!state().includes('AR:'));
    assert.equal(engine.jobs[0].error, ENGINE_TEXT['error-media-unavailable'], 'the stored job is never touched');

    lang.value = 'en';
    const before = events.length;
    engine.refreshLanguage();
    assert.equal(events.length, before + 1);
    assert.equal(events.at(-1).jobs[0].error, ENGINE_TEXT['error-media-unavailable']);
    assert.equal(engine.snapshot().jobs[0], engine.jobs[0], 'English hands out the stored job itself');
    lang.value = 'ar';
    engine.refreshLanguage();
    assert.equal(events.at(-1).jobs[0].error, 'AR: media unavailable');
    await engine.close();
  } finally { for (const key of Object.keys(FAKE)) if (key in REAL) ENGINE_TEXT_AR[key] = REAL[key]; else delete ENGINE_TEXT_AR[key]; }
});

test('the start-up notice is localized in the snapshot and stays English in the engine', () => {
  Object.assign(ENGINE_TEXT_AR, FAKE);
  try {
    const lang = {value: 'ar' as 'en' | 'ar'};
    const {engine} = rig(lang);
    engine.startupError = text('tools-missing', {name: 'ffmpeg'});
    assert.equal(engine.snapshot().startupError, 'AR: ffmpeg is missing');
    assert.equal(engine.startupError, 'Bundled ffmpeg is missing (an antivirus may have removed it). Reinstall MK Downloader.');
    engine.startupError = 'some raw tool text';
    assert.equal(engine.snapshot().startupError, 'some raw tool text');
    engine.startupError = undefined;
    assert.equal(engine.snapshot().startupError, undefined);
  } finally { for (const key of Object.keys(FAKE)) if (key in REAL) ENGINE_TEXT_AR[key] = REAL[key]; else delete ENGINE_TEXT_AR[key]; }
});

test('an inspect failure carries an Arabic message, its code and the raw detail', async () => {
  Object.assign(ENGINE_TEXT_AR, FAKE);
  try {
    const lang = {value: 'ar' as 'en' | 'ar'};
    const {engine} = rig(lang);
    const failure: any = await engine.inspect('https://site.test/watch/1').then(() => undefined, error => error);
    assert.equal(failure.message, 'AR: media unavailable');
    assert.match(failure.detail, /Video unavailable/);
    const page: any = await engine.inspectPage({pageUrl: 'https://site.test/watch/1'}).then(() => undefined, error => error);
    assert.equal(page.message, 'AR: media unavailable');
    assert.equal(page.code, 'failed');
    assert.match(page.detail, /Video unavailable/);
    await engine.close();
    const closing: any = await engine.inspect('https://site.test/watch/2').then(() => undefined, error => error);
    assert.equal(closing.message, 'AR: closing');
    assert.throws(() => engine.enqueueDirect(request), (error: any) => error.message === 'AR: closing');
    lang.value = 'en';
    assert.throws(() => engine.enqueueDirect(request), (error: any) => error.message === 'The app is closing.');
  } finally { for (const key of Object.keys(FAKE)) if (key in REAL) ENGINE_TEXT_AR[key] = REAL[key]; else delete ENGINE_TEXT_AR[key]; }
});

test('by default the engine speaks English and a throwing lang is English', async () => {
  Object.assign(ENGINE_TEXT_AR, FAKE);
  try {
    const directory = temp();
    const engine = new Engine({data: path.join(directory, 'data'), downloads: path.join(directory, 'out'), tools: directory});
    await engine.close();
    assert.throws(() => engine.enqueueDirect(request), (error: any) => error.message === 'The app is closing.');
    const broken = new Engine({data: path.join(directory, 'data2'), downloads: path.join(directory, 'out'), tools: directory, lang: () => { throw new Error('no settings yet'); }});
    await broken.close();
    assert.throws(() => broken.enqueueDirect(request), (error: any) => error.message === 'The app is closing.');
  } finally { for (const key of Object.keys(FAKE)) if (key in REAL) ENGINE_TEXT_AR[key] = REAL[key]; else delete ENGINE_TEXT_AR[key]; }
});
