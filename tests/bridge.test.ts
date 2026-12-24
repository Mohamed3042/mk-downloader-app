import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { createBridge, authorize, toJobView } from '../electron/bridge';
import { CodedError } from '../electron/media';
import { requestMac, helloProof } from '../electron/pairing';

const KEY = Buffer.from('000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f', 'hex');
const ORIGIN = 'chrome-extension://cbkiopdhgcpjaaelbefdnejkghmblpli';
const thisFile = fileURLToPath(import.meta.url);
const job = (extra: any = {}) => ({ jobId: 'j1', id: 'x', url: 'https://a.test/v', title: 'T', site: 's', heights: [], hasAudio: true, hasVideo: true, format: 'mp4', quality: 720, status: 'downloading', progress: 5, directory: 'D', createdAt: '', ...extra });
function fakeEngine(overrides: any = {}) {
  const calls: any[] = [];
  const engine: any = {
    jobs: [job()], directory: 'C:\\Downloads',
    inspectPage: async (request: any) => { calls.push(['inspectPage', request]); return [{ id: '1', url: 'https://a.test/v', title: 'T', site: 's', heights: [720], sizes: { 720: 9 }, hasAudio: true, hasVideo: true }]; },
    enqueueDirect: (request: any) => { calls.push(['enqueueDirect', request]); return 'new-job'; },
    cancel: (id: string) => calls.push(['cancel', id]), pause: (id: string) => calls.push(['pause', id]),
    stop: (id: string) => calls.push(['stop', id]), retry: (id: string, context: any) => calls.push(['retry', id, context]),
    ...overrides
  };
  return { engine, calls };
}
type Send = (path: string, body?: any, headers?: any, method?: string) => Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }>;
async function withBridge(overrides: any, run: (send: Send, calls: any[]) => Promise<void>) {
  const { engine, calls } = fakeEngine(overrides.engine);
  const host: any = { engine, version: '2.1.0', extensionVersion: '2.1.0', origin: ORIGIN, pairingKey: () => KEY, platform: 'win', lang: () => 'en', toolsReady: () => true, onHello: (b: string) => calls.push(['hello', b]), show: () => calls.push(['show']), reveal: (f: string) => calls.push(['reveal', f]), play: (f: string) => calls.push(['play', f]), ...overrides.host };
  const bridge = createBridge(host, [0]);
  const port = await bridge.start();
  const send: Send = (path, body = {}, headers = {}, method = 'POST') => new Promise<any>((resolve, reject) => {
    const payload = typeof body === 'string' ? body : JSON.stringify(body);
    const merged: Record<string, string> = { ...(path === '/v1/hello' ? {} : { 'X-MK-Auth': requestMac(KEY, path, payload) }), Host: `127.0.0.1:${port}`, Origin: ORIGIN, 'Content-Type': 'application/json', ...headers };
    for (const name of Object.keys(merged)) if (merged[name] === '') delete merged[name];
    const request = http.request({ host: '127.0.0.1', port, path, method, headers: merged }, response => {
      let data = ''; response.on('data', chunk => data += chunk); response.on('end', () => resolve({ status: response.statusCode, body: data, headers: response.headers }));
    });
    request.on('error', reject); request.end(payload);
  });
  try { await run(send, calls); } finally { await bridge.stop(); }
}
const json = (reply: { body: string }) => JSON.parse(reply.body);

