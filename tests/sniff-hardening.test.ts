import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyResponse, extractFromHtml, isPrivateHost, isVariantPlaylist, rankCandidates, refererFor, sameSite, toolTargetVerdict, type Candidate } from '../electron/sniff-rules';

const timed = <T>(run: () => T): { value: T; ms: number } => { const start = performance.now(); const value = run(); return { value, ms: performance.now() - start }; };

// ---- no super-linear scan on page input
test('classifyResponse on a 100 KB path returns at once and offers nothing', () => {
  const { value, ms } = timed(() => classifyResponse({ url: `https://cdn.example/${'_seg'.repeat(25_000)}x.mp4`, type: 'media', mime: 'video/mp4', bytes: 10_000_000 }));
  assert.equal(value, null);
  assert.ok(ms < 500, `${ms} ms`);
  const digits = timed(() => classifyResponse({ url: `https://cdn.example/seg${'1'.repeat(100_000)}/a`, type: 'media', mime: 'video/mp4', bytes: 10_000_000 }));
  assert.equal(digits.value, null);
  assert.ok(digits.ms < 500, `${digits.ms} ms`);
});
test('segment names are still refused and full files still offered after the rewrite', () => {
  assert.equal(classifyResponse({ url: 'https://cdn.example/v/seg-12.mp4', type: 'media', mime: 'video/mp4', bytes: 5_000_000 }), null);
  assert.equal(classifyResponse({ url: 'https://cdn.example/v/chunk_3_video.m4v', type: 'media', mime: 'video/mp4', bytes: 5_000_000 }), null);
  assert.equal(classifyResponse({ url: 'https://cdn.example/v/movie.mp4', type: 'media', mime: 'video/mp4', bytes: 5_000_000 }), 'file');
});
test('rankCandidates on 300 candidates with 2000-digit names is fast and keeps the same order rules', () => {
  const list: Candidate[] = Array.from({ length: 300 }, (_, i) => ({ url: `https://cdn.example/media_${String(i).padStart(2000, '1')}-x.m3u8`, referer: '', kind: 'media', seq: i }));
  const { value, ms } = timed(() => rankCandidates(list));
  assert.ok(ms < 500, `${ms} ms`);
  assert.equal(value.length, 8);
  // Over the cap: dropped, never scanned.
  assert.deepEqual(rankCandidates([{ url: `https://cdn.example/media_${'1'.repeat(3000)}.m3u8`, referer: '', kind: 'media', seq: 0 }]), []);
  assert.equal(isVariantPlaylist('https://cdn.example/hls/chunklist_w12345_b800000.m3u8'), true);
  assert.equal(isVariantPlaylist('https://cdn.example/hls/media_abc.m3u8'), false);
  assert.equal(isVariantPlaylist('https://cdn.example/hls/stream_video_1.m3u8'), true);
});
test('scan of ~3 MB of repeated JSON-LD script tags is linear, closed or not', () => {
  const tag = '<script type="application/ld+json">';
  const open = tag.repeat(Math.ceil(3_000_000 / tag.length));
  const unclosed = timed(() => extractFromHtml(open, 'https://site.example/p'));
  assert.ok(unclosed.ms < 500, `unclosed ${unclosed.ms} ms`);
  const closed = timed(() => extractFromHtml(`${open}</script>`, 'https://site.example/p'));
  assert.ok(closed.ms < 500, `closed ${closed.ms} ms`);
  const nested = timed(() => extractFromHtml('<meta '.repeat(500_000) + '>', 'https://site.example/p'));
  assert.ok(nested.ms < 500, `nested tags ${nested.ms} ms`);
});
test('several JSON-LD scripts are all still read', () => {
  const ld = (url: string) => `<script type="application/ld+json">{"@type":"VideoObject","contentUrl":"${url}"}</script>`;
  const found = extractFromHtml(`<html>${ld('https://cdn.example/a.mp4')}<p>x</p>${ld('https://cdn.example/b.mp4')}</html>`, 'https://site.example/p');
  assert.deepEqual(found.map(item => item.url), ['https://cdn.example/a.mp4', 'https://cdn.example/b.mp4']);
});

