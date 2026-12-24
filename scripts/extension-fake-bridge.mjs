/* A stand-in for electron/bridge.ts, for the tests of the extension alone. Same Host, Origin and Content-Type
   checks, hello that proves itself with an HMAC, every other route needing X-MK-Auth (403 and an
   empty body otherwise), canned inspect results, a fake job that reaches done and a fake live job.
   The key is read from the pairing.json at `keyFile` on every request (default: MK_FAKE_KEY_FILE,
   else extension/pairing.json), so a rotated key is picked up like the real app would.
   Behaviour `squatter` answers hello without a proof, like another program on the port.
   Run alone with: node scripts/extension-fake-bridge.mjs [port] */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const EXTENSION_ID = 'cbkiopdhgcpjaaelbefdnejkghmblpli';
const ORIGIN = `chrome-extension://${EXTENSION_ID}`;
const MAX_BODY = 2 * 1024 * 1024;
const HERE = path.dirname(fileURLToPath(import.meta.url));

const hmac = (keyHex, message) => crypto.createHmac('sha256', Buffer.from(keyHex, 'hex')).update(message, 'utf8').digest('hex');

function readKey(keyFile) {
  try {
    const data = JSON.parse(fs.readFileSync(keyFile, 'utf8'));
    return data?.v === 1 && /^[0-9a-f]{64}$/.test(data.key) ? data.key : null;
  } catch { return null; }
}

const MB = 1_000_000;
const defaults = () => ({
  inspectDelayMs: 900,
  inspectResult: null,
  needsSession: false,
  jobSeconds: 6,
  failJobs: false,
  jobNeedsSession: false,
  liveEndsAfter: 0,
  liveInterruptsAfter: 0,
  liveFailsAfter: 0,
  downloadResult: null,
  extensionVersion: '3.0.0',
  platform: 'win',
  lang: process.env.MK_FAKE_LANG === 'ar' ? 'ar' : 'en',
  squatter: false,
  badProof: false,
  oldApp: false,
  helloDelayMs: 0,
  numbers: false,
  title: 'Sintel: open movie trailer in full quality'
});

function item(url, title, extra = {}) {
  return {
    key: `item-${Buffer.from(url).toString('base64url').slice(-12)}`, url, title, duration: 888, site: 'Example', heights: [2160, 1080, 720, 480, 360],
    sizes: { 2160: 1830 * MB, 1080: 412 * MB, 720: 210 * MB, 480: 96 * MB, 360: 58 * MB }, hasAudio: true, hasVideo: true, isLive: false, ...extra
  };
}

