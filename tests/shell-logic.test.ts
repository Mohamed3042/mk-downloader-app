import test from 'node:test';
import assert from 'node:assert/strict';
import { platformOf, firstRunLogin, loginView, shouldNotify, shouldOfferMove, closeHintDue, capClipboard, CLIPBOARD_LIMIT, checkFailure } from '../electron/shell-logic';

test('platformOf: Windows is win, everything else takes the Mac branch', () => {
  assert.equal(platformOf('win32'), 'win');
  assert.equal(platformOf('darwin'), 'mac');
});

test('first packaged run turns startup on; a corrupt file or a stored answer or an unpackaged run does not', () => {
  assert.equal(firstRunLogin({ registers: true, choice: undefined, wasCorrupt: false }), true);
  assert.equal(firstRunLogin({ registers: true, choice: undefined, wasCorrupt: true }), false);
  assert.equal(firstRunLogin({ registers: true, choice: false, wasCorrupt: false }), false);
  assert.equal(firstRunLogin({ registers: true, choice: true, wasCorrupt: false }), false);
  assert.equal(firstRunLogin({ registers: false, choice: undefined, wasCorrupt: false }), false);
});

test('Windows login view follows the system and names the block only when the person wants it on', () => {
  const base = { platform: 'win' as const, registers: true, temporary: false };
  assert.deepEqual(loginView({ ...base, choice: true, osEnabled: true }), { openAtLogin: true });
  assert.deepEqual(loginView({ ...base, choice: true, osEnabled: false }), { openAtLogin: false, blocked: 'login-blocked-win' });
  assert.deepEqual(loginView({ ...base, choice: false, osEnabled: false }), { openAtLogin: false, blocked: undefined });
  assert.deepEqual(loginView({ ...base, choice: undefined, osEnabled: false }), { openAtLogin: false, blocked: undefined });
});

test('Mac login view: the agent file decides; a temporary path asks to move the app first', () => {
  const base = { platform: 'mac' as const, registers: true };
  assert.deepEqual(loginView({ ...base, choice: true, osEnabled: true, temporary: false }), { openAtLogin: true });
  assert.deepEqual(loginView({ ...base, choice: true, osEnabled: false, temporary: true }), { openAtLogin: false, blocked: 'login-move-first' });
  assert.deepEqual(loginView({ ...base, choice: true, osEnabled: false, temporary: false }), { openAtLogin: false, blocked: undefined });
  assert.deepEqual(loginView({ ...base, choice: false, osEnabled: false, temporary: true }), { openAtLogin: false, blocked: undefined });
});

test('a run that registers nothing shows the stored choice (on unless switched off)', () => {
  for (const platform of ['win', 'mac'] as const) {
    assert.deepEqual(loginView({ platform, registers: false, choice: undefined, osEnabled: false, temporary: false }), { openAtLogin: true });
    assert.deepEqual(loginView({ platform, registers: false, choice: false, osEnabled: true, temporary: false }), { openAtLogin: false });
  }
});

test('notifications: finished jobs only, browser jobs always, others only when the window is not in front', () => {
  assert.equal(shouldNotify({ status: 'done', windowFocused: false }), true);
  assert.equal(shouldNotify({ status: 'error', windowFocused: false }), true);
  assert.equal(shouldNotify({ status: 'done', windowFocused: true }), false);
  assert.equal(shouldNotify({ status: 'error', windowFocused: true }), false);
  assert.equal(shouldNotify({ status: 'done', fromBrowser: true, windowFocused: true }), true);
  for (const status of ['cancelled', 'paused', 'interrupted', 'downloading', 'queued'] as const) assert.equal(shouldNotify({ status, fromBrowser: true, windowFocused: false }), false, status);
});

test('the move-to-Applications offer: Mac, packaged, real run, outside /Applications, visible start, not declined', () => {
  const ask = { platform: 'mac' as const, packaged: true, registers: true, inApplications: false, hidden: false, declined: false };
  assert.equal(shouldOfferMove(ask), true);
  for (const change of [{ platform: 'win' as const }, { packaged: false }, { registers: false }, { inApplications: true }, { hidden: true }, { declined: true }]) assert.equal(shouldOfferMove({ ...ask, ...change }), false, JSON.stringify(change));
});

test('the close hint shows once and never while quitting', () => {
  assert.equal(closeHintDue({ closeHintShown: false, quitting: false }), true);
  assert.equal(closeHintDue({ closeHintShown: true, quitting: false }), false);
  assert.equal(closeHintDue({ closeHintShown: false, quitting: true }), false);
});

test('clipboard text is capped at 20 000 characters', () => {
  assert.equal(CLIPBOARD_LIMIT, 20000);
  assert.equal(capClipboard('abc'), 'abc');
  assert.equal(capClipboard('x'.repeat(30000)).length, 20000);
  assert.equal(capClipboard('x'.repeat(20000)).length, 20000);
});

test('checkFailure keeps the sentence, a known code and the raw detail, and drops anything else', () => {
  const error = Object.assign(new Error('This site needs you to be signed in.'), { code: 'needs-session', detail: 'ERROR: [youtube] Sign in to confirm' });
  assert.deepEqual(checkFailure(error), { ok: false, error: 'This site needs you to be signed in.', code: 'needs-session', detail: 'ERROR: [youtube] Sign in to confirm' });
  assert.deepEqual(checkFailure(new Error('plain')), { ok: false, error: 'plain' });
  assert.deepEqual(checkFailure(Object.assign(new Error('x'), { code: 'ENOENT', detail: 5 })), { ok: false, error: 'x' });
  assert.deepEqual(checkFailure('text only'), { ok: false, error: 'text only' });
  assert.deepEqual(checkFailure(undefined), { ok: false, error: 'undefined' });
});

