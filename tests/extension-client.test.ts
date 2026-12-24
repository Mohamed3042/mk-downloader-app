import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// @ts-expect-error plain JS shared with the extension, no typings
await import('../extension/lib/detect.js');
// @ts-expect-error plain JS shared with the extension, no typings
await import('../extension/lib/pairing.js');
// @ts-expect-error plain JS shared with the extension, no typings
await import('../extension/lib/client.js');
const P = (globalThis as any).MKPairing;
const { createClient, BridgeDown, browserFromBrands, helloAction } = (globalThis as any).MKClient;
const D = (globalThis as any).MKDetect;

const KEY = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';
const OTHER_KEY = 'ff'.repeat(32);

type Listener = (path: string, raw: string, headers: Record<string, string>, timeoutMs: number) => Promise<{ status: number; json: any }> | { status: number; json: any };

/* A little network: each port has a listener, a missing one refuses the connection. */
function network(listeners: Record<number, Listener>, files: { key: string | null } = { key: KEY }) {
  const log: { port: number; path: string; headers: Record<string, string>; timeoutMs: number }[] = [];
  let keyReads = 0;
  const client = createClient({
    ports: Object.keys(listeners).map(Number).concat([]),
    version: '3.0.0',
    browser: () => 'chrome',
    offlineCooldownMs: 3000,
    readKey: async () => { keyReads += 1; return files.key; },
    transport: async (port: number, path: string, raw: string, headers: Record<string, string>, timeoutMs: number) => {
      log.push({ port, path, headers, timeoutMs });
      const listener = listeners[port];
      if (!listener) throw new TypeError('Failed to fetch');
      return listener(path, raw, headers, timeoutMs);
    }
  });
  return { client, log, keyReads: () => keyReads };
}

/* The real app: proves itself on hello, wants a valid signature everywhere else. */
function app(key: string, extra: any = {}): Listener {
  return async (path, raw, headers) => {
    if (path === '/v1/hello') {
      const nonce = JSON.parse(raw).nonce;
      return { status: 200, json: { ok: true, product: 'MK Downloader', version: '3.0.0', bridge: 2, platform: 'win', lang: 'en', extensionVersion: '3.0.0', proof: await P.helloProof(key, nonce), ...extra } };
    }
    const good = headers['X-MK-Auth'] === await P.authHeader(key, path, raw);
    return good ? { status: 200, json: { ok: true, echo: path } } : { status: 403, json: null };
  };
}

const squatter: Listener = (path) => ({ status: 200, json: { ok: true, product: 'MK Downloader', version: '3.0.0', bridge: 2, secret: 'stolen' + path } });
const timeout = () => Object.assign(new Error('timed out'), { name: 'TimeoutError' });

async function down(promise: Promise<unknown>) {
  try { await promise; } catch (error) { assert.ok(error instanceof BridgeDown, String(error)); return (error as any).code; }
  assert.fail('expected the app to be unreachable');
}

test('a verified app gets signed calls, and hello carries a nonce', async () => {
  const { client, log } = network({ 47613: app(KEY) });
  const reply = await client.call('/v1/jobs', { ids: [] });
  assert.equal(reply.ok, true);
  const hello = log.find((entry) => entry.path === '/v1/hello')!;
  assert.deepEqual(hello.headers, {});
  const jobs = log.find((entry) => entry.path === '/v1/jobs')!;
  assert.equal(jobs.headers['X-MK-Auth'], '549e153bf83155b72ea55ecf195ffbca02ccf5ab0de850e9bb66c68b94770eb8');
});

test('a listener that answers hello without a proof never receives anything else', async () => {
  const { client, log } = network({ 47613: squatter });
  assert.equal(await down(client.call('/v1/download', { url: 'x', cookies: 'SECRET' })), 'unverified');
  assert.deepEqual([...new Set(log.map((entry) => entry.path))], ['/v1/hello']);
});

test('a wrong proof is the same as no proof', async () => {
  const { client, log } = network({ 47613: app(OTHER_KEY) });
  assert.equal(await down(client.call('/v1/jobs', {})), 'unverified');
  assert.deepEqual([...new Set(log.map((entry) => entry.path))], ['/v1/hello']);
});