test('authorization table: Host, Origin and Content-Type must all match', () => {
  const good = { host: '127.0.0.1:47613', origin: ORIGIN, 'content-type': 'application/json' };
  const rows: [any, boolean][] = [
    [good, true],
    [{ ...good, host: 'localhost:47613' }, true],
    [{ ...good, 'content-type': 'application/json; charset=utf-8' }, true],
    [{ ...good, host: '127.0.0.1:47614' }, false],
    [{ ...good, host: 'evil.test:47613' }, false],
    [{ ...good, host: 'evil.test' }, false],
    [{ ...good, host: undefined }, false],
    [{ ...good, origin: 'https://evil.test' }, false],
    [{ ...good, origin: 'null' }, false],
    [{ ...good, origin: undefined }, false],
    [{ ...good, origin: ORIGIN + 'x' }, false],
    [{ ...good, origin: 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }, false],
    [{ ...good, 'content-type': 'text/plain' }, false],
    [{ ...good, 'content-type': undefined }, false]
  ];
  for (const [headers, allowed] of rows) assert.equal(authorize(headers, 47613, ORIGIN), allowed, JSON.stringify(headers));
});
test('a web page, a missing Origin and a wrong Host get an empty 403 with no CORS headers', async () => {
  await withBridge({}, async (send, calls) => {
    for (const headers of [{ Origin: 'https://evil.test' }, { Origin: '' }, { Host: 'evil.test' }, { 'Content-Type': 'text/plain' }]) {
      const reply = await send('/v1/hello', { browser: 'chrome' }, headers);
      assert.equal(reply.status, 403); assert.equal(reply.body, '');
      assert.ok(!Object.keys(reply.headers).some(name => name.startsWith('access-control')));
    }
    assert.equal(calls.length, 0);
  });
});
test('other methods and paths get 404', async () => {
  await withBridge({}, async send => {
    assert.equal((await send('/v1/hello', '', {}, 'GET')).status, 404);
    assert.equal((await send('/v1/hello', '', {}, 'OPTIONS')).status, 404);
    assert.equal((await send('/v1/nope')).status, 404);
    assert.equal((await send('/', {})).status, 404);
  });
});
test('authorization comes first, so a website cannot even tell which routes exist', async () => {
  await withBridge({}, async send => {
    assert.equal((await send('/v1/nope', {}, { Origin: 'https://evil.test' })).status, 403);
    assert.equal((await send('/v1/hello', '', { Origin: 'https://evil.test' }, 'OPTIONS')).status, 403);
  });
});
test('bodies over 2 MB are refused and bad JSON is a plain failure', async () => {
  await withBridge({}, async (send, calls) => {
    const reply = await send('/v1/hello', '{nope');
    assert.equal(reply.status, 200); assert.equal(json(reply).ok, false); assert.equal(json(reply).code, 'failed');
    assert.ok(!calls.some(call => call[0] === 'enqueueDirect'));
  });
});
test('hello reports versions, tools and folder and records the browser', async () => {
  await withBridge({}, async (send, calls) => {
    const reply = json(await send('/v1/hello', { browser: 'edge', extensionVersion: '1.0.0' }));
    assert.deepEqual(reply, { ok: true, product: 'MK Downloader', version: '2.1.0', extensionVersion: '2.1.0', toolsReady: true, directory: 'C:\\Downloads', bridge: 2, platform: 'win', lang: 'en' });
    assert.deepEqual(calls, [['hello', 'edge']]);
  });
});
test('inspect answers at once, then polls to the items', async () => {
  let release!: () => void; const gate = new Promise<void>(resolve => release = resolve);
  const item = { id: '1', url: 'https://a.test/v', title: 'T', site: 's', heights: [720], hasAudio: true, hasVideo: true, isLive: true };
  await withBridge({ engine: { inspectPage: async () => { await gate; return [item]; } } }, async send => {
    const started = json(await send('/v1/inspect', { pageUrl: 'https://a.test/v', streams: [] }));
    assert.equal(started.ok, true); assert.ok(started.inspectId);
    assert.deepEqual(json(await send('/v1/inspect/result', { inspectId: started.inspectId })), { ok: true, done: false });
    release(); await new Promise(resolve => setTimeout(resolve, 10));
    const done = json(await send('/v1/inspect/result', { inspectId: started.inspectId }));
    assert.equal(done.done, true);
    assert.equal(done.items[0].key, 'https://a.test/v|1'); assert.deepEqual(done.items[0].sizes, {}); assert.equal(done.items[0].isLive, true); assert.equal(done.items[0].id, undefined);
  });
});
test('inspect failures keep their code; unknown ids fail plainly', async () => {
  await withBridge({ engine: { inspectPage: async () => { throw new CodedError('needs-session', 'Sign in first.'); } } }, async send => {
    const { inspectId } = json(await send('/v1/inspect', { pageUrl: 'https://a.test/v' }));
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.deepEqual(json(await send('/v1/inspect/result', { inspectId })), { ok: false, code: 'needs-session', error: 'Sign in first.' });
    assert.equal(json(await send('/v1/inspect/result', { inspectId: 'gone' })).code, 'failed');
  });
});
test('nothing starts until the tools are ready', async () => {
  await withBridge({ host: { toolsReady: () => false } }, async (send, calls) => {
    assert.equal(json(await send('/v1/inspect', { pageUrl: 'https://a.test/v' })).code, 'not-ready');
    assert.equal(json(await send('/v1/download', { url: 'https://a.test/v', format: 'mp4', quality: 0 })).code, 'not-ready');
    assert.equal(calls.length, 0);
  });
});
test('download and job actions reach the engine; retry carries context', async () => {
  await withBridge({ engine: { jobs: [job({ file: thisFile })] } }, async (send, calls) => {
    assert.deepEqual(json(await send('/v1/download', { url: 'https://a.test/v', format: 'mp4', quality: 720 })), { ok: true, jobId: 'new-job' });
    for (const action of ['cancel', 'pause', 'stop', 'reveal', 'play']) assert.equal(json(await send('/v1/job', { jobId: 'j1', action })).ok, true);
    assert.equal(json(await send('/v1/job', { jobId: 'j1', action: 'retry', referer: 'https://a.test/', cookies: '# c' })).ok, true);
    assert.deepEqual(calls.slice(1), [['cancel', 'j1'], ['pause', 'j1'], ['stop', 'j1'], ['reveal', thisFile], ['play', thisFile], ['retry', 'j1', { referer: 'https://a.test/', userAgent: undefined, cookies: '# c' }]]);
    assert.equal(json(await send('/v1/job', { jobId: 'j1', action: 'explode' })).ok, false);
    assert.equal(json(await send('/v1/job', { jobId: 'nope', action: 'reveal' })).ok, false);
    assert.equal(json(await send('/v1/show')).ok, true); assert.deepEqual(calls.at(-1), ['show']);
  });
});
test('retry needing a session returns its code', async () => {
  await withBridge({ engine: { retry: () => { throw new CodedError('needs-session', 'Retry from the page.'); } } }, async send => {
    assert.deepEqual(json(await send('/v1/job', { jobId: 'j1', action: 'retry' })), { ok: false, code: 'needs-session', error: 'Retry from the page.' });
  });
});
test('jobs lists the newest 20 or the named ids, and never leaks context', async () => {
  const many = Array.from({ length: 25 }, (_, index) => job({ jobId: `j${index}` }));
  await withBridge({ engine: { jobs: many } }, async send => {
    assert.equal(json(await send('/v1/jobs')).jobs.length, 20);
    assert.deepEqual(json(await send('/v1/jobs', { ids: ['j24', 'j2'] })).jobs.map((j: any) => j.jobId), ['j2', 'j24']);
  });
  const view = toJobView(job({ live: true, elapsed: 4, bytes: 9, code: 'failed', referer: 'SECRET', cookies: 'SECRET', userAgent: 'SECRET', hasContext: true }) as any);
  assert.deepEqual(Object.keys(view).sort(), ['bytes', 'code', 'elapsed', 'error', 'eta', 'etaSeconds', 'format', 'hasFile', 'jobId', 'live', 'progress', 'quality', 'speed', 'speedBps', 'status', 'thumbnail', 'title', 'url'].sort());
  assert.equal(view.live, true); assert.equal(view.hasFile, false);
  assert.ok(!JSON.stringify(view).includes('SECRET'));
});

