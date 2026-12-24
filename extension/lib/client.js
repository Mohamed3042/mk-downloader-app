/* MK Downloader bridge client: finds the app on loopback, checks that it really is the app, and
   signs every request. The network and the key file are passed in, so node tests can drive it.
   Rule that never bends: nothing but hello is sent to a listener whose proof did not check out. */
(function (root) {
  'use strict';

  const MIN_BRIDGE_APP = '3.0.0';
  const RANK = { ok: 5, busy: 4, unverified: 3, 'old-app': 2, none: 1 };

  /* Why the app cannot be used: not running, answers but cannot prove itself, too old, or too busy. */
  class BridgeDown extends Error {
    constructor(code) {
      super(`MK Downloader bridge: ${code}`);
      this.code = code;
    }
  }

  function browserFromBrands(brands) {
    const names = (brands || []).map((entry) => String(entry.brand || ''));
    if (names.some((name) => /edge/i.test(name))) return 'edge';
    if (names.some((name) => /^google chrome$/i.test(name))) return 'chrome';
    return 'other';
  }

  /* What a hello reply asks of the extension: reload once per newer version; when a reload did
     not help, the folder Chrome loads is a stale copy and the panel says so. */
  function helloAction(reply, { version, reloadedFor, compare }) {
    if (compare(reply?.extensionVersion, version) <= 0) return 'ok';
    return reloadedFor === reply.extensionVersion ? 'stale' : 'reload';
  }

  function createClient(deps) {
    const P = deps.pairing || root.MKPairing;
    const compare = deps.compareVersions || root.MKDetect.compareVersions;
    const ports = deps.ports;
    const helloMs = deps.helloTimeoutMs ?? 1500;
    const busyMs = deps.busyTimeoutMs ?? 4000;
    const cooldownMs = deps.offlineCooldownMs ?? 3000;
    const now = deps.now || Date.now;

    const reverifyMs = deps.reverifyMs ?? 3000;
    let port = null;
    let verifiedAt = 0;
    let key = null;
    let info = null;
    let failure = null;
    let failedAt = 0;

    const timedOut = (error) => error?.name === 'TimeoutError' || error?.name === 'AbortError';

    async function verified(reply, nonce) {
      if (!reply.proof) return false;
      key ??= await deps.readKey();
      if (key && await P.proofMatches(key, nonce, reply.proof)) return true;
      /* The app may have written a new key since this worker last read the file. */
      const fresh = await deps.readKey();
      if (!fresh || fresh === key) return false;
      key = fresh;
      return P.proofMatches(key, nonce, reply.proof);
    }

    async function hello(candidate, timeoutMs) {
      const nonce = P.makeNonce();
      const body = JSON.stringify({ browser: deps.browser(), extensionVersion: deps.version, nonce });
      let response;
      try {
        response = await deps.transport(candidate, '/v1/hello', body, {}, timeoutMs);
      } catch (error) {
        return { port: candidate, kind: timedOut(error) ? 'busy' : 'none' };
      }
      if (response.status === 404) return { port: candidate, kind: 'old-app' };
      const reply = response.json;
      if (response.status !== 200 || !reply || typeof reply !== 'object') return { port: candidate, kind: 'unverified' };
      if (reply.product !== 'MK Downloader' || reply.ok !== true) return { port: candidate, kind: 'none' };
      if (await verified(reply, nonce)) return { port: candidate, kind: 'ok', reply };
      const v1 = reply.bridge === undefined && !reply.proof && compare(reply.version, MIN_BRIDGE_APP) < 0;
      return { port: candidate, kind: v1 ? 'old-app' : 'unverified' };
    }

    function scan(list, timeoutMs) {
      return new Promise((resolve) => {
        const seen = [];
        let pending = list.length;
        if (!pending) resolve({ kind: 'none' });
        for (const candidate of list) {
          hello(candidate, timeoutMs).then((result) => {
            seen.push(result);
            if (result.kind === 'ok') resolve(result);
            pending -= 1;
            if (pending === 0) resolve(seen.reduce((best, item) => (RANK[item.kind] > RANK[best.kind] ? item : best)));
          });
        }
      });
    }

    async function find() {
      if (failure && failure !== 'busy' && now() - failedAt < cooldownMs) throw new BridgeDown(failure);
      let result = await scan(ports, helloMs);
      if (result.kind === 'busy') {
        /* A slow hello is an app that is busy, not an app that is gone: wait longer once. */
        const slow = await scan(ports, busyMs);
        if (slow.kind === 'ok' || RANK[slow.kind] >= RANK.busy) result = slow;
      }
      if (result.kind === 'ok') {
        port = result.port;
        verifiedAt = now();
        info = result.reply;
        failure = null;
        deps.onHello?.(result.reply);
        return result.reply;
      }
      port = null;
      failure = result.kind === 'none' ? 'offline' : result.kind;
      failedAt = now();
      throw new BridgeDown(failure);
    }

    /* A signed call. A 403 means the key changed (or this is not the app): re-read it once and
       look for the app again; a lost connection gets one fresh scan too. */
    /* The port was verified a while ago. Another program could have taken it over since, so a
       call that carries cookies or a page address asks for a fresh proof first, and any other
       call does once the proof is old. */
    async function stillTheApp(sensitive) {
      if (!port || (!sensitive && now() - verifiedAt < reverifyMs)) return;
      const check = await hello(port, helloMs);
      if (check.kind === 'ok') {
        verifiedAt = now();
        /* The app's language or platform changed since the last hello: let the worker know. */
        if (check.reply.lang !== info?.lang || check.reply.platform !== info?.platform) { info = check.reply; deps.onHello?.(check.reply); }
      } else port = null;
    }

    async function call(path, body, timeoutMs = 15000) {
      const raw = JSON.stringify(body);
      for (let attempt = 0; ; attempt += 1) {
        await stillTheApp(Boolean(body && (body.cookies || body.url || body.pageUrl || body.streams)));
        if (!port) await find();
        const signature = await P.authHeader(key, path, raw);
        let response;
        try {
          response = await deps.transport(port, path, raw, { 'X-MK-Auth': signature }, timeoutMs);
        } catch (error) {
          if (timedOut(error)) return { ok: false, code: 'busy' };
          port = null;
          if (attempt === 0) continue;
          throw new BridgeDown('offline');
        }
        if (response.status === 403) {
          port = null;
          key = null;
          failure = null;
          if (attempt === 0) continue;
          throw new BridgeDown('unverified');
        }
        if (response.status !== 200 || !response.json) throw new Error(`Bridge answered ${response.status}`);
        return response.json;
      }
    }

    return {
      find, call,
      get port() { return port; },
      get info() { return info; },
      forget() { port = null; failure = null; }
    };
  }

  const api = { createClient, BridgeDown, browserFromBrands, helloAction };
  root.MKClient = api;
  if (typeof module === 'object' && module && module.exports) module.exports = api;
})(globalThis);
