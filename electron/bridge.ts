import http from 'node:http';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { classifyError } from './media';
import { text } from './engine-text';
import { makeStrings } from './strings';
import { helloProof, verifyRequest } from './pairing';
import type { Job, Media } from '../src/types';
import type { DirectRequest, PageRequest, RequestContext } from './engine';

export const EXTENSION_ORIGIN = 'chrome-extension://cbkiopdhgcpjaaelbefdnejkghmblpli';
const PORTS = [47613, 47614, 47615, 47616, 47617];
const MAX_BODY = 2 * 1024 * 1024;
const RESULT_LIFETIME = 2 * 60 * 1000;
const MAX_WAITING_INSPECTS = 8;
const ROUTES = new Set(['/v1/hello', '/v1/inspect', '/v1/inspect/result', '/v1/download', '/v1/jobs', '/v1/job', '/v1/show']);

export interface BridgeEngine {
  jobs: Job[];
  /** The engine's own views of its jobs, with the error in the user's language. Without them the bridge falls back to `jobs`. */
  jobViews?(): Job[];
  translate?(message: string): string;
  directory: string;
  inspectPage(request: PageRequest): Promise<Media[]>;
  enqueueDirect(request: DirectRequest): string;
  /** What a job tells the server of the page, '' for nothing: a retry after a restart of the app says the same. */
  refererOf?(jobId: string): string | undefined;
  cancel(id: string): void;
  pause(id: string): void;
  stop(id: string): void;
  retry(id: string, context?: RequestContext): void;
}
export interface BridgeHost {
  engine: BridgeEngine;
  version: string;
  extensionVersion: string;
  origin: string;
  toolsReady(): boolean;
  /** The 32 key bytes shared with the extension; null when the key file cannot be made, which refuses every route but hello. */
  pairingKey(): Buffer | null;
  platform: 'win' | 'mac';
  lang(): 'en' | 'ar';
  onHello(browser: 'chrome' | 'edge' | 'other'): void;
  show(): void;
  reveal(file: string): void;
  play(file: string): void;
}
type Headers = Record<string, string | string[] | undefined>;

/** Browsers set Host and Origin themselves and page scripts cannot forge them, so together they keep every website out. */
export function authorize(headers: Headers, port: number, origin: string): boolean {
  const host = headers.host, type = headers['content-type'];
  return (host === `127.0.0.1:${port}` || host === `localhost:${port}`) && headers.origin === origin && typeof type === 'string' && type.toLowerCase().startsWith('application/json');
}

/** The only job fields that leave the app. Listed one by one so a new field never leaks by default. */
export function toJobView(job: Job) {
  const {jobId, url, title, thumbnail, status, progress, speed, eta, speedBps, etaSeconds, error, code, format, quality, elapsed, bytes} = job;
  return {jobId, url, title, thumbnail, status, progress, speed, eta, speedBps, etaSeconds, error, code, format, quality, live: Boolean(job.live), elapsed, bytes, hasFile: Boolean(job.file && fs.existsSync(job.file))};
}
const toMediaItem = (item: Media) => ({key: `${item.url}|${item.id}`, ref: item.ref, url: item.url, title: item.title, thumbnail: item.thumbnail, duration: item.duration, site: item.site, heights: item.heights, sizes: item.sizes || {}, hasAudio: item.hasAudio, hasVideo: item.hasVideo, isLive: Boolean(item.isLive), playlistIndex: item.playlistIndex});
/** A sentence of the bridge's own, already in the user's language. It reaches the browser panel as it is. */
class BridgeError extends Error {}