const NONCE = 'abcdef0123456789abcdef0123456789';
test('hello with a nonce carries the proof; without one there is none', async () => {
  await withBridge({}, async send => {
    const proved = json(await send('/v1/hello', { browser: 'chrome', nonce: NONCE }));
    assert.equal(proved.proof, '02179a179acea978df15b4586d66f1598f1dacd1051472116044f6b2ab0ef52f');
    assert.equal(proved.proof, helloProof(KEY, NONCE));
    assert.equal(proved.bridge, 2); assert.equal(proved.platform, 'win'); assert.equal(proved.lang, 'en');
    assert.ok(!('proof' in json(await send('/v1/hello', { browser: 'chrome' }))));
    assert.ok(!('proof' in json(await send('/v1/hello', { browser: 'chrome', nonce: 'short' }))));
    assert.ok(!('proof' in json(await send('/v1/hello', { browser: 'chrome', nonce: 'x'.repeat(129) }))));
    assert.ok('proof' in json(await send('/v1/hello', { browser: 'chrome', nonce: 'x'.repeat(128) })));
  });
});
test('hello accepts other and records it', async () => {
  await withBridge({}, async (send, calls) => {
    assert.equal(json(await send('/v1/hello', { browser: 'other' })).ok, true);
    assert.deepEqual(calls, [['hello', 'other']]);
    await send('/v1/hello', { browser: 'firefox' });
    assert.equal(calls.length, 1);
  });
});
test('every route but hello needs a valid signature over the raw body', async () => {
  await withBridge({ engine: { jobs: [job()] } }, async (send, calls) => {
    const body = '{"ids":[]}';
    assert.equal(requestMac(KEY, '/v1/jobs', body), '549e153bf83155b72ea55ecf195ffbca02ccf5ab0de850e9bb66c68b94770eb8');
    const signed = await send('/v1/jobs', body);
    assert.equal(signed.status, 200); assert.equal(json(signed).ok, true);
    const wrong = [
      { 'X-MK-Auth': '' },
      { 'X-MK-Auth': requestMac(Buffer.alloc(32, 7), '/v1/jobs', body) },
      { 'X-MK-Auth': requestMac(KEY, '/v1/job', body) },
      { 'X-MK-Auth': requestMac(KEY, '/v1/jobs', '{"ids":[1]}') },
      { 'X-MK-Auth': 'nothex' }
    ];
    for (const headers of wrong) { const reply = await send('/v1/jobs', body, headers); assert.equal(reply.status, 403); assert.equal(reply.body, ''); }
    for (const route of ['/v1/inspect', '/v1/inspect/result', '/v1/download', '/v1/job', '/v1/show']) {
      const reply = await send(route, '{}', { 'X-MK-Auth': '' });
      assert.equal(reply.status, 403, route); assert.equal(reply.body, '');
    }
    assert.equal(calls.length, 0);
  });
});
test('without a key every route but hello answers 403', async () => {
  await withBridge({ host: { pairingKey: () => null } }, async (send, calls) => {
    assert.equal(json(await send('/v1/hello', { browser: 'chrome', nonce: NONCE })).ok, true);
    assert.ok(!('proof' in json(await send('/v1/hello', { browser: 'chrome', nonce: NONCE }))));
    for (const route of ['/v1/inspect', '/v1/jobs', '/v1/download', '/v1/job', '/v1/show']) assert.equal((await send(route, '{}')).status, 403, route);
    assert.equal(calls.filter(call => call[0] !== 'hello').length, 0);
  });
});
test('an oversize body is refused at once and the connection is dropped', async () => {
  await withBridge({}, async (send, calls) => {
    const started = Date.now();
    const reply = await send('/v1/download', { cookies: 'x'.repeat(2_100_000) }).catch((error: any) => ({ status: error.code }));
    assert.ok(reply.status === 413 || reply.status === 'ECONNRESET' || reply.status === 'EPIPE', String(reply.status));
    assert.ok(Date.now() - started < 2000);
    assert.ok(!calls.some(call => call[0] === 'enqueueDirect'));
    assert.equal((await send('/v1/jobs', {})).status, 200);
  });
});
test('a body that outgrows its limit while streaming is refused and destroyed', async () => {
  const { engine } = fakeEngine();
  const host: any = { engine, version: 'v', extensionVersion: 'v', origin: ORIGIN, pairingKey: () => KEY, platform: 'win', lang: () => 'en', toolsReady: () => true, onHello() {}, show() {}, reveal() {}, play() {} };
  const bridge = createBridge(host, [0]);
  const listening = await bridge.start();
  const outcome = await new Promise<string>(resolve => {
    const request = http.request({ host: '127.0.0.1', port: listening, path: '/v1/download', method: 'POST', headers: { Host: `127.0.0.1:${listening}`, Origin: ORIGIN, 'Content-Type': 'application/json', 'X-MK-Auth': requestMac(KEY, '/v1/download', ''), 'Transfer-Encoding': 'chunked' } }, response => resolve(`status ${response.statusCode}`));
    request.on('error', (error: any) => resolve(`error ${error.code}`));
    const chunk = Buffer.alloc(512 * 1024, 120);
    let sent = 0; const push = () => { if (request.destroyed || sent >= 40) return; sent++; request.write(chunk, () => setImmediate(push)); };
    push();
    setTimeout(() => resolve('timeout'), 5000).unref();
  });
  await bridge.stop();
  assert.notEqual(outcome, 'timeout');
  assert.match(outcome, /status 413|error (ECONNRESET|EPIPE)/);
});
test('at most 8 inspects wait at once; the ninth is told the app is busy', async () => {
  let release!: () => void; const gate = new Promise<void>(resolve => release = resolve);
  await withBridge({ engine: { inspectPage: async () => { await gate; return []; } } }, async send => {
    for (let index = 0; index < 8; index++) assert.equal(json(await send('/v1/inspect', { pageUrl: 'https://a.test/v' })).ok, true);
    assert.deepEqual(json(await send('/v1/inspect', { pageUrl: 'https://a.test/v' })), { ok: false, code: 'not-ready', error: 'MK Downloader is busy checking other videos. Try again in a moment.' });
    release(); await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(json(await send('/v1/inspect', { pageUrl: 'https://a.test/v' })).ok, true);
  });
});
test('job views never carry detail', () => {
  assert.ok(!('detail' in toJobView(job({ detail: 'SECRET raw text' }) as any)));
});

