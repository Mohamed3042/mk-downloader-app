import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateUrl, normalizeMedia, safeName, qualityArgs, friendlyError, classifyError, resizeFilter, applyMeta, isPrivateTarget, vimeoTarget, safeThumbnail, errorDetail } from '../electron/media';
test('URLs reject executable schemes and embedded credentials, preserve X identity', () => {
  for (const url of ['file:///secret','javascript:alert(1)','https://a:b@example.com','not a URL']) assert.throws(()=>validateUrl(url));
  assert.equal(validateUrl(' https://x.com/owner/status/123?x=1 '),'https://x.com/owner/status/123?x=1');
});
test('portrait video lists by its shorter side, matching the res sort', () => {
  const [item] = normalizeMedia({ id: '1', title: 'T', formats: [{ width: 1080, height: 1920, vcodec: 'h264', acodec: 'none', filesize: 90 }, { width: 720, height: 1280, vcodec: 'h264', acodec: 'none', filesize: 40 }, { vcodec: 'none', acodec: 'aac', filesize: 10 }] }, 'https://x.test/1');
  assert.deepEqual(item.heights, [1080, 720]);
  assert.equal(item.sizes?.['1080'], 100);
});
test('errors read as plain English, with no yt-dlp prefix', () => {
  assert.equal(friendlyError('ERROR: This format is DRM protected; Try selecting another format with --format'), 'This is protected with DRM, so it cannot be saved.');
  assert.match(friendlyError('ERROR: [TikTok] 674: Your IP address is blocked from accessing this post'), /blocking your connection/);
  assert.equal(friendlyError('ERROR: [site] abc: Something odd happened'), 'The download failed. Retry or try another public link.');
});
test('available resolution list excludes DRM and duplicates', () => {
  const item = normalizeMedia({id:'1',title:'Example',formats:[{height:1080,vcodec:'h264',acodec:'none'},{height:1080,vcodec:'h264'},{height:720,vcodec:'h264'},{height:2160,vcodec:'h264',has_drm:true},{acodec:'aac',vcodec:'none'}]},'https://example.com/video')[0];
  assert.deepEqual(item.heights,[1080,720]); assert.equal(item.hasAudio,true); assert.equal(item.hasVideo,true);
});
test('playlists and upcoming streams are excluded', () => {
  assert.throws(()=>normalizeMedia({_type:'playlist',extractor:'youtube:tab'},'https://example.com'));
  assert.throws(()=>normalizeMedia({live_status:'is_upcoming',formats:[{vcodec:'h264'}]},'https://example.com'),/not started/);
  assert.throws(()=>normalizeMedia({_type:'playlist',extractor:'twitter',entries:[{live_status:'is_upcoming'}]},'https://example.com'),/not started/);
});
test('live streams return isLive, even with no codec details yet', () => {
  const live=normalizeMedia({id:'1',title:'On air',is_live:true,formats:[{height:720,vcodec:'h264',acodec:'aac'}]},'https://example.com/live')[0];
  assert.equal(live.isLive,true);assert.deepEqual(live.heights,[720]);
  assert.equal(normalizeMedia({id:'2',live_status:'is_live',formats:[{height:480,vcodec:'h264'}]},'https://example.com/live')[0].isLive,true);
  const bare=normalizeMedia({id:'3',is_live:true},'https://example.com/live')[0];
  assert.equal(bare.isLive,true);assert.equal(bare.hasVideo,true);assert.equal(bare.hasAudio,true);
  assert.equal(normalizeMedia({id:'4',formats:[{vcodec:'h264'}]},'https://example.com/v')[0].isLive,false);
  assert.throws(()=>normalizeMedia({id:'5',is_live:true,formats:[{vcodec:'h264',has_drm:true}]},'https://example.com/live'),/DRM/);
});
test('sizes add the best video at each height to the best audio', () => {
  const item=normalizeMedia({id:'1',formats:[{height:1080,vcodec:'vp9',acodec:'none',filesize:900},{height:1080,vcodec:'h264',acodec:'none',filesize_approx:700},{height:720,vcodec:'h264',acodec:'aac',filesize:300},{height:480,vcodec:'h264',acodec:'none'},{vcodec:'none',acodec:'aac',filesize:50},{vcodec:'none',acodec:'opus',filesize:80}]},'https://example.com/v')[0];
  assert.deepEqual(item.sizes,{1080:980,720:300});
});
test('multi-video posts retain the pasted post and select each item separately', () => {
  const items=normalizeMedia({_type:'playlist',extractor:'twitter',entries:[{id:'a',formats:[{vcodec:'h264',acodec:'aac',height:720}]},{id:'b',formats:[{vcodec:'h264',acodec:'aac',height:1080}]}]},'https://x.com/owner/status/123');
  assert.deepEqual(items.map(i=>i.playlistIndex),[1,2]);assert.ok(items.every(i=>i.url==='https://x.com/owner/status/123'));
});
test('safe file names handle Windows devices, separators and unicode', () => {
  assert.equal(safeName('CON'),'Media_CON');
  assert.equal(safeName('../hello:world? '),'.._hello_world_');
  assert.equal(safeName('ÙÙŠØ¯ÙŠÙˆ Ø¬Ù…ÙŠÙ„'),'ÙÙŠØ¯ÙŠÙˆ Ø¬Ù…ÙŠÙ„');
  assert.ok(safeName('x'.repeat(300)).length<=100);
});
test('the quality cap sits in the sort, so portrait video is not downgraded, and H.264 wins ties', () => {
  assert.deepEqual(qualityArgs('mp4',720),['-S','res:720,fps,vcodec:h264,acodec:aac','-f','bv*+ba/b']);
  assert.deepEqual(qualityArgs('mp4',0),['-S','res,fps,vcodec:h264,acodec:aac','-f','bv*+ba/b']);
  assert.deepEqual(qualityArgs('mp3',192),['-f','bestaudio/best']);
});
test('resize works on the shorter side of the frame', () => {
  assert.equal(resizeFilter(720,1920,1080),'scale=-2:720');
  assert.equal(resizeFilter(720,1080,1920),'scale=720:-2');
  assert.equal(resizeFilter(1080,1080,1920),'');
  assert.equal(resizeFilter(1080,1920,1080),'');
  assert.equal(resizeFilter(0,1920,1080),'');
});
test('META lines ignore Generic file names and flip live once', () => {
  const job:any={title:'Page',live:false};
  assert.equal(applyMeta(job,'{bad'),false);
  assert.equal(applyMeta(job,JSON.stringify({title:'index',extractor_key:'Generic'})),false);assert.equal(job.title,'Page');
  assert.equal(applyMeta(job,JSON.stringify({title:'Manifest',extractor_key:'Generic'})),false);assert.equal(job.title,'Page');
  assert.equal(applyMeta(job,JSON.stringify({title:'index',extractor_key:'Youtube'})),false);assert.equal(job.title,'index');
  assert.equal(applyMeta(job,JSON.stringify({is_live:true,thumbnail:'file:///x'})),true);assert.equal(job.live,true);assert.equal(job.thumbnail,undefined);
  assert.equal(applyMeta(job,JSON.stringify({is_live:true})),false);
});
test('raw failures are classified with URLs stripped first', () => {
  assert.equal(classifyError('ERROR: Unsupported URL: https://x.test/a').code,'unsupported');
  assert.equal(classifyError('ERROR: No suitable extractor').code,'unsupported');
  assert.equal(classifyError('ERROR: Sign in to confirm you are not a bot').code,'needs-session');
  assert.equal(classifyError('ERROR: This video is private').code,'needs-session');
  assert.equal(classifyError('ERROR: This video is DRM protected').code,'protected');
  assert.equal(classifyError('ERROR: HTTP Error 500 at https://x.test/login/cookies').code,'failed');
  assert.ok(!classifyError('Boom https://x.test/secret?token=1').error.includes('token'));
});
test('errors explain login, space and network problems', () => {
  assert.match(friendlyError('Sign in with cookies'),/Settings/);
  assert.match(friendlyError('ENOSPC'),/disk is full/);
  assert.match(friendlyError('Connection timed out'),/connection/i);
});
test('isPrivateTarget flags local and LAN hosts by name only', () => {
  for (const url of ['http://localhost/a', 'http://app.localhost/a', 'http://printer.local/a', 'http://127.0.0.1:8/a', 'http://127.9.9.9/a', 'http://10.0.0.1/a', 'http://172.16.0.1/a', 'http://172.31.255.1/a', 'http://192.168.1.1/a', 'http://169.254.1.1/a', 'http://0.0.0.0/a', 'http://[::1]/a', 'http://[fc00::1]/a', 'http://[fd12::1]/a', 'http://[fe80::1]/a', 'http://router/a', 'http://[::ffff:127.0.0.1]/a', 'http://localhost./a'])
    assert.equal(isPrivateTarget(url), true, url);
  for (const url of ['https://example.com/a', 'http://172.32.0.1/a', 'http://172.15.0.1/a', 'http://8.8.8.8/a', 'http://11.0.0.1/a', 'http://[2606:4700::1]/a', 'https://cdn.site.test/a'])
    assert.equal(isPrivateTarget(url), false, url);
});
test('vimeoTarget maps a vimeo page to the player URL and keeps everything else', () => {
  assert.deepEqual(vimeoTarget('https://vimeo.com/123456789'), { url: 'https://player.vimeo.com/video/123456789', referer: 'https://vimeo.com/' });
  assert.deepEqual(vimeoTarget('https://www.vimeo.com/123456789/abcdef1234'), { url: 'https://player.vimeo.com/video/123456789?h=abcdef1234', referer: 'https://vimeo.com/' });
  assert.deepEqual(vimeoTarget('https://vimeo.com/123456789?x=1'), { url: 'https://player.vimeo.com/video/123456789', referer: 'https://vimeo.com/' });
  assert.deepEqual(vimeoTarget('https://vimeo.com/channels/staffpicks'), { url: 'https://vimeo.com/channels/staffpicks' });
  assert.deepEqual(vimeoTarget('https://example.com/123'), { url: 'https://example.com/123' });
});
test('META with is_live false clears a stale live flag', () => {
  const job: any = { live: true, title: 'x' };
  assert.equal(applyMeta(job, JSON.stringify({ is_live: false })), false);
  assert.equal(job.live, false);
  const keep: any = { live: true };
  applyMeta(keep, JSON.stringify({ title: 'T' }));
  assert.equal(keep.live, true);
});
test('the sign-in error points at the bubble first', () => {
  assert.equal(friendlyError('Sign in to confirm'), 'This site needs you to be signed in. Sign in to it in your browser and use the bubble, or add a sign-in in Settings.');
});