export function createBridge(host: BridgeHost, ports: number[] = PORTS) {
  const {engine} = host;
  const t = makeStrings(() => host.lang(), host.platform);
  const failure = (error: unknown) => {
    if (error instanceof BridgeError) return {ok: false, code: 'failed', error: error.message};
    const {code, error: message} = classifyError(error);
    return {ok: false, code, error: engine.translate ? engine.translate(message) : message};
  };
  const notReady = () => ({ok: false, code: 'not-ready', error: t('bridge-not-ready')});
  const busy = () => ({ok: false, code: 'not-ready', error: t('bridge-busy')});
  const gone = () => new BridgeError(engine.translate ? engine.translate(text('download-gone')) : text('download-gone'));
  const inspections = new Map<string, {done: false} | {done: true; reply: object}>();
  let server: http.Server | undefined;
  let port = 0;

  const fileOf = (id: unknown) => {
    const file = engine.jobs.find(job => job.jobId === id)?.file;
    if (!file || !fs.existsSync(file)) throw new BridgeError(t('file-moved'));
    return file;
  };
  function act(body: any) {
    const id = body.jobId;
    if (typeof id !== 'string' || !engine.jobs.some(job => job.jobId === id)) throw gone();
    switch (body.action) {
      case 'cancel': engine.cancel(id); break;
      case 'pause': engine.pause(id); break;
      case 'stop': engine.stop(id); break;
      case 'retry': if (!host.toolsReady()) return notReady(); engine.retry(id, {referer: body.referer, userAgent: body.userAgent, cookies: body.cookies, ...(body.sent ? {sent: body.sent} : {})}); break;
      case 'reveal': host.reveal(fileOf(id)); break;
      case 'play': host.play(fileOf(id)); break;
      default: throw new BridgeError(t('bridge-unknown-action'));
    }
    return {ok: true};
  }
  function startInspect(body: any) {
    if (!host.toolsReady()) return notReady();
    let waiting = 0;
    for (const state of inspections.values()) if (!state.done) waiting++;
    if (waiting >= MAX_WAITING_INSPECTS) return busy();
    const inspectId = randomUUID();
    inspections.set(inspectId, {done: false});
    const finish = (reply: object) => { inspections.set(inspectId, {done: true, reply}); setTimeout(() => inspections.delete(inspectId), RESULT_LIFETIME).unref(); };
    engine.inspectPage({pageUrl: body.pageUrl, pageTitle: body.pageTitle, streams: body.streams, players: body.players, all: body.all, userAgent: body.userAgent, cookies: body.cookies}).then(items => finish({ok: true, done: true, items: items.map(toMediaItem)}), error => finish(failure(error)));
    return {ok: true, inspectId};
  }
  function route(path: string, body: any, key: Buffer | null): object {
    switch (path) {
      case '/v1/hello': {
        if (body.browser === 'chrome' || body.browser === 'edge' || body.browser === 'other') host.onHello(body.browser);
        const nonce = typeof body.nonce === 'string' && body.nonce.length >= 16 && body.nonce.length <= 128 ? body.nonce : undefined;
        return {ok: true, product: 'MK Downloader', version: host.version, extensionVersion: host.extensionVersion, toolsReady: host.toolsReady(), directory: engine.directory, bridge: 2, platform: host.platform, lang: host.lang(), ...(key && nonce ? {proof: helloProof(key, nonce)} : {})};
      }
      case '/v1/inspect': return startInspect(body);
      case '/v1/inspect/result': {
        const state = inspections.get(body.inspectId);
        if (!state) return {ok: false, code: 'failed', error: t('bridge-expired')};
        return state.done ? state.reply : {ok: true, done: false};
      }
      case '/v1/download': {
        if (!host.toolsReady()) return notReady();
        const jobId = engine.enqueueDirect(body);
        return {ok: true, jobId, referer: engine.refererOf?.(jobId)};
      }
      case '/v1/jobs': {
        const all = engine.jobViews ? engine.jobViews() : engine.jobs;
        const jobs = Array.isArray(body.ids) ? all.filter(job => body.ids.includes(job.jobId)) : all.slice(0, 20);
        return {ok: true, jobs: jobs.map(toJobView)};
      }
      case '/v1/job': return act(body);
      default: host.show(); return {ok: true};
    }
  }
  function respond(response: http.ServerResponse, status: number, body?: object) {
    const text = body ? JSON.stringify(body) : '';
    response.writeHead(status, {'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text), 'Cache-Control': 'no-store', Connection: 'close'});
    response.end(text);
  }
  /** Answers and then closes the connection, so a client that keeps sending cannot hold the socket. */
  function refuse(request: http.IncomingMessage, response: http.ServerResponse, status: number) {
    respond(response, status);
    response.once('finish', () => request.destroy());
  }
  function listener(request: http.IncomingMessage, response: http.ServerResponse) {
    const path = request.url || '';
    if (!authorize(request.headers, port, host.origin)) { request.resume(); respond(response, 403); return; }
    if (request.method !== 'POST' || !ROUTES.has(path)) { request.resume(); respond(response, 404); return; }
    const key = host.pairingKey();
    if (!key && path !== '/v1/hello') { request.resume(); respond(response, 403); return; }
    if (Number(request.headers['content-length']) > MAX_BODY) { refuse(request, response, 413); return; }
    const chunks: Buffer[] = [];
    let size = 0, tooLarge = false;
    request.on('data', (chunk: Buffer) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > MAX_BODY) { tooLarge = true; chunks.length = 0; refuse(request, response, 413); } else chunks.push(chunk);
    });
    request.on('end', () => {
      if (tooLarge) return;
      const raw = Buffer.concat(chunks);
      if (path !== '/v1/hello' && !verifyRequest(key!, path, raw, request.headers['x-mk-auth'])) { respond(response, 403); return; }
      try {
        const body = JSON.parse(raw.toString('utf8') || '{}');
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw new BridgeError(t('bridge-bad-request'));
        respond(response, 200, route(path, body, key));
      } catch (error) { respond(response, 200, failure(error)); }
    });
  }
  const listen = (candidate: number) => new Promise<http.Server>((resolve, reject) => {
    const next = http.createServer(listener);
    next.headersTimeout = 10_000; next.requestTimeout = 30_000; next.maxConnections = 32;
    next.once('error', reject);
    next.listen(candidate, '127.0.0.1', () => { next.removeListener('error', reject); resolve(next); });
  });

  return {
    /** Binds the first free port. Throws when every port in the range is taken. */
    async start() {
      for (const candidate of ports) {
        try {
          server = await listen(candidate);
          port = (server.address() as {port: number}).port;
          return port;
        } catch (error: any) { if (error.code !== 'EADDRINUSE' && error.code !== 'EACCES') throw error; }
      }
      throw new Error('Every MK Downloader bridge port is in use.');
    },
    stop: () => new Promise<void>(resolve => { if (!server) { resolve(); return; } server.close(() => resolve()); server.closeAllConnections(); server = undefined; }),
    get port() { return server ? port : 0; }
  };
}
