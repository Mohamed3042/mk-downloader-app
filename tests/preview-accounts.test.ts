import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { Accounts, validateCookies, scopedCookieHeader } from '../electron/accounts';
import { mediaResponse } from '../electron/preview';
import { localize } from '../electron/engine-text';
import type { Job } from '../src/types';
import http from 'node:http';
import { sessionRelay } from '../electron/session-relay';

test('authenticated probe rechecks cookie scope on redirects and denies other relay paths', async () => {
  let initialCookie: string | undefined, redirectedCookie: string | undefined;
  const server=http.createServer((req,res)=>{
    if(req.url==='/start') {initialCookie=req.headers.cookie;res.writeHead(302,{Location:`http://localhost:${(server.address() as any).port}/end`});res.end();}
    else {redirectedCookie=req.headers.cookie;res.end('media bytes');}
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const jar='# Netscape HTTP Cookie File\n127.0.0.1\tFALSE\t/\tFALSE\t0\tsession\ttest-only\n';
  const relay=await sessionRelay({cookies:url=>scopedCookieHeader(jar,url),allowPrivate:true}), at=relay.at(`http://127.0.0.1:${(server.address() as any).port}/start`);
  try {
    assert.equal(await (await fetch(at)).text(),'media bytes');
    assert.equal(initialCookie,'session=test-only');assert.equal(redirectedCookie,undefined);
    assert.equal((await fetch(new URL('/wrong',at))).status,404);
  } finally {relay.close();server.closeAllConnections();server.close();}
});

test('probe cookies respect domain, path, secure and expiry boundaries', () => {
  const jar='# Netscape HTTP Cookie File\n.example.com\tTRUE\t/media\tTRUE\t0\tsession\tgood\n.example.com\tTRUE\t/\tFALSE\t1\texpired\told\n';
  assert.match(scopedCookieHeader(jar,'https://www.example.com/media/clip.mp4'),/^session=good$/);
  assert.equal(scopedCookieHeader(jar,'https://evil-example.com/media/clip.mp4'),'');
  assert.equal(scopedCookieHeader(jar,'https://example.com/media-other/clip.mp4'),'');
  assert.equal(scopedCookieHeader(jar,'http://example.com/media/clip.mp4'),'');
  assert.match(scopedCookieHeader(jar,'https://example.com:8443/media/clip.mp4'),/^session=good$/);
});

test('preview serves exact ranges only for completed saved jobs', async () => {
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'mk-preview-test-'));
  const file=path.join(directory,'video.mp4');fs.writeFileSync(file,'0123456789');
  const jobs=[{jobId:'saved-id',status:'done',file,directory,format:'mp4'}] as Job[];
  const response=mediaResponse(jobs,new Request('mkmedia://saved/saved-id',{headers:{Range:'bytes=3-6'}}));
  assert.equal(response.status,206);assert.equal(await response.text(),'3456');
  assert.equal(response.headers.get('Content-Range'),'bytes 3-6/10');
  assert.equal(mediaResponse(jobs,new Request('mkmedia://saved/saved-id',{headers:{Range:'bytes=20-'}})).status,416);
  assert.equal(mediaResponse(jobs,new Request('mkmedia://saved/../../state.json')).status,404);
  jobs[0].status='downloading';assert.equal(mediaResponse(jobs,new Request('mkmedia://saved/saved-id')).status,404);
  jobs[0].status='done';fs.unlinkSync(file);assert.equal(mediaResponse(jobs,new Request('mkmedia://saved/saved-id')).status,404);
});
test('accounts validate inputs, encrypt imports, isolate concurrent leases and disconnect', async () => {
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'mk-accounts-test-'));
  // Test cipher verifies the storage boundary; Electron safeStorage supplies OS encryption in production.
  const encryption={isEncryptionAvailable:()=>true,encryptString:(s:string)=>Buffer.from([...Buffer.from(s)].map(b=>b^171)),decryptString:(b:Buffer)=>Buffer.from([...b].map(b=>b^171)).toString()};
  const accounts=new Accounts(directory,encryption);
  const cookies='# Netscape HTTP Cookie File\n127.0.0.1\tFALSE\t/\tFALSE\t0\tsession\tfixture-only-secret\n';
  assert.throws(()=>validateCookies('not a cookie file'));
  assert.throws(()=>accounts.setBrowser('chrome;anything'));
  accounts.importCookies(cookies);
  assert.equal(fs.readFileSync(path.join(directory,'cookies.encrypted')).includes(Buffer.from('fixture-only-secret')),false);
  assert.equal(JSON.stringify(accounts.status()).includes('fixture-only-secret'),false);
  const first=await accounts.acquire(),second=await accounts.acquire();
  assert.notEqual(first.args[1],second.args[1]);assert.equal(fs.readFileSync(first.args[1],'utf8'),cookies);
  first.dispose();assert.equal(fs.existsSync(first.args[1]),false);assert.equal(fs.existsSync(second.args[1]),true);second.dispose();
  accounts.disconnect();assert.deepEqual((await accounts.acquire()).args,[]);assert.equal(fs.existsSync(path.join(directory,'cookies.encrypted')),false);
  const unavailable=new Accounts(directory,{...encryption,isEncryptionAvailable:()=>false});assert.throws(()=>unavailable.importCookies(cookies),/Secure storage/);
});

