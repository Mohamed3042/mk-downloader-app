/* MK Downloader pairing helpers (bridge v2). The app and the extension share a 32 byte key that
   sits in pairing.json inside the extension folder. A web page cannot read that file, so only the
   real app can sign the hello proof, and only this extension can sign a request. No chrome.* here. */
(function (root) {
  'use strict';

  const KEY_FORMAT = /^[0-9a-f]{64}$/;
  const HELLO_PREFIX = 'mk-hello\n';

  function parseKeyFile(text) {
    try {
      const data = JSON.parse(text);
      return data && data.v === 1 && typeof data.key === 'string' && KEY_FORMAT.test(data.key) ? data.key : null;
    } catch { return null; }
  }

  function hexToBytes(hex) {
    const bytes = new Uint8Array(hex.length / 2);
    for (let index = 0; index < bytes.length; index += 1) bytes[index] = parseInt(hex.slice(index * 2, index * 2 + 2), 16);
    return bytes;
  }

  function bytesToHex(buffer) {
    return [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  }

  /* The key is the decoded bytes and the message is UTF-8. */
  async function hmacHex(keyHex, message) {
    const key = await crypto.subtle.importKey('raw', hexToBytes(keyHex), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return bytesToHex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message)));
  }

  function helloProof(keyHex, nonce) {
    return hmacHex(keyHex, `${HELLO_PREFIX}${nonce}`);
  }

  /* `rawBody` must be the exact string that is sent. */
  function authHeader(keyHex, path, rawBody) {
    return hmacHex(keyHex, `${path}\n${rawBody}`);
  }

  function sameHex(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
    let diff = 0;
    for (let index = 0; index < a.length; index += 1) diff |= a.charCodeAt(index) ^ b.charCodeAt(index);
    return diff === 0;
  }

  async function proofMatches(keyHex, nonce, proof) {
    return sameHex(await helloProof(keyHex, nonce), String(proof || '').toLowerCase());
  }

  function makeNonce() {
    return bytesToHex(crypto.getRandomValues(new Uint8Array(16)));
  }

  const api = { parseKeyFile, hmacHex, helloProof, authHeader, proofMatches, makeNonce };
  root.MKPairing = api;
  if (typeof module === 'object' && module && module.exports) module.exports = api;
})(globalThis);
