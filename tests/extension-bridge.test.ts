import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
// @ts-expect-error plain JS test helper with no typings
import { startFakeBridge, EXTENSION_ID } from '../scripts/extension-fake-bridge.mjs';
// @ts-expect-error plain JS shared with the extension, no typings
await import('../extension/lib/pairing.js');
const P = (globalThis as any).MKPairing;

const ORIGIN = `chrome-extension://${EXTENSION_ID}`;
const KEY = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';

function keyFile(key = KEY) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mk-fake-key-'));
  const file = path.join(dir, 'pairing.json');
  fs.writeFileSync(file, JSON.stringify({ v: 1, key }));
  return file;
}

/* Raw http, because fetch refuses to set Host and Origin by hand. */
function send(port: number, { method = 'POST', path = '/v1/hello', headers = {}, body = '{}' }: any) {
  return new Promise<{ status: number; text: string; headers: any }>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      let text = '';
      res.on('data', (part) => { text += part; });
      res.on('end', () => resolve({ status: res.statusCode!, text, headers: res.headers }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

/* A signed call, the way bridge v2 wants every route except hello. */
async function signed(port: number, path: string, body: unknown) {
  const raw = JSON.stringify(body);
  const headers = { Host: `127.0.0.1:${port}`, Origin: ORIGIN, 'Content-Type': 'application/json', 'X-MK-Auth': await P.authHeader(KEY, path, raw) };
  return JSON.parse((await send(port, { headers, path, body: raw })).text);
}

test('the fake bridge enforces the contract the extension must pass', async () => {
  const bridge = await startFakeBridge({ port: 0, keyFile: keyFile() });
  const good = { Host: `127.0.0.1:${bridge.port}`, Origin: ORIGIN, 'Content-Type': 'application/json' };
  try {
    const ok = await send(bridge.port, { headers: good });
    assert.equal(ok.status, 200);
    assert.equal(JSON.parse(ok.text).product, 'MK Downloader');
    assert.equal(ok.headers['access-control-allow-origin'], undefined, 'no CORS headers');
    assert.equal((await send(bridge.port, { headers: { ...good, Host: `localhost:${bridge.port}` } })).status, 200);
    assert.equal((await send(bridge.port, { headers: { ...good, 'Content-Type': 'application/json; charset=utf-8' } })).status, 200);
    for (const headers of [
      { ...good, Origin: 'https://evil.example' },
      { ...good, Origin: 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' },
      { ...good, Origin: undefined },
      { ...good, Host: `evil.example:${bridge.port}` },
      { ...good, 'Content-Type': 'text/plain' }
    ]) {
      const clean = Object.fromEntries(Object.entries(headers).filter(([, value]) => value !== undefined));
      const blocked = await send(bridge.port, { headers: clean });
      assert.equal(blocked.status, 403, JSON.stringify(clean));
      assert.equal(blocked.text, '', '403 has an empty body');
    }
    assert.equal((await send(bridge.port, { headers: good, path: '/v1/nope' })).status, 404);
    assert.equal((await send(bridge.port, { headers: good, method: 'PUT' })).status, 404);
  } finally {
    await bridge.close();
  }
});

test('bridge v2: hello proves itself, every other route needs a valid X-MK-Auth', async () => {
  const bridge = await startFakeBridge({ port: 0, keyFile: keyFile() });
  const good = { Host: `127.0.0.1:${bridge.port}`, Origin: ORIGIN, 'Content-Type': 'application/json' };
  try {
    const nonce = 'abcdef0123456789abcdef0123456789';
    const hello = JSON.parse((await send(bridge.port, { headers: good, body: JSON.stringify({ nonce }) })).text);
    assert.equal(hello.bridge, 2);
    assert.equal(hello.proof, '02179a179acea978df15b4586d66f1598f1dacd1051472116044f6b2ab0ef52f');
    assert.equal(JSON.parse((await send(bridge.port, { headers: good })).text).proof, undefined, 'no nonce, no proof');
    const unsigned = await send(bridge.port, { headers: good, path: '/v1/jobs', body: '{"ids":[]}' });
    assert.equal(unsigned.status, 403);
    assert.equal(unsigned.text, '');
    const wrong = await send(bridge.port, { headers: { ...good, 'X-MK-Auth': 'ab'.repeat(32) }, path: '/v1/jobs', body: '{"ids":[]}' });
    assert.equal(wrong.status, 403);
    const tampered = await send(bridge.port, { headers: { ...good, 'X-MK-Auth': await P.authHeader(KEY, '/v1/jobs', '{"ids":[]}') }, path: '/v1/jobs', body: '{"ids":[1]}' });
    assert.equal(tampered.status, 403, 'the signature covers the body');
    assert.equal((await signed(bridge.port, '/v1/jobs', { ids: [] })).ok, true);
  } finally {
    await bridge.close();
  }
});

test('the squatter answers hello without a proof, and a rotated key file is re-read', async () => {
  const file = keyFile();
  const bridge = await startFakeBridge({ port: 0, keyFile: file });
  const good = { Host: `127.0.0.1:${bridge.port}`, Origin: ORIGIN, 'Content-Type': 'application/json' };
  const nonce = 'abcdef0123456789abcdef0123456789';
  try {
    bridge.set({ squatter: true });
    const reply = JSON.parse((await send(bridge.port, { headers: good, body: JSON.stringify({ nonce }) })).text);
    assert.equal(reply.product, 'MK Downloader');
    assert.equal(reply.proof, undefined);
    bridge.set({ squatter: false });
    fs.writeFileSync(file, JSON.stringify({ v: 1, key: 'ff'.repeat(32) }));
    const rotated = JSON.parse((await send(bridge.port, { headers: good, body: JSON.stringify({ nonce }) })).text);
    assert.equal(await P.proofMatches('ff'.repeat(32), nonce, rotated.proof), true);
    assert.equal((await send(bridge.port, { headers: good, path: '/v1/jobs', body: '{}' })).status, 403, 'the old key no longer signs');
  } finally {
    await bridge.close();
  }
});

test('the same active download returns the same job, and a job reaches done', async () => {
  const bridge = await startFakeBridge({ port: 0, keyFile: keyFile() });
  bridge.set({ jobSeconds: 0.3 });
  const request = { url: 'https://a.test/v', format: 'mp4', quality: 1080 };
  try {
    const first = await signed(bridge.port, '/v1/download', request);
    const second = await signed(bridge.port, '/v1/download', request);
    assert.equal(first.jobId, second.jobId);
    await new Promise((resolve) => setTimeout(resolve, 400));
    const jobs = (await signed(bridge.port, '/v1/jobs', { ids: [first.jobId] })).jobs;
    assert.equal(jobs[0].status, 'done');
    assert.equal(jobs[0].hasFile, true);
  } finally {
    await bridge.close();
  }
});

test('inspect is a quick start call plus short polls, and needs-session answers on the poll', async () => {
  const bridge = await startFakeBridge({ port: 0, keyFile: keyFile() });
  const call = (path: string, body: unknown) => signed(bridge.port, path, body);
  try {
    bridge.set({ inspectDelayMs: 150 });
    const { inspectId } = await call('/v1/inspect', { pageUrl: 'https://a.test/', streams: [] });
    assert.deepEqual(await call('/v1/inspect/result', { inspectId }), { ok: true, done: false });
    await new Promise((resolve) => setTimeout(resolve, 200));
    const done = await call('/v1/inspect/result', { inspectId });
    assert.equal(done.done, true);
    assert.equal(done.items.length, 1);
    bridge.set({ inspectDelayMs: 0, needsSession: true });
    const locked = await call('/v1/inspect', { pageUrl: 'https://a.test/', streams: [] });
    assert.equal((await call('/v1/inspect/result', { inspectId: locked.inspectId })).code, 'needs-session');
    assert.equal((await call('/v1/inspect/result', { inspectId: 'nope' })).ok, false);
  } finally {
    await bridge.close();
  }
});

test('playlistIndex keeps items of one post separate', async () => {
  const bridge = await startFakeBridge({ port: 0, keyFile: keyFile() });
  const start = async (playlistIndex: number) => (await signed(bridge.port, '/v1/download', { url: 'https://a.test/post', format: 'mp4', quality: 720, playlistIndex })).jobId;
  try {
    assert.notEqual(await start(1), await start(2));
  } finally {
    await bridge.close();
  }
});
