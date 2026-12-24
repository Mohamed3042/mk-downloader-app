import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ensurePairingKey, helloProof, requestMac, verifyRequest } from '../electron/pairing';

const KEY = Buffer.from('000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f', 'hex');
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mk-pair-'));

test('the shared test vector: hello proof and request signature', () => {
  assert.equal(helloProof(KEY, 'abcdef0123456789abcdef0123456789'), '02179a179acea978df15b4586d66f1598f1dacd1051472116044f6b2ab0ef52f');
  assert.equal(requestMac(KEY, '/v1/jobs', Buffer.from('{"ids":[]}')), '549e153bf83155b72ea55ecf195ffbca02ccf5ab0de850e9bb66c68b94770eb8');
  assert.equal(requestMac(KEY, '/v1/jobs', '{"ids":[]}'), '549e153bf83155b72ea55ecf195ffbca02ccf5ab0de850e9bb66c68b94770eb8');
});
test('verifyRequest accepts only the right signature', () => {
  const body = Buffer.from('{"ids":[]}');
  assert.equal(verifyRequest(KEY, '/v1/jobs', body, '549e153bf83155b72ea55ecf195ffbca02ccf5ab0de850e9bb66c68b94770eb8'), true);
  for (const bad of [undefined, '', 'zz', '549e', ['549e'], '549e153bf83155b72ea55ecf195ffbca02ccf5ab0de850e9bb66c68b94770eb9', '549E153BF83155B72EA55ECF195FFBCA02CCF5AB0DE850E9BB66C68B94770EB8']) assert.equal(verifyRequest(KEY, '/v1/jobs', body, bad), false);
  assert.equal(verifyRequest(KEY, '/v1/job', body, '549e153bf83155b72ea55ecf195ffbca02ccf5ab0de850e9bb66c68b94770eb8'), false);
  assert.equal(verifyRequest(Buffer.alloc(32, 1), '/v1/jobs', body, '549e153bf83155b72ea55ecf195ffbca02ccf5ab0de850e9bb66c68b94770eb8'), false);
});
test('ensurePairingKey creates the file once and keeps it', () => {
  const dir = temp();
  const first = ensurePairingKey(dir)!;
  assert.equal(first.length, 32);
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'pairing.json'), 'utf8'));
  assert.equal(saved.v, 1); assert.match(saved.key, /^[0-9a-f]{64}$/);
  assert.deepEqual(ensurePairingKey(dir), first);
  assert.deepEqual(fs.readdirSync(dir), ['pairing.json']);
  fs.rmSync(dir, {recursive: true});
});
test('an invalid pairing file is replaced', () => {
  const dir = temp();
  for (const text of ['{nope', '{"v":1,"key":"abc"}', '{"v":2,"key":"' + '0'.repeat(64) + '"}', '{"v":1,"key":"' + 'A'.repeat(64) + '"}']) {
    fs.writeFileSync(path.join(dir, 'pairing.json'), text);
    const key = ensurePairingKey(dir)!;
    assert.equal(key.length, 32);
    assert.deepEqual(Buffer.from(JSON.parse(fs.readFileSync(path.join(dir, 'pairing.json'), 'utf8')).key, 'hex'), key);
  }
  fs.rmSync(dir, {recursive: true});
});
test('a folder that cannot be written gives null and never throws', () => {
  const dir = temp();
  assert.equal(ensurePairingKey(path.join(dir, 'missing', 'deeper')), null);
  fs.rmSync(dir, {recursive: true});
});
