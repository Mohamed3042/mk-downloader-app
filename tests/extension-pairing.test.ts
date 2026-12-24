import test from 'node:test';
import assert from 'node:assert/strict';

// @ts-expect-error plain JS shared with the extension, no typings
await import('../extension/lib/pairing.js');
const P = (globalThis as any).MKPairing;

/* The shared test vector of the pairing: the app asserts the same one. */
const KEY = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';
const NONCE = 'abcdef0123456789abcdef0123456789';
const PROOF = '02179a179acea978df15b4586d66f1598f1dacd1051472116044f6b2ab0ef52f';
const AUTH = '549e153bf83155b72ea55ecf195ffbca02ccf5ab0de850e9bb66c68b94770eb8';

test('the hello proof and the request signature match the shared test vector', async () => {
  assert.equal(await P.helloProof(KEY, NONCE), PROOF);
  assert.equal(await P.authHeader(KEY, '/v1/jobs', '{"ids":[]}'), AUTH);
});

test('a proof is accepted only for the same key and nonce, case-insensitively', async () => {
  assert.equal(await P.proofMatches(KEY, NONCE, PROOF), true);
  assert.equal(await P.proofMatches(KEY, NONCE, PROOF.toUpperCase()), true);
  assert.equal(await P.proofMatches(KEY, `${NONCE}0`, PROOF), false);
  assert.equal(await P.proofMatches('ff'.repeat(32), NONCE, PROOF), false);
  assert.equal(await P.proofMatches(KEY, NONCE, undefined), false);
  assert.equal(await P.proofMatches(KEY, NONCE, PROOF.slice(0, 63)), false);
});

test('the key file is accepted only as {"v":1,"key":<64 lowercase hex>}', () => {
  assert.equal(P.parseKeyFile(JSON.stringify({ v: 1, key: KEY })), KEY);
  for (const bad of ['', 'nope', '{}', JSON.stringify({ v: 2, key: KEY }), JSON.stringify({ v: 1, key: KEY.toUpperCase() }),
    JSON.stringify({ v: 1, key: KEY.slice(2) }), JSON.stringify({ v: 1, key: 5 })]) {
    assert.equal(P.parseKeyFile(bad), null, bad);
  }
});

test('nonces are 32 hex characters and differ each time', () => {
  const a = P.makeNonce();
  const b = P.makeNonce();
  assert.match(a, /^[0-9a-f]{32}$/);
  assert.notEqual(a, b);
});