test('the bridge speaks the host language: its own sentences come from the string table and jobs from the engine views', async () => {
  const { STRINGS_AR } = await import('../electron/strings');
  const { ENGINE_TEXT_AR, text } = await import('../electron/engine-text');
  const real = { notReady: STRINGS_AR['bridge-not-ready'], badRequest: STRINGS_AR['bridge-bad-request'], gone: ENGINE_TEXT_AR['download-gone'] };
  STRINGS_AR['bridge-not-ready'] = 'التطبيق يبدأ';
  STRINGS_AR['bridge-bad-request'] = 'طلب غير صالح';
  ENGINE_TEXT_AR['download-gone'] = 'التحميل غير موجود';
  const translate = (message: string) => message === text('download-gone') ? ENGINE_TEXT_AR['download-gone'] : message;
  const viewed = [job({ jobId: 'v1', status: 'error', error: 'فشل التحميل' })];
  try {
    await withBridge({ engine: { translate, jobViews: () => viewed }, host: { lang: () => 'ar', toolsReady: () => false } }, async send => {
      assert.equal(json(await send('/v1/inspect', { pageUrl: 'https://a.test/v' })).error, 'التطبيق يبدأ');
      assert.equal(json(await send('/v1/job', { jobId: 'nope', action: 'cancel' })).error, 'التحميل غير موجود');
      assert.equal(json(await send('/v1/jobs', {})).jobs[0].error, 'فشل التحميل');
      assert.equal(json(await send('/v1/jobs', { ids: ['other'] })).jobs.length, 0);
    });
    await withBridge({ host: { lang: () => 'en', toolsReady: () => false } }, async send => {
      assert.equal(json(await send('/v1/inspect', { pageUrl: 'https://a.test/v' })).error, 'MK Downloader is still starting. Try again in a moment.');
      assert.equal(json(await send('/v1/job', { jobId: 'nope', action: 'cancel' })).error, 'That download is gone.');
    });
  } finally { STRINGS_AR['bridge-not-ready'] = real.notReady; STRINGS_AR['bridge-bad-request'] = real.badRequest; ENGINE_TEXT_AR['download-gone'] = real.gone; }
});

