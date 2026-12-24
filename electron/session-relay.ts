import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { isPrivateTarget } from './media';
import { readPageList, type PageList } from './page-lists';
import { sameSite } from './sniff-rules';

/** The headers a page added to its own request, with the address it sent them to. */
export interface Pass { url: string; sent: Record<string, string>; }
export interface SessionRelay {
  /** The address to give a tool: one of ours when the page's session belongs to it, else the address itself. */
  at(url: string): string;
  /** A list's words with every address in them put through at(). */
  words(text: string): string;
  /** Reads a list once, as the tool would, and writes it anew with whole, real addresses; null when it is none. `loud`: throws when the
   *  server refuses or cannot be reached, which says nothing about the list. */
  list(url: string, headers: Record<string, string>, waitMs?: number, loud?: boolean): Promise<PageList | null>;
  /** A tool's answer with the real addresses back in it. */
  real(text: string): string;
  close(): void;
}

const NOT_PASSED = new Set(['host', 'connection', 'cookie', 'authorization', 'accept-encoding', 'content-length', 'transfer-encoding', 'te', 'upgrade', 'keep-alive', 'proxy-connection', 'proxy-authorization']);
const PASSED_BACK = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'content-disposition', 'last-modified', 'etag'];
const LIST_LIMIT = 8_000_000;
/** Is this one of our addresses? It must not stand where other users of the PC can read it. */
export const isRelayed = (url: string | undefined) => /^http:\/\/127\.0\.0\.1:\d+\/[\da-f-]{36}\//.test(url ?? '');
const looksLikeList = (start: Buffer) => /^\uFEFF?\s*(?:#EXTM3U|<(?:\?xml|!--|(?:\w{1,20}:)?MPD[\s>]))/.test(start.subarray(0, 64).toString('utf8'));

/** Stands between a tool and the servers for as long as one tool runs. The page's session is added here, request by request: its pass only
 *  for the site the page itself gave it to, a cookie only where its own scope reaches, both weighed again at every redirect. So neither is
 *  ever on a command line, and no other server that a list or a redirect names gets to see them. It listens on this PC only, under a name
 *  nobody can guess, and an address of it stands for one address of the film. Only the parts of a DASH film, whose names the tool puts
 *  together itself, go by their server: there not even a letter of the site is given out, and a page nowhere. */
export async function sessionRelay(options: { cookies?: (url: string) => string; passes?: Pass[]; allowPrivate?: boolean }): Promise<SessionRelay> {
  const token = randomUUID(), origins: string[] = [], films: string[] = [], known = new Map<string, number>(), requests = new Set<AbortController>();
  // What a server sets on the way, it wants back: kept for this one run.
  const jar = new Map<string, Map<string, string>>();
  const passes = (options.passes ?? []).map(pass => ({ ...pass, origin: new URL(pass.url).origin })).reverse();
  const session = (url: string): Record<string, string> => {
    // Nearest first: the very address, its origin, another host of the same site (keys.example.com beside api.example.com), never from https to http.
    const { origin, protocol } = new URL(url);
    const pass = passes.find(one => one.url === url) ?? passes.find(one => one.origin === origin) ?? passes.find(one => new URL(one.url).protocol === protocol && sameSite(one.url, url));
    const cookie = [options.cookies?.(url), ...[...jar.get(origin) ?? []].map(([name, value]) => `${name}=${value}`)].filter(Boolean).join('; ');
    return { ...pass?.sent, ...(cookie ? { Cookie: cookie } : {}) };
  };
  /** One request with the session in it, its redirects followed one by one. */
  const ask = async (url: string, method: string, own: Record<string, string>, signal: AbortSignal) => {
    let current = url;
    for (let redirects = 0; redirects <= 8; redirects++) {
      const parsed = new URL(current);
      if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) throw new Error('Unsupported redirect');
      if (redirects && !options.allowPrivate && isPrivateTarget(current)) throw new Error('Private redirect');
      const remote = await fetch(current, { method, redirect: 'manual', signal, headers: { ...own, 'accept-encoding': 'identity', ...session(current) } });
      for (const line of remote.headers.getSetCookie()) {
        const [, name, value] = /^\s*([^=;\s]{1,200})=([^;\r\n]{0,4000})/.exec(line) ?? [];
        if (name && (jar.get(parsed.origin)?.size ?? 0) < 40) jar.set(parsed.origin, (jar.get(parsed.origin) ?? new Map()).set(name, value));
      }
      if (![301, 302, 303, 307, 308].includes(remote.status) || !remote.headers.has('location')) return { remote, current };
      current = new URL(remote.headers.get('location')!, current).href;
      await remote.body?.cancel();
    }
    throw new Error('Too many redirects');
  };
  const size = (chunks: Buffer[]) => chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const listOf = (text: string, url: string) => readPageList(text, url, { allowPrivate: Boolean(options.allowPrivate) });
  const server = http.createServer(async (request, response) => {
    const [, key, one, index, rest] = /^\/([^/]+)\/(f?)(\d{1,7})([/?].*)$/.exec(request.url ?? '') ?? [];
    const wanted = one ? films[Number(index)] : origins[Number(index)] && origins[Number(index)] + rest;
    // Only tools ask here: a browser says where a request comes from, and one that a page made has no business with us.
    const asker = request.headers['sec-fetch-site'];
    if (key !== token || !wanted || !['GET', 'HEAD'].includes(request.method || '') || (asker !== undefined && asker !== 'none')) { response.writeHead(404); response.end(); return; }
    const controller = new AbortController();
    requests.add(controller);
    const timeout = setTimeout(() => controller.abort(), 30000);
    response.on('close', () => { controller.abort(); clearTimeout(timeout); requests.delete(controller); });
    try {
      const own = Object.fromEntries(Object.entries(request.headers).filter(([name, value]) => typeof value === 'string' && !NOT_PASSED.has(name))) as Record<string, string>;
      const { remote, current } = await ask(wanted, request.method!, own, controller.signal);
      const headers: Record<string, string> = {};
      for (const name of PASSED_BACK) { const value = remote.headers.get(name); if (value && !(name === 'content-length' && remote.headers.has('content-encoding'))) headers[name] = value; }
      if (!remote.body || request.method === 'HEAD') { clearTimeout(timeout); response.writeHead(remote.status, headers); response.end(); return; }
      const body = Readable.fromWeb(remote.body as any)[Symbol.asyncIterator]();
      const first = await body.next();
      clearTimeout(timeout);
      const chunks: Buffer[] = first.done ? [] : [Buffer.from(first.value)];
      if (remote.ok && chunks.length && looksLikeList(chunks[0])) {
        // A list is read to its end, checked, and every address in it that the session belongs to is made to come through here too.
        let length = chunks[0].length;
        for (let next = await body.next(); !next.done; next = await body.next()) { length += next.value.length; if (length > LIST_LIMIT) throw new Error('Too long'); chunks.push(Buffer.from(next.value)); }
        const text = Buffer.concat(chunks).toString('utf8'), list = listOf(text, current);
        if (!list && /^\uFEFF?\s*#EXTM3U|<(?:\w{1,20}:)?MPD[\s>]/.test(text.slice(0, 3000))) throw new Error('Unreadable list');
        const answer = Buffer.from(list ? relay.words(list.text) : text, 'utf8');
        response.writeHead(200, { ...(headers['content-type'] ? { 'content-type': headers['content-type'] } : {}), 'content-length': String(answer.length) });
        response.end(answer);
        return;
      }
      // No film begins like a page. A tool would follow the page to other servers and tell them the address it had it from: ours.
      if (remote.ok && chunks.length && size(chunks) > 64 && (one ? /^\uFEFF?\s*</ : /^\uFEFF?\s*[<{[]/).test(chunks[0].subarray(0, 64).toString('utf8'))) { await body.return?.(); throw new Error('Refused'); }
      response.writeHead(remote.status, headers);
      const everything = async function* () { yield* chunks; for (let next = await body.next(); !next.done; next = await body.next()) yield next.value; };
      Readable.from(everything(), { objectMode: false }).on('error', () => response.destroy()).pipe(response);
    } catch { if (!response.headersSent) response.writeHead(502); response.end(); }
  });
  server.keepAliveTimeout = 60000;
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/${token}/`;
  const place = (url: string, parts: boolean) => {
    let parsed: URL;
    try { parsed = new URL(url); } catch { return url; }
    parsed.hash = '';
    if (!/^https?:$/.test(parsed.protocol) || !Object.keys(session(parsed.href)).length) return url;
    // The rest stays as it was written: a DASH address may have $Number$ in it, and tools look at the ending of a name.
    const rest = url.replace(/^https?:\/\/[^/?#]*/i, '').replace(/^(?!\/)/, '/').replace(/#.*$/, '');
    if (parts) { if (!origins.includes(parsed.origin)) origins.push(parsed.origin); return `${base}${origins.indexOf(parsed.origin)}${rest}`; }
    if (!known.has(parsed.href)) known.set(parsed.href, films.push(parsed.href) - 1);
    return `${base}f${known.get(parsed.href)}${rest}`;
  };
  const relay: SessionRelay = {
    at: url => place(url, false),
    // In a list of HLS an address ends only at a blank or at the double quote around it: an apostrophe may be a part of it.
    words: text => { const parts = !text.startsWith('#EXTM3U'); return text.replace(parts ? /https?:\/\/[^\s"'<>]+/gi : /https?:\/\/[^\s"]+/gi, url => place(url, parts)); },
    async list(url, headers, waitMs = 30000, loud = false) {
      const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), waitMs);
      requests.add(controller);
      try {
        const { remote, current } = await ask(url, 'GET', headers, controller.signal);
        const chunks: Buffer[] = [];
        let size = 0;
        if (remote.ok && remote.body) for await (const chunk of Readable.fromWeb(remote.body as any)) { size += chunk.length; if (size > LIST_LIMIT) return null; chunks.push(Buffer.from(chunk)); }
        else { await remote.body?.cancel(); if (loud) throw new Error(`HTTP Error ${remote.status}`); }
        return listOf(Buffer.concat(chunks).toString('utf8'), current);
      } catch (error) { if (loud) throw error; return null; }
      finally { clearTimeout(timeout); requests.delete(controller); }
    },
    real: text => text.replace(new RegExp(`${base}(f?)(\\d{1,7})`, 'g'), (whole, one, index) => (one ? films[Number(index)] && new URL(films[Number(index)]).origin : origins[Number(index)]) ?? whole),
    close() { for (const request of requests) request.abort(); server.closeAllConnections(); server.close(); }
  };
  return relay;
}