// ---- referer rule
test('refererFor: no fragment, origin only across origins, nothing from https to http', () => {
  assert.equal(refererFor('https://news.example/story/1?x=2#comments', 'https://news.example/v.m3u8'), 'https://news.example/story/1?x=2');
  assert.equal(refererFor('https://news.example/story/1?token=secret#c', 'https://cdn.other/v.m3u8'), 'https://news.example/');
  assert.equal(refererFor('https://news.example/story/1', 'http://news.example/v.mp4'), undefined);
  assert.equal(refererFor('https://news.example/story/1', 'http://cdn.other/v.mp4'), undefined);
  assert.equal(refererFor('http://news.example/story/1', 'https://cdn.other/v.mp4'), 'http://news.example/');
  assert.equal(refererFor('https://news.example:8443/a', 'https://news.example/v.mp4'), 'https://news.example:8443/');
  assert.equal(refererFor('', 'https://cdn.other/v.mp4'), undefined);
});

// ---- tool targets
test('toolTargetVerdict refuses private literals in every spelling without a lookup', async () => {
  let lookups = 0;
  const lookup = async () => { lookups++; return [{ address: '93.184.216.34' }]; };
  for (const url of ['http://127.0.0.1/a', 'http://2130706433/a', 'http://0177.0.0.1/a', 'http://0x7f.1/a', 'http://0x7f000001/a', 'http://[::1]/a', 'http://[::ffff:127.0.0.1]/a',
    'http://[::ffff:192.168.1.1]/a', 'http://[fe80::1]/a', 'http://[fd12::1]/a', 'http://100.64.1.1/a', 'http://169.254.169.254/a', 'http://10.1.2.3/a', 'http://[::7f00:1]/a',
    'http://[64:ff9b::a00:1]/a', 'http://0.0.0.0/a', 'http://localhost/a', 'http://router/a', 'ftp://cdn.example/a', 'file:///c:/x'])
    assert.equal(await toolTargetVerdict(url, lookup), 'refused', url);
  assert.equal(lookups, 0);
  assert.equal(await toolTargetVerdict('https://93.184.216.34/a', lookup), 'public');
  assert.equal(await toolTargetVerdict('https://[2606:2800:220:1::1]/a', lookup), 'public');
});
test('toolTargetVerdict resolves names: one private address refuses, a failed or empty lookup is unknown', async () => {
  const answers = (list: string[]) => async () => list.map(address => ({ address }));
  assert.equal(await toolTargetVerdict('https://cdn.example/a', answers(['93.184.216.34'])), 'public');
  assert.equal(await toolTargetVerdict('https://cdn.example/a', answers(['93.184.216.34', '192.168.0.10'])), 'refused');
  assert.equal(await toolTargetVerdict('https://cdn.example/a', answers(['::ffff:10.0.0.1'])), 'refused');
  assert.equal(await toolTargetVerdict('https://cdn.example/a', answers([])), 'unknown');
  assert.equal(await toolTargetVerdict('https://cdn.example/a', async () => { throw new Error('ENOTFOUND'); }), 'unknown');
  assert.equal(await toolTargetVerdict('https://cdn.example/a', () => new Promise(() => {}), 20), 'unknown');
  assert.equal(isPrivateHost('224.0.0.1'), true);
  assert.equal(isPrivateHost('ff02::1'), true);
});

// ---- same site
test('sameSite: same host or a subdomain of the registrable domain, country suffixes kept whole', () => {
  assert.equal(sameSite('https://www.example.com/p', 'https://cdn.example.com/v'), true);
  assert.equal(sameSite('https://example.com/p', 'https://a.b.example.com/v'), true);
  assert.equal(sameSite('https://news.example.co.uk/p', 'https://media.example.co.uk/v'), true);
  assert.equal(sameSite('https://www.example.com.au/p', 'https://cdn.example.com.au/v'), true);
  assert.equal(sameSite('https://www.example.com/p', 'https://www.youtube.com/watch?v=x'), false);
  assert.equal(sameSite('https://a.co.uk/p', 'https://b.co.uk/v'), false);
  assert.equal(sameSite('https://site.com.au/p', 'https://other.com.au/v'), false);
  assert.equal(sameSite('https://example.com/p', 'https://example.com.evil.net/v'), false);
  assert.equal(sameSite('https://1.2.3.4/p', 'https://5.2.3.4/v'), false);
});

test('isPrivateHost: a home address in the clothes of a public one', () => {
  for (const host of ['localhost..', '[64:ff9b:1::7f00:1]', '[2002:7f00:1::]', '[2002:c0a8:101::1]']) assert.equal(isPrivateHost(host), true, host);
  for (const host of ['[2002:808:808::1]', '[2606:4700::1111]', 'example.com.']) assert.equal(isPrivateHost(host), false, host);
});