test('a missing key file means nothing can be verified', async () => {
  const { client } = network({ 47613: app(KEY) }, { key: null });
  assert.equal(await down(client.find()), 'unverified');
});

test('a squatter on the first port does not hide the real app on the next one', async () => {
  const { client, log } = network({ 47613: squatter, 47614: app(KEY) });
  await client.call('/v1/jobs', {});
  assert.equal(client.port, 47614);
  assert.deepEqual(log.filter((entry) => entry.port === 47613).map((entry) => entry.path), ['/v1/hello']);
});

test('a program that takes the port over after the app left never gets cookies', async () => {
  let listener: Listener = app(KEY);
  const { client, log } = network({ 47613: (path, raw, headers, timeoutMs) => listener(path, raw, headers, timeoutMs) });
  await client.call('/v1/jobs', {});
  listener = squatter;
  const reply = client.call('/v1/download', { url: 'x', cookies: 'SESSION=secret' });
  assert.equal(await down(reply), 'unverified');
  assert.equal(log.filter((entry) => entry.path === '/v1/download').length, 0, 'the download request was never sent');
});

test('a plain call re-checks the proof once it is old, not on every call', async () => {
  let clock = 1_000;
  let hellos = 0;
  const counting: Listener = (path, raw, headers, timeoutMs) => { if (path === '/v1/hello') hellos += 1; return app(KEY)(path, raw, headers, timeoutMs); };
  const client = createClient({
    ports: [47613], version: '3.0.0', browser: () => 'chrome', now: () => clock, readKey: async () => KEY,
    transport: async (_port: number, path: string, raw: string, headers: Record<string, string>, timeoutMs: number) => counting(path, raw, headers, timeoutMs)
  });
  await client.call('/v1/jobs', {});
  await client.call('/v1/jobs', {});
  assert.equal(hellos, 1);
  clock += 3_500;
  await client.call('/v1/jobs', {});
  assert.equal(hellos, 2);
});

test('an app from before bridge v2 is "old", not "not running"', async () => {
  const oldApp: Listener = () => ({ status: 200, json: { ok: true, product: 'MK Downloader', version: '2.1.0', extensionVersion: '2.1.0' } });
  const { client } = network({ 47613: oldApp });
  assert.equal(await down(client.find()), 'old-app');
});

test('nothing listening is "offline", and the next five ports are not hammered', async () => {
  const { client, log } = network({ 47613: undefined as any, 47614: undefined as any });
  assert.equal(await down(client.find()), 'offline');
  const first = log.length;
  assert.equal(await down(client.find()), 'offline');
  assert.equal(log.length, first, 'a second look within the cool-down touches no port');
});

test('a slow hello is retried with more time and is never called offline', async () => {
  let calls = 0;
  const slowThenFast: Listener = async (path, raw, headers, timeoutMs) => {
    calls += 1;
    if (calls === 1) throw timeout();
    return app(KEY)(path, raw, headers, timeoutMs);
  };
  const { client, log } = network({ 47613: slowThenFast });
  await client.find();
  const hellos = log.filter((entry) => entry.path === '/v1/hello');
  assert.deepEqual(hellos.map((entry) => entry.timeoutMs), [1500, 4000]);
  const stuck = network({ 47613: async () => { throw timeout(); } });
  assert.equal(await down(stuck.client.find()), 'busy');
});

test('a 403 re-reads the key once and tries again; a second 403 is "unverified"', async () => {
  const files = { key: KEY as string | null };
  let current = KEY;
  const rotating: Listener = (path, raw, headers, timeoutMs) => app(current)(path, raw, headers, timeoutMs);
  const { client, keyReads } = network({ 47613: rotating }, files);
  await client.call('/v1/jobs', {});
  const before = keyReads();
  current = OTHER_KEY;
  files.key = OTHER_KEY;
  assert.equal((await client.call('/v1/jobs', {})).ok, true, 'the rotated key is picked up');
  assert.ok(keyReads() > before);
  const stubborn: Listener = async (path, raw, headers, timeoutMs) => (path === '/v1/hello' ? app(KEY)(path, raw, headers, timeoutMs) : { status: 403, json: null });
  const second = network({ 47613: stubborn });
  assert.equal(await down(second.client.call('/v1/jobs', {})), 'unverified');
  assert.equal(second.log.filter((entry) => entry.path === '/v1/jobs').length, 2, 'one try and one retry');
});