test('a link with a user name or password is refused with its own sentence in both languages, not read as a sign-in request', async () => {
  const { ENGINE_TEXT, ENGINE_TEXT_AR, localize } = await import('../electron/engine-text');
  const { validateUrl } = await import('../electron/media');
  for (const lang of ['en', 'ar']) {
    await withBridge({ engine: { translate: (m: string) => localize(m, lang), inspectPage: async () => validateUrl('https://user:pass@a.test/v') }, host: { lang: () => lang } }, async send => {
      const { inspectId } = json(await send('/v1/inspect', { pageUrl: 'https://a.test/v' }));
      await new Promise(resolve => setTimeout(resolve, 10));
      assert.deepEqual(json(await send('/v1/inspect/result', { inspectId })), { ok: false, code: 'failed', error: lang === 'ar' ? ENGINE_TEXT_AR['link-login-details'] : ENGINE_TEXT['link-login-details'] });
    });
  }
});
test('an Arabic app sentence the engine already translated reaches the panel as it is, not as the generic failure', async () => {
  const { ENGINE_TEXT_AR, localize } = await import('../electron/engine-text');
  for (const key of ['retry-wait', 'recording-no-pause', 'recording-stop-only', 'link-invalid', 'app-closing', 'header-refused', 'job-saving']) {
    const arabic = ENGINE_TEXT_AR[key];
    assert.ok(arabic, key);
    const translate = (message: string) => localize(message, 'ar');
    await withBridge({ engine: { translate, retry: () => { throw new Error(arabic); }, pause: () => { throw new Error(arabic); } }, host: { lang: () => 'ar' } }, async send => {
      assert.deepEqual(json(await send('/v1/job', { jobId: 'j1', action: 'retry' })), { ok: false, code: 'failed', error: arabic });
      assert.equal(json(await send('/v1/job', { jobId: 'j1', action: 'pause' })).error, arabic);
    });
  }
  // Raw tool text is still never shown.
  await withBridge({ engine: { translate: (m: string) => localize(m, 'ar'), pause: () => { throw new Error('Traceback: something in yt_dlp'); } }, host: { lang: () => 'ar' } }, async send => {
    assert.equal(json(await send('/v1/job', { jobId: 'j1', action: 'pause' })).error, ENGINE_TEXT_AR['error-download-failed']);
  });
});

test('what the extension heard on the page reaches the engine as it came, and the kept film keeps its name', async () => {
  const item = { id: '1', url: 'https://cdn.test/x', title: 'T', site: 's', heights: [720], hasAudio: true, hasVideo: true, ref: 'kept-1' };
  const calls: any[] = [];
  await withBridge({ engine: { inspectPage: async (request: any) => { calls.push(request); return [item]; } } }, async (send, own) => {
    const body = { pageUrl: 'https://a.test/v', pageTitle: 'Film', streams: [{ url: 'https://cdn.test/x', kind: 'hls', text: '#EXTM3U' }], players: [{ src: '', duration: 9 }], all: true, userAgent: 'UA' };
    const { inspectId } = json(await send('/v1/inspect', body));
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.deepEqual(calls[0], { ...body, cookies: undefined });
    assert.equal(json(await send('/v1/inspect/result', { inspectId })).items[0].ref, 'kept-1');
    await send('/v1/job', { jobId: 'j1', action: 'retry', referer: 'https://a.test/v', sent: { authorization: 'x' } });
    assert.deepEqual(own.find(([name]: any) => name === 'retry')[2].sent, { authorization: 'x' });
  });
});