test('safeName cuts by code point and never splits an emoji', () => {
  const name = safeName('a'.repeat(99) + '😀' + 'tail');
  assert.equal(Array.from(name).length, 100);
  assert.ok(name.endsWith('😀'));
  assert.ok(!/[\ud800-\udbff](?![\udc00-\udfff])/.test(name));
});
test('an address at home is known in every spelling, and by the names that only a home network has', () => {
  for (const url of ['http://[::7f00:1]/a', 'http://[64:ff9b::c0a8:101]/a', 'http://[2002:c0a8:101::1]/a', 'http://[fec0::1]/a', 'http://[ff02::1]/a', 'http://224.0.0.1/a', 'http://router.lan/a', 'http://nas.home/a', 'http://fritz.box/a', 'http://pc.localdomain/a', 'http://printer.internal/a', 'http://a.localhost/x'])
    assert.equal(isPrivateTarget(url), true, url);
  for (const url of ['http://198.18.0.1/a', 'https://home.example.com/a', 'https://lan.example/a']) assert.equal(isPrivateTarget(url), false, url);
});
test('private targets include the shared provider range 100.64.0.0/10', () => {
  for (const url of ['http://100.64.0.1/a', 'http://100.100.1.1/a', 'http://100.127.255.255/a']) assert.equal(isPrivateTarget(url), true, url);
  for (const url of ['http://100.63.0.1/a', 'http://100.128.0.1/a']) assert.equal(isPrivateTarget(url), false, url);
});
test('thumbnails must be public http(s) links of at most 2048 characters', () => {
  assert.equal(safeThumbnail('https://cdn.site.test/a.jpg'), 'https://cdn.site.test/a.jpg');
  for (const bad of ['javascript:alert(1)', 'http://192.168.1.1/a.jpg', 'http://100.64.1.1/a.jpg', 'https://u:p@x.test/a.jpg', 'https://x.test/' + 'a'.repeat(2100), 5, undefined]) assert.equal(safeThumbnail(bad), undefined, String(bad));
  const job: any = {};
  applyMeta(job, JSON.stringify({ title: 'T', thumbnail: 'http://10.0.0.5/x.jpg' }));
  assert.equal(job.thumbnail, undefined);
  assert.equal(normalizeMedia({ id: '1', title: 'T', thumbnail: 'http://localhost/x.jpg', formats: [{ vcodec: 'h264', height: 720 }] }, 'https://x.test/1')[0].thumbnail, undefined);
});
test('errorDetail keeps the raw message but drops query strings, cookies, referers and user agents, and caps length', () => {
  const raw = 'Error: ERROR: failed https://x.test/a.m3u8?token=SECRET#frag --cookies C:\\x\\lease.txt --referer https://r.test/p?q=1 --user-agent Mozilla/5.0 Cookie: sid=abc';
  const detail = errorDetail(raw);
  assert.ok(detail.startsWith('ERROR: failed https://x.test/a.m3u8'));
  for (const leaked of ['SECRET', 'frag', 'lease.txt', 'q=1', 'Mozilla', 'sid=abc']) assert.ok(!detail.includes(leaked), leaked);
  assert.equal(errorDetail('x'.repeat(5000)).length, 2000);
});