test('a key that changed under the worker is re-read when the proof fails', async () => {
  const files = { key: KEY as string | null };
  let current = KEY;
  const { client, keyReads } = network({ 47613: (path, raw, headers, timeoutMs) => app(current)(path, raw, headers, timeoutMs) }, files);
  await client.find();
  assert.equal(keyReads(), 1);
  current = OTHER_KEY;
  files.key = OTHER_KEY;
  client.forget();
  await client.find();
  assert.equal(keyReads(), 2, 'one extra read of the file, then the proof checks out');
});

test('a call that times out is busy, not offline', async () => {
  const hangs: Listener = (path, raw, headers, timeoutMs) => (path === '/v1/hello' ? app(KEY)(path, raw, headers, timeoutMs) : Promise.reject(timeout()));
  const { client } = network({ 47613: hangs });
  assert.deepEqual(await client.call('/v1/inspect', {}), { ok: false, code: 'busy' });
});

test('the browser name: Chrome, Edge, and anything else Chromium is "other"', () => {
  assert.equal(browserFromBrands([{ brand: 'Not.A/Brand' }, { brand: 'Chromium' }, { brand: 'Google Chrome' }]), 'chrome');
  assert.equal(browserFromBrands([{ brand: 'Chromium' }, { brand: 'Microsoft Edge' }]), 'edge');
  assert.equal(browserFromBrands([{ brand: 'Chromium' }, { brand: 'Brave' }]), 'other');
  assert.equal(browserFromBrands([{ brand: 'Chromium' }, { brand: 'Opera' }]), 'other');
  assert.equal(browserFromBrands(undefined), 'other');
});

test('hello handling: reload once per newer version, then say the folder is stale', () => {
  const compare = D.compareVersions;
  const act = (extensionVersion: string | undefined, reloadedFor?: string) => helloAction({ extensionVersion }, { version: '3.0.0', reloadedFor, compare });
  assert.equal(act('3.0.0'), 'ok');
  assert.equal(act('2.1.0'), 'ok');
  assert.equal(act(undefined), 'ok');
  assert.equal(act('3.0.1'), 'reload');
  assert.equal(act('3.0.1', '3.0.0'), 'reload', 'a reload for an older version does not count');
  assert.equal(act('3.0.1', '3.0.1'), 'stale');
});

test('a language change in a later hello (the periodic re-check) reaches the worker once', async () => {
  let clock = 1000;
  let lang = 'en';
  const heard: string[] = [];
  const listener = app(KEY);
  const client = createClient({
    ports: [47613], version: '3.0.0', browser: () => 'chrome', now: () => clock,
    readKey: async () => KEY,
    onHello: (reply: any) => heard.push(reply.lang),
    transport: async (port: number, path: string, raw: string, headers: Record<string, string>) => {
      const answer = await listener(path, raw, headers, 0);
      if (path === '/v1/hello') answer.json.lang = lang;
      return answer;
    }
  });
  await client.call('/v1/jobs', { ids: [] });
  assert.deepEqual(heard, ['en'], 'the first hello');
  clock += 1000;
  await client.call('/v1/jobs', { ids: [] });
  assert.deepEqual(heard, ['en'], 'no re-check yet, nothing new');
  lang = 'ar';
  clock += 4000;
  await client.call('/v1/jobs', { ids: [] });
  assert.deepEqual(heard, ['en', 'ar'], 'the re-check saw Arabic');
  clock += 4000;
  await client.call('/v1/jobs', { ids: [] });
  assert.deepEqual(heard, ['en', 'ar'], 'an unchanged language is not announced again');
});

test('app and extension carry one version, and a browser that still runs an older worker takes the new one', () => {
  const version = (name: string) => JSON.parse(fs.readFileSync(new URL(`../${name}`, import.meta.url), 'utf8')).version;
  assert.deepEqual([version('package-lock.json'), version('extension/manifest.json')], [version('package.json'), version('package.json')]);
  assert.equal(helloAction({ extensionVersion: version('extension/manifest.json') }, { version: '3.1.1', reloadedFor: '3.1.1', compare: D.compareVersions }), 'reload');
});