import { shouldReadPage, CheckGate } from '../electron/shell-logic';

test('shouldReadPage: only an unsupported web page is handed to the page reader', () => {
  const page = 'https://news.example.com/video/story-1';
  assert.equal(shouldReadPage({ url: page, code: 'unsupported' }), true);
  for (const code of ['needs-session', 'protected', 'not-media', 'not-ready', 'failed', undefined] as const) assert.equal(shouldReadPage({ url: page, code }), false, String(code));
});

test('shouldReadPage: never for a DRM service, whatever the failure code', () => {
  for (const url of ['https://play.anghami.com/song/1234567', 'https://shahid.mbc.net/en/home', 'https://www.netflix.com/title/1', 'https://music.apple.com/us/album/x', 'https://www.max.com/', 'https://www.hulu.com/watch/1']) assert.equal(shouldReadPage({ url, code: 'unsupported' }), false, url);
  assert.equal(shouldReadPage({ url: 'https://www.apple.com/newsroom/', code: 'unsupported' }), true);
});

test('shouldReadPage: never for direct media files, managed sites, non-web or private targets', () => {
  const read = (url: string, extra = {}) => shouldReadPage({ url, code: 'unsupported', ...extra });
  assert.equal(read('https://cdn.example.com/a/clip.mp4?x=1'), false);
  assert.equal(read('https://cdn.example.com/live/master.m3u8'), false);
  assert.equal(read('https://cdn.example.com/song.MP3'), false);
  assert.equal(read('https://cdn.example.com/page.html'), true);
  for (const host of ['www.youtube.com', 'youtu.be', 'm.youtube.com', 'www.tiktok.com', 'vm.tiktok.com', 'x.com', 'twitter.com', 'mobile.twitter.com', 'www.instagram.com', 'www.facebook.com', 'fb.watch', 'old.reddit.com', 'vimeo.com', 'player.vimeo.com', 'www.twitch.tv', 'www.dailymotion.com', 'soundcloud.com', 'www.bilibili.com', 'b23.tv']) assert.equal(read(`https://${host}/watch/1`), false, host);
  // A look-alike host is not the managed site.
  assert.equal(read('https://notyoutube.com/watch'), true);
  assert.equal(read('https://youtube.com.evil.example/watch'), true);
  assert.equal(read('ftp://example.com/video'), false);
  assert.equal(read('not a url'), false);
  assert.equal(read('http://127.0.0.1:8080/page'), false);
  assert.equal(read('http://192.168.1.5/page'), false);
  assert.equal(read('http://127.0.0.1:8080/page', { allowPrivate: true }), true);
});

test('CheckGate: one run per link shared by repeated checks, aborted when every asker has left or the app closes', async () => {
  const gate = new CheckGate();
  let starts = 0;
  const signals: AbortSignal[] = [];
  const releases: ((value: string) => void)[] = [];
  const release = (value: string) => releases.splice(0).forEach(done => done(value));
  const work = (signal: AbortSignal) => { starts++; signals.push(signal); return new Promise<string>(resolve => { releases.push(resolve); }); };
  const first = gate.run('https://a.example/p', 'k1', work);
  const second = gate.run('https://a.example/p', 'k2', work);
  assert.equal(starts, 1);
  gate.leave('k1');
  assert.equal(signals[0].aborted, false, 'k2 still waits');
  release('done');
  assert.equal(await first, 'done');
  assert.equal(await second, 'done');
  // Finished: the same link starts a fresh run.
  const third = gate.run('https://a.example/p', 'k3', work);
  assert.equal(starts, 2);
  gate.leave('k3');
  assert.equal(signals[1].aborted, true);
  release('late');
  await third;
  const fourth = gate.run('https://a.example/p', 'k4', work);
  assert.equal(starts, 3);
  const other = gate.run('https://b.example/p', 'k5', work);
  assert.equal(starts, 4);
  gate.abortAll();
  assert.equal(signals[2].aborted, true);
  assert.equal(signals[3].aborted, true);
  release('x');
  await Promise.all([fourth, other]);
  gate.leave('unknown');
});

import { CheckLedger } from '../electron/shell-logic';

test('shouldReadPage: the engine\'s playlist refusal is final, not an unreadable page', () => {
  const album = 'https://artist.bandcamp.com/album/some-album';
  assert.equal(shouldReadPage({ url: album, code: 'unsupported' }), true);
  assert.equal(shouldReadPage({ url: album, code: 'unsupported', playlist: true }), false);
});

test('CheckLedger: a cancel that arrives before the check starts stops it from ever starting', () => {
  const ledger = new CheckLedger();
  ledger.cancel('d1');
  assert.equal(ledger.begin('d1'), false);
  // The early cancel is used up by that one begin.
  assert.equal(ledger.begin('d1'), true);
  ledger.end('d1');
});

test('CheckLedger: a cancel during a check is seen by the handler and cleared at the end', () => {
  const ledger = new CheckLedger();
  assert.equal(ledger.begin('d2'), true);
  assert.equal(ledger.cancelled('d2'), false);
  ledger.cancel('d2');
  assert.equal(ledger.cancelled('d2'), true);
  ledger.end('d2');
  assert.equal(ledger.cancelled('d2'), false);
});

test('CheckLedger: cancelAll (window closed) cancels every open check; early cancels stay bounded', () => {
  const ledger = new CheckLedger();
  ledger.begin('a'); ledger.begin('b');
  ledger.cancelAll();
  assert.equal(ledger.cancelled('a') && ledger.cancelled('b'), true);
  for (let i = 0; i < 1000; i++) ledger.cancel(`early-${i}`);
  assert.equal(ledger.begin('early-0'), true, 'oldest early cancel was dropped');
  assert.equal(ledger.begin('early-999'), false);
});