export function startFakeBridge({ port = 47613, host = '127.0.0.1', keyFile = process.env.MK_FAKE_KEY_FILE || path.join(HERE, '..', 'extension', 'pairing.json') } = {}) {
  const state = { behaviour: defaults(), requests: [], jobs: new Map(), inspects: new Map() };
  let nextJob = 1;
  let nextInspect = 1;

  /* The real app sends its sentences in the user's language; so does this stand-in. */
  const said = (english, arabic) => (state.behaviour.lang === 'ar' ? arabic : english);

  function jobView(job) {
    const seconds = (Date.now() - job.startedAt) / 1000;
    const view = {
      jobId: job.jobId, url: job.url, title: job.title, thumbnail: job.thumbnail, format: job.format, quality: job.quality, live: job.live,
      status: job.status, progress: 0, hasFile: false
    };
    if (job.status === 'cancelled') return view;
    if (job.live) {
      if (state.behaviour.liveFailsAfter && seconds > state.behaviour.liveFailsAfter) {
        return { ...view, status: 'error', elapsed: seconds, error: said('The capture had no readable video, so nothing was saved.', 'لم يكن في التسجيل فيديو يمكن قراءته، لذلك لم يتم حفظ شيء.') };
      }
      if (state.behaviour.liveInterruptsAfter && !job.stoppedAt && !job.salvaged && seconds > state.behaviour.liveInterruptsAfter) {
        return { ...view, status: 'interrupted', elapsed: seconds, error: said('Recording interrupted. Save what was captured.', 'انقطع التسجيل. احفظ ما تم تسجيله.') };
      }
      if (state.behaviour.liveEndsAfter && !job.stoppedAt && seconds > state.behaviour.liveEndsAfter) job.stoppedAt = Date.now() - 3000;
      if (job.stoppedAt) {
        const done = Date.now() - job.stoppedAt > 2500;
        return { ...view, status: done ? 'done' : 'converting', progress: done ? 100 : 50, elapsed: job.elapsed, bytes: job.elapsed * 400_000, hasFile: done };
      }
      job.elapsed = seconds;
      return { ...view, status: 'downloading', elapsed: seconds, bytes: seconds * 400_000 };
    }
    if (job.pausedAt) return { ...view, status: 'paused', progress: Math.min(99, ((job.pausedAt - job.startedAt) / 1000 / job.seconds) * 100) };
    const fraction = seconds / job.seconds;
    if (job.locked && fraction > 0.4) return { ...view, status: 'error', progress: 40, code: 'needs-session', error: said('This site wants you signed in.', 'يحتاج هذا الموقع إلى تسجيل دخولك.') };
    if (job.fail && fraction > 0.4) return { ...view, status: 'error', progress: 40, error: said('The site stopped sending the video. Check your connection and try again.', 'توقف الموقع عن إرسال الفيديو. تحقق من الاتصال وحاول مرة أخرى.') };
    if (fraction < 0.08) return { ...view, status: 'queued' };
    if (fraction >= 1) return { ...view, status: 'done', progress: 100, hasFile: true };
    if (fraction > 0.85) return { ...view, status: 'converting', progress: fraction * 100 };
    if (state.behaviour.numbers) return { ...view, status: 'downloading', progress: fraction * 100, speedBps: 8_400_000, etaSeconds: Math.ceil(job.seconds - seconds) + 120, bytes: 0 };
    return { ...view, status: 'downloading', progress: fraction * 100, speed: '8.4 MB/s', eta: said(`${Math.ceil(job.seconds - seconds)}s`, `${Math.ceil(job.seconds - seconds)} ثوانٍ`) };
  }

  function inspectReply(body) {
    const b = state.behaviour;
    if (b.needsSession && !body.cookies) return { ok: false, code: 'needs-session', error: said('This site wants you signed in.', 'يحتاج هذا الموقع إلى تسجيل دخولك.') };
    if (b.inspectResult) return b.inspectResult;
    const first = body.streams[0]?.url || body.pageUrl;
    return { ok: true, items: [item(first, b.title, { thumbnail: undefined })] };
  }

  const routes = {
    '/v1/hello': async (body) => {
      const b = state.behaviour;
      if (b.helloDelayMs) await new Promise((resolve) => setTimeout(resolve, b.helloDelayMs));
      const reply = { ok: true, product: 'MK Downloader', version: b.oldApp ? '2.1.0' : '3.0.0', extensionVersion: b.extensionVersion, toolsReady: true, directory: 'Downloads/MK Downloader' };
      if (b.oldApp) return reply;
      Object.assign(reply, { bridge: 2, platform: b.platform, lang: b.lang });
      const key = readKey(keyFile);
      if (typeof body.nonce === 'string' && body.nonce.length >= 16 && body.nonce.length <= 128 && key && !b.squatter) {
        reply.proof = b.badProof ? '0'.repeat(64) : hmac(key, `mk-hello\n${body.nonce}`);
      }
      return reply;
    },
    '/v1/inspect': (body) => {
      const inspectId = `inspect-${nextInspect++}`;
      state.inspects.set(inspectId, { readyAt: Date.now() + state.behaviour.inspectDelayMs, reply: inspectReply(body) });
      return { ok: true, inspectId };
    },
    '/v1/inspect/result': (body) => {
      const entry = state.inspects.get(body.inspectId);
      if (!entry) return { ok: false, code: 'failed', error: 'That check has expired.' };
      if (Date.now() < entry.readyAt) return { ok: true, done: false };
      return entry.reply.ok ? { ok: true, done: true, items: entry.reply.items } : entry.reply;
    },
    '/v1/download': (body) => {
      const b = state.behaviour;
      if (b.downloadResult) return b.downloadResult;
      if (b.needsSession && !body.cookies) return { ok: false, code: 'needs-session', error: said('This site wants you signed in.', 'يحتاج هذا الموقع إلى تسجيل دخولك.') };
      const running = [...state.jobs.values()].find((job) => job.url === body.url && job.format === body.format && job.quality === body.quality && job.playlistIndex === body.playlistIndex && !['done', 'error', 'cancelled'].includes(jobView(job).status));
      if (running) return { ok: true, jobId: running.jobId };
      const job = {
        jobId: `job-${nextJob++}`, url: body.url, title: body.title || 'Untitled', thumbnail: body.thumbnail, format: body.format, quality: body.quality, live: Boolean(body.live),
        status: 'running', startedAt: Date.now(), seconds: b.jobSeconds, fail: b.failJobs, locked: b.jobNeedsSession, playlistIndex: body.playlistIndex
      };
      state.jobs.set(job.jobId, job);
      return { ok: true, jobId: job.jobId };
    },
    '/v1/jobs': (body) => {
      const all = [...state.jobs.values()].reverse();
      const chosen = body.ids ? all.filter((job) => body.ids.includes(job.jobId)) : all.slice(0, 20);
      return { ok: true, jobs: chosen.map(jobView) };
    },
    '/v1/job': (body) => {
      const job = state.jobs.get(body.jobId);
      if (!job) return { ok: false, code: 'failed', error: 'That download is gone.' };
      if (body.action === 'cancel') job.status = 'cancelled';
      if (body.action === 'stop') { job.stoppedAt = Date.now(); job.elapsed = (Date.now() - job.startedAt) / 1000; }
      if (job.live && body.action === 'pause') return { ok: false, code: 'failed', error: 'A recording can’t be paused.' };
      if (body.action === 'pause') job.pausedAt = Date.now();
      if (job.live && body.action === 'retry') {
        if (jobView(job).status !== 'interrupted') return { ok: false, code: 'failed', error: 'A recording can’t be restarted.' };
        job.salvaged = true;
        job.stoppedAt = Date.now();
        return { ok: true };
      }
      if (body.action === 'retry') {
        if (job.locked && !body.cookies) return { ok: false, code: 'needs-session', error: said('This site wants you signed in.', 'يحتاج هذا الموقع إلى تسجيل دخولك.') };
        job.fail = false;
        job.locked = false;
        job.pausedAt = 0;
        job.startedAt = Date.now();
      }
      return { ok: true };
    },
    '/v1/show': () => ({ ok: true })
  };

  function allowed(req) {
    const actual = server.address().port;
    const hostOk = req.headers.host === `127.0.0.1:${actual}` || req.headers.host === `localhost:${actual}`;
    return hostOk && req.headers.origin === ORIGIN && String(req.headers['content-type'] || '').startsWith('application/json');
  }

  const server = http.createServer((req, res) => {
    const logged = { at: Date.now(), method: req.method, path: req.url, origin: req.headers.origin || null };
    state.requests.push(logged);
    if (!allowed(req)) { logged.status = 403; res.writeHead(403).end(); return; }
    if (req.method !== 'POST' || !routes[req.url]) { logged.status = 404; res.writeHead(404).end(); return; }
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) { logged.status = 413; res.writeHead(413).end(); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', async () => {
      if (res.writableEnded) return;
      const raw = Buffer.concat(chunks).toString('utf8');
      if (req.url !== '/v1/hello' && !state.behaviour.squatter && !state.behaviour.oldApp) {
        const key = readKey(keyFile);
        const given = String(req.headers['x-mk-auth'] || '');
        const want = key ? hmac(key, `${req.url}\n${raw}`) : '';
        const good = Boolean(key) && given.length === want.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(want));
        logged.authOk = good;
        if (!good) { logged.status = 403; res.writeHead(403).end(); return; }
      }
      let body;
      try { body = JSON.parse(raw || '{}'); } catch { logged.status = 400; res.writeHead(400).end(); return; }
      logged.body = body;
      /* True only if the browser hung up before we answered, which is what a killed worker does. */
      res.on('close', () => { if (!res.writableFinished) logged.clientGone = true; });
      const reply = await routes[req.url](body);
      logged.status = 200;
      logged.finishedAt = Date.now();
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(reply));
    });
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve({
      port: server.address().port, state, keyFile,
      set(changes) { Object.assign(state.behaviour, changes); },
      reset() { state.behaviour = defaults(); state.jobs.clear(); state.inspects.clear(); state.requests.length = 0; },
      calls(path) { return state.requests.filter((entry) => entry.path === path); },
      close() { return new Promise((done) => { server.closeAllConnections(); server.close(() => done()); }); }
    }));
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const bridge = await startFakeBridge({ port: Number(process.argv[2]) || 47713 });
  console.log(`Fake MK Downloader bridge on 127.0.0.1:${bridge.port}`);
}