test('a 2.1 browser choice that is no longer offered stays readable and the status says why (English and Arabic)', () => {
  const encryption={isEncryptionAvailable:()=>true,encryptString:(v:string)=>Buffer.from(v),decryptString:(v:Buffer)=>v.toString()};
  for (const browser of ['chrome','edge','brave']) {
    const directory=fs.mkdtempSync(path.join(os.tmpdir(),'mk-retired-'));
    const file=path.join(directory,'settings.json'), saved=JSON.stringify({mode:'browser',browser});
    fs.writeFileSync(file,saved);
    const accounts=new Accounts(directory,encryption,'win32');
    const name=browser[0].toUpperCase()+browser.slice(1);
    const status=accounts.status();
    assert.equal(status.mode,'none');
    assert.equal(status.label,`${name} sessions can no longer be read. Import a cookies.txt file instead.`);
    assert.match(localize(status.label,'ar'),new RegExp(`^تعذرت قراءة تسجيل الدخول من ${name}\\. استورد ملف cookies\\.txt`));
    assert.equal(fs.readFileSync(file,'utf8'),saved); // loading changes nothing on disk
    assert.equal(accounts.importCookies('# Netscape HTTP Cookie File\n.a.com\tTRUE\t/\tFALSE\t0\tn\tv\n').label,'Imported browser session'); // choosing something else clears the note
    assert.equal(new Accounts(directory,encryption,'win32').status().label,'Imported browser session');
  }
  const none=new Accounts(fs.mkdtempSync(path.join(os.tmpdir(),'mk-retired-')),encryption,'win32');
  assert.equal(none.status().label,'Not connected');
});
test('browser list: Firefox only on Windows and macOS; a saved Chrome choice falls back to none', () => {
  const encryption={isEncryptionAvailable:()=>true,encryptString:(v:string)=>Buffer.from(v),decryptString:(v:Buffer)=>v.toString()};
  for (const platform of ['win32','darwin']) {
    const directory=fs.mkdtempSync(path.join(os.tmpdir(),'mk-browsers-'));
    fs.writeFileSync(path.join(directory,'settings.json'),JSON.stringify({mode:'browser',browser:'chrome'}));
    const accounts=new Accounts(directory,encryption,platform);
    assert.deepEqual(accounts.browsers,['firefox']);
    assert.equal(accounts.status().mode,'none');
    assert.throws(()=>accounts.setBrowser('chrome'));
    assert.equal(accounts.setBrowser('firefox').mode,'browser');
  }
  assert.ok(new Accounts(fs.mkdtempSync(path.join(os.tmpdir(),'mk-browsers-')),encryption,'linux').browsers.includes('chrome'));
});
test('a stale lease file that cannot be removed does not stop start-up', () => {
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'mk-lease-'));
  fs.writeFileSync(path.join(directory,'lease-00000000-0000-0000-0000-000000000001.txt'),'x');
  const original=fs.unlinkSync;
  (fs as any).unlinkSync=()=>{throw Object.assign(new Error('busy'),{code:'EBUSY'});};
  try { assert.doesNotThrow(()=>new Accounts(directory,{isEncryptionAvailable:()=>true,encryptString:(v:string)=>Buffer.from(v),decryptString:(v:Buffer)=>v.toString()})); } finally { (fs as any).unlinkSync=original; }
});
