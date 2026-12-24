import test from 'node:test';
import assert from 'node:assert/strict';
import { STRINGS, translate, makeT } from '../src/strings';
import { clock, duration, folderLabel, linksIn, percent, pickQuality, prettyTitle, progressLine, retrySeconds, shortDate, sizeText, sortJobs, speedText, timeLeft } from '../src/format';
import type { Job } from '../src/types';

const t = makeT('en', 'win');

test('every English string is filled and placeholders are filled from values', () => {
  for (const [key, entry] of Object.entries(STRINGS)) {
    const texts = typeof entry === 'string' ? [entry] : [entry.win, entry.mac];
    for (const text of texts) assert.ok(text.trim().length > 0, key);
  }
  assert.equal(translate('paused-at', 'en', 'win', { percent: 43 }), 'Paused at 43%');
  assert.equal(translate('paused-at', 'en', 'win'), 'Paused at {percent}%');
});

test('Arabic falls back to English for a key its table lacks, and an Arabic table wins when it has the key', () => {
  assert.equal(translate('paste', 'ar', 'win', undefined, {}), 'Paste');
  assert.equal(translate('paste', 'ar', 'win'), 'لصق');
  assert.equal(translate('paste', 'ar', 'win', undefined, { paste: 'لصق' }), 'لصق');
  assert.equal(translate('paste', 'en', 'win', undefined, { paste: 'لصق' }), 'Paste');
});

test('platform words follow the platform', () => {
  assert.equal(translate('open-at-login', 'en', 'win'), 'Start with Windows');
  assert.equal(translate('open-at-login', 'en', 'mac'), 'Open at login');
});

test('speed is KB/s under 1 MB/s and MB/s above', () => {
  assert.equal(speedText(t, 850 * 1024), '850 KB/s');
  assert.equal(speedText(t, 150000), '146 KB/s');
  assert.equal(speedText(t, 2.5 * 1048576), '2.5 MB/s');
  assert.equal(speedText(t, 1048576), '1.0 MB/s');
});

test('time left reads like a person says it', () => {
  assert.equal(timeLeft(t, 12), 'less than a minute');
  assert.equal(timeLeft(t, 59), 'less than a minute');
  assert.equal(timeLeft(t, 61), '2 min left');
  assert.equal(timeLeft(t, 120), '2 min left');
  assert.equal(timeLeft(t, 3600 + 125), '1 h 3 min left');
  assert.equal(timeLeft(t, 3600), '1 h left');
  assert.equal(timeLeft(t, 7199), '2 h left');
  assert.equal(timeLeft(t, 7200), '2 h left');
  assert.equal(timeLeft(t, 3601), '1 h 1 min left');
});

test('progress line joins only what is known', () => {
  assert.equal(progressLine(t, { progress: 43.6, speedBps: 850 * 1024, etaSeconds: 130 } as Job), '43% · 850 KB/s · 3 min left');
  assert.equal(progressLine(t, { progress: 43, speedBps: 2.46 * 1048576, etaSeconds: 40 } as Job), '43% · 2.5 MB/s · less than a minute');
  assert.equal(progressLine(t, { progress: 43, speed: '0.8 MB/s', eta: '130s left' } as Job), '43%');
  assert.equal(progressLine(t, { progress: 10 } as Job), '10%');
});

test('sizes', () => {
  assert.equal(sizeText(t, 412 * 1048576), '412 MB');
  assert.equal(sizeText(t, 5.25 * 1048576), '5.3 MB');
  assert.equal(sizeText(t, 900 * 1024), '900 KB');
  assert.equal(sizeText(t, 1.5 * 1073741824), '1.5 GB');
});

test('clock and duration', () => {
  assert.equal(clock(65), '1:05');
  assert.equal(clock(3725), '1:02:05');
  assert.equal(duration(undefined), undefined);
  assert.equal(duration(245), '4:05');
  assert.equal(percent(43.9), 43);
  assert.equal(percent(140), 100);
  assert.equal(percent(Number.NaN), 0);
});

test('links are found one per line or in running text, without repeats', () => {
  assert.deepEqual(linksIn('https://a.example/1\nhttps://a.example/1\n  http://b.example/x?y=1  '), ['https://a.example/1', 'http://b.example/x?y=1']);
  assert.deepEqual(linksIn('watch this: https://youtu.be/abc, it is good'), ['https://youtu.be/abc']);
  assert.deepEqual(linksIn('not a link'), []);
  assert.deepEqual(linksIn('ftp://x.example/file'), []);
});

test('the default quality picks the nearest available at or below it', () => {
  assert.equal(pickQuality([1080, 720, 360], 0), 1080);
  assert.equal(pickQuality([1080, 720, 360], 720), 720);
  assert.equal(pickQuality([1080, 720, 360], 480), 360);
  assert.equal(pickQuality([1080, 720], 240), 720);
  assert.equal(pickQuality([], 720), 0);
});

test('the save folder shows its last two names', () => {
  assert.equal(folderLabel('C:\\Users\\Someone\\Downloads\\MK Downloader'), 'Downloads › MK Downloader');
  assert.equal(folderLabel('/Users/someone/Movies'), 'someone › Movies');
  assert.equal(folderLabel('D:\\'), 'D:');
  assert.equal(folderLabel(''), '');
});

test('a file-name title reads as words; a real title is left alone', () => {
  assert.equal(prettyTitle('Quick_clip_birthday_toast'), 'Quick clip birthday toast');
  assert.equal(prettyTitle('My_Vlog - day_2'), 'My_Vlog - day_2');
  assert.equal(prettyTitle('سهرة_العيد'), 'سهرة العيد');
  assert.equal(prettyTitle('master'), 'master');
});

test('short dates', () => {
  assert.equal(shortDate('2026-11-03T10:00:00Z', 'en'), '3 Nov');
  assert.match(shortDate('2026-11-03T10:00:00Z', 'ar'), /^3 /);
  assert.equal(shortDate('nonsense', 'en'), '');
});

test('retry countdown never goes below zero', () => {
  assert.equal(retrySeconds(10_000 + 29_200, 10_000), 30);
  assert.equal(retrySeconds(5_000, 10_000), 0);
  assert.equal(retrySeconds(undefined, 10_000), undefined);
});

test('running rows come first, then rows that need the user, then finished rows; order kept inside each', () => {
  const job = (jobId: string, status: Job['status']) => ({ jobId, status }) as Job;
  const sorted = sortJobs([job('a', 'done'), job('b', 'downloading'), job('c', 'error'), job('d', 'cancelled'), job('e', 'queued'), job('f', 'paused')]);
  assert.deepEqual(sorted.map(j => j.jobId), ['b', 'e', 'c', 'f', 'a', 'd']);
});
