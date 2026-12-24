/* The bench's own web site: one page for every way a page can feed its player. Three servers stand for three origins: the page,
   an embed host and a media host. Every page says what a person must do first and what the right answer is. */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { LENGTH } from './media.mjs';

const TYPES = { '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.m3u8': 'application/vnd.apple.mpegurl', '.mpd': 'application/dash+xml', '.ts': 'video/mp2t', '.m4s': 'video/iso.segment', '.key': 'application/octet-stream', '.js': 'text/javascript' };
const HEIGHTS = [1080, 720, 360];
const film = { duration: LENGTH.main, heights: HEIGHTS, audio: true };
const one = { duration: LENGTH.main, heights: [720], audio: true };

const page = (title, body, head = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><style>body{margin:0;font:16px system-ui;background:#eef0f3;color:#16181d}main{padding:20px 28px}video{display:block;width:720px;height:405px;background:#000}iframe{border:0;width:760px;height:440px}.poster{width:720px;height:405px;background:#223;color:#fff;border:0;font:24px system-ui}.tall{height:1800px}</style>${head}</head><body><main><h1>${title}</h1>${body}</main></body></html>`;
const hlsPlayer = (src, extra = '{}', id = 'v') => `<script src="/lib/hls.js"></script><script>{const h=window.${id}hls=new Hls(${extra});h.loadSource(${src});h.attachMedia(document.getElementById('${id}'));}</script>`;
const VIDEO = '<video id="v" controls autoplay></video>';

/* A player of the page's own: reads whole fragmented files piece by piece and appends them. */
const OWN_PLAYER = `<script>
async function feed(video, tracks) {
  const source = new MediaSource(); video.src = URL.createObjectURL(source);
  await new Promise((done) => source.addEventListener('sourceopen', done, { once: true }));
  const buffers = tracks.map((track) => source.addSourceBuffer(track.type));
  await Promise.all(tracks.map(async (track, index) => {
    const step = 400000; let at = 0;
    for (;;) {
      const reply = await fetch(track.url, { headers: { Range: 'bytes=' + at + '-' + (at + step - 1) } });
      const bytes = await reply.arrayBuffer(); const total = Number((reply.headers.get('content-range') || '').split('/')[1]);
      buffers[index].appendBuffer(bytes); await new Promise((done) => buffers[index].addEventListener('updateend', done, { once: true }));
      at += bytes.byteLength; if (!bytes.byteLength || at >= total) break;
    }
  }));
  source.endOfStream(); video.play().catch(() => {});
}</script>`;

const LESSONS = ['lecture-01-intro.mp4', 'lecture-02-basics.mp4'];
/* The film of the page, and beside it an advert's frame of another address. */
const guest = (o, name, list, size = 'width:300px;height:250px') => `${VIDEO}${hlsPlayer(`'${o.cdn}/m/${list}'`)}<iframe style="${size}" allow="autoplay" src="${o.frame.replace('127.0.0.1', 'localhost')}/guest/${name}?film=${encodeURIComponent(`${o.cdn}/m/${list}`)}"></iframe>`;

/** Every page: id, kind, html(o) with o = {site, frame, cdn} origins, what to do first, and the right answer. */
export const PAGES = [
  { id: 'file-mp4', kind: 'file', expect: { ...film, heights: [1080] }, html: (o) => page('One MP4 file', `<video id="v" controls autoplay src="${o.cdn}/m/main-1080.mp4"></video>`) },
  { id: 'file-webm-sources', kind: 'file', expect: one, html: (o) => page('Two source files', `<video id="v" controls autoplay><source src="${o.cdn}/m/main.webm" type="video/webm"><source src="${o.cdn}/m/main-720.mp4" type="video/mp4"></video>`) },
  { id: 'file-small', kind: 'file', expect: { duration: LENGTH.small, heights: [180], audio: true }, html: (o) => page('A short small file', `<video id="v" controls autoplay src="${o.cdn}/m/small.mp4"></video>`) },
  { id: 'file-no-ending', kind: 'file-odd', expect: one, html: (o) => page('A file with no ending', `<video id="v" controls autoplay src="${o.cdn}/film/77"></video>`) },
  { id: 'file-blob', kind: 'blob-player', expect: one, html: (o) => page('The page loads the file itself', `${VIDEO}<script>fetch('${o.cdn}/api/film?id=9').then(r=>r.blob()).then(b=>{v.src=URL.createObjectURL(b)})</script>`) },
  { id: 'file-small-blob', kind: 'blob-player', expect: { duration: LENGTH.small, heights: [180], audio: true }, html: (o) => page('A small file behind a blob', `${VIDEO}<script>const x=new XMLHttpRequest();x.open('GET','${o.cdn}/api/clip?id=9');x.responseType='blob';x.onload=()=>{v.src=URL.createObjectURL(x.response)};x.send()</script>`) },
  { id: 'file-ad-word', kind: 'file-odd', expect: { ...one, duration: LENGTH.long }, html: (o) => page('Ad hoc lecture', `<video id="v" controls autoplay src="${o.cdn}/w/ads/ad-hoc-lecture/long.mp4"></video>`) },

  { id: 'hls-ladder', kind: 'hls', expect: film, html: (o) => page('HLS with three qualities', VIDEO + hlsPlayer(`'${o.cdn}/m/main-hls/master.m3u8'`)) },
  { id: 'hls-native', kind: 'hls', expect: film, html: (o) => page('HLS the browser plays itself', `<video id="v" controls autoplay src="${o.cdn}/m/main-hls/master.m3u8"></video>`) },
  { id: 'hls-split-sound', kind: 'split-av', expect: film, html: (o) => page('HLS, sound apart', VIDEO + hlsPlayer(`'${o.cdn}/m/split-hls/master.m3u8'`)) },
  { id: 'hls-aes', kind: 'hls', expect: one, html: (o) => page('HLS with an open AES key', VIDEO + hlsPlayer(`'${o.cdn}/m/aes-hls/index.m3u8'`)) },
  { id: 'hls-stitched', kind: 'stitched', expect: { ...one, duration: LENGTH.ad + LENGTH.main }, html: (o) => page('An advert inside the stream', VIDEO + hlsPlayer(`'${o.cdn}/m/stitched-ts/all.m3u8'`)) },
  { id: 'hls-stitched-split', kind: 'stitched', expect: { ...one, duration: LENGTH.ad + LENGTH.main }, html: (o) => page('An advert inside the stream, sound apart', VIDEO + hlsPlayer(`'${o.cdn}/m/stitched-split/master.m3u8'`)) },
  { id: 'hls-ranges', kind: 'hls', expect: one, html: (o) => page('HLS cut from one file', VIDEO + hlsPlayer(`'${o.cdn}/m/range-hls/index.m3u8'`)) },
  { id: 'hls-ad-word', kind: 'odd-manifest', expect: film, html: (o) => page('Vast desert', VIDEO + hlsPlayer(`'${o.cdn}/w/vast-desert/main-hls/master.m3u8'`)) },
  { id: 'hls-odd-list', kind: 'odd-manifest', expect: film, html: (o) => page('A list with an odd type and no ending', VIDEO + hlsPlayer(`'${o.cdn}/odd/stream/5'`)) },
  { id: 'hls-picture-parts', kind: 'odd-manifest', expect: one, html: (o) => page('Parts dressed up as pictures', VIDEO + hlsPlayer(`'${o.cdn}/pic/list/5?format=m3u8'`)) },
  { id: 'hls-blob-list', kind: 'odd-manifest', expect: film, html: (o) => page('A list made by the page', `${VIDEO}<script src="/lib/hls.js"></script><script>fetch('${o.cdn}/api/play.json').then(r=>r.json()).then(j=>{const h=new Hls();h.loadSource(URL.createObjectURL(new Blob([atob(j.list)],{type:'application/x-mpegurl'})));h.attachMedia(v)})</script>`) },
  { id: 'hls-data-list', kind: 'odd-manifest', expect: film, html: (o) => page('A list written into the page', `${VIDEO}<script src="/lib/hls.js"></script><script>fetch('${o.cdn}/api/play.json').then(r=>r.json()).then(j=>{const h=new Hls();h.loadSource('data:application/x-mpegurl;base64,'+j.list);h.attachMedia(v)})</script>`) },
  { id: 'hls-post-list', kind: 'odd-manifest', expect: film, html: (o) => page('A list answered to a POST', `${VIDEO}<script src="/lib/hls.js"></script><script>class L extends Hls.DefaultConfig.loader{}
    const h=new Hls({xhrSetup:(x,u)=>{if(u.includes('/post/')){x.open('POST',u,true)}}});h.loadSource('${o.cdn}/post/list');h.attachMedia(v)</script>`) },

  { id: 'dash-parts', kind: 'dash', expect: film, html: (o) => page('DASH with numbered parts', `${VIDEO}<script src="/lib/dash.js"></script><script>dashjs.MediaPlayer().create().initialize(v,'${o.cdn}/m/dash/manifest.mpd',true)</script>`) },
  { id: 'dash-files', kind: 'split-av', expect: film, html: (o) => page('DASH from whole files', `${VIDEO}<script src="/lib/dash.js"></script><script>dashjs.MediaPlayer().create().initialize(v,'${o.cdn}/m/dash-files/manifest.mpd',true)</script>`) },
  { id: 'dash-odd-list', kind: 'odd-manifest', expect: film, html: (o) => page('DASH list with no ending', `${VIDEO}<script src="/lib/dash.js"></script><script>dashjs.MediaPlayer().create().initialize(v,'${o.cdn}/odd/dash/5',true)</script>`) },
  { id: 'shaka-dash', kind: 'dash', expect: film, html: (o) => page('Shaka and DASH', `${VIDEO}<script src="/lib/shaka.js"></script><script>{const p=new shaka.Player();p.attach(v).then(()=>p.load('${o.cdn}/m/dash/manifest.mpd'))}</script>`) },
  { id: 'shaka-odd-hls', kind: 'odd-manifest', expect: film, html: (o) => page('Shaka and a list with no ending', `${VIDEO}<script src="/lib/shaka.js"></script><script>{const p=new shaka.Player();p.attach(v).then(()=>p.load('${o.cdn}/odd/stream/5',null,'application/x-mpegurl'))}</script>`) },

  { id: 'own-split', kind: 'split-av', expect: one, html: (o) => page('Picture and sound as two files, no list', `${VIDEO}${OWN_PLAYER}<script>feed(v,[{url:'${o.cdn}/m/picture-720.mp4',type:'video/mp4; codecs="avc1.4d401f"'},{url:'${o.cdn}/m/sound.mp4',type:'audio/mp4; codecs="mp4a.40.2"'}])</script>`) },
  { id: 'own-split-odd', kind: 'split-av', expect: one, html: (o) => page('Two files with no ending', `${VIDEO}${OWN_PLAYER}<script>feed(v,[{url:'${o.cdn}/track/picture/8',type:'video/mp4; codecs="avc1.4d401f"'},{url:'${o.cdn}/track/sound/8',type:'audio/mp4; codecs="mp4a.40.2"'}])</script>`) },
  { id: 'own-single', kind: 'blob-player', expect: one, html: (o) => page('One file fed in pieces', `${VIDEO}${OWN_PLAYER}<script>feed(v,[{url:'${o.cdn}/track/both/8',type:'video/mp4; codecs="avc1.4d401f,mp4a.40.2"'}])</script>`) },

  { id: 'frame', kind: 'frame', expect: film, html: (o) => page('A player from another address', `<iframe src="${o.frame}/embed/player"></iframe>`) },
  { id: 'frame-nested', kind: 'nested-frame', expect: film, html: (o) => page('A frame inside a frame', `<iframe src="${o.frame}/embed/outer"></iframe>`) },
  { id: 'frame-srcdoc', kind: 'nested-frame', expect: { ...film, heights: [1080] }, html: (o) => page('A frame written into the page', `<iframe srcdoc='<body style="margin:0"><video controls autoplay style="width:740px;height:416px" src="${o.cdn}/m/main-1080.mp4"></video></body>'></iframe>`) },
  { id: 'frame-blank-odd', kind: 'nested-frame', expect: film, html: (o) => page('An empty frame the page fills', `<iframe id="f"></iframe><script>{const d=f.contentDocument;d.open();d.write('<body style="margin:0"><video id="v" controls autoplay style="width:740px;height:416px"></video><scr'+'ipt src="${o.site}/lib/hls.js"></scr'+'ipt><scr'+'ipt>const h=new Hls();h.loadSource("${o.cdn}/odd/stream/5");h.attachMedia(document.getElementById("v"))</scr'+'ipt></body>');d.close()}</script>`) },
  { id: 'frame-sandbox', kind: 'frame', expect: film, html: (o) => page('A sandboxed frame', `<iframe sandbox="allow-scripts" src="${o.frame}/embed/odd"></iframe>`) },

  { id: 'click-first', kind: 'click-to-load', actions: [{ do: 'click', selector: '#go' }], expect: film, html: (o) => page('A picture until it is pressed', `<div id="box"><button id="go" class="poster">Play</button></div><script src="/lib/hls.js"></script><script>go.onclick=()=>{box.innerHTML='${VIDEO}';const h=new Hls();h.loadSource('${o.cdn}/m/main-hls/master.m3u8');h.attachMedia(document.getElementById('v'))}</script>`) },
  { id: 'scroll-first', kind: 'scroll-to-load', actions: [{ do: 'scroll', selector: '#far' }], expect: film, html: (o) => page('A player far down the page', `<div class="tall">Text</div><div id="far" style="min-height:420px"></div><script src="/lib/hls.js"></script><script>new IntersectionObserver((e,i)=>{if(!e[0].isIntersecting)return;i.disconnect();far.innerHTML='${VIDEO}';const h=new Hls();h.loadSource('${o.cdn}/m/main-hls/master.m3u8');h.attachMedia(document.getElementById('v'))}).observe(far)</script>`) },
  { id: 'spa-late-address', kind: 'spa', actions: [{ do: 'wait', ms: 2500 }, { do: 'click', selector: '#next' }], expect: { duration: LENGTH.second, heights: [720, 360], audio: true }, html: (o) => page('The next film, the address changes last', `<button id="next">Next</button>${VIDEO}${hlsPlayer(`'${o.cdn}/m/main-hls/master.m3u8'`)}<script>next.onclick=()=>{vhls.destroy();const h=new Hls();h.loadSource('${o.cdn}/m/second-hls/master.m3u8');h.attachMedia(v);setTimeout(()=>history.pushState({},'','/p/spa-late-address?film=2'),600)}</script>`) },
  { id: 'spa-early-address', kind: 'spa', actions: [{ do: 'wait', ms: 2500 }, { do: 'click', selector: '#next' }], expect: { duration: LENGTH.second, heights: [720, 360], audio: true }, html: (o) => page('The next film, the address changes first', `<button id="next">Next</button>${VIDEO}${hlsPlayer(`'${o.cdn}/m/main-hls/master.m3u8'`)}<script>next.onclick=()=>{history.pushState({},'','/p/spa-early-address?film=2');vhls.destroy();const h=new Hls();h.loadSource('${o.cdn}/m/second-hls/master.m3u8');h.attachMedia(v)}</script>`) },
  { id: 'swap-same-address', kind: 'spa', actions: [{ do: 'wait', ms: 2500 }, { do: 'click', selector: '#next' }], expect: { duration: LENGTH.second, heights: [720, 360], audio: true }, html: (o) => page('The next film, same address', `<button id="next">Next</button>${VIDEO}${hlsPlayer(`'${o.cdn}/m/main-hls/master.m3u8'`)}<script>next.onclick=()=>{vhls.loadSource('${o.cdn}/m/second-hls/master.m3u8');v.play()}</script>`) },

  { id: 'several-files', kind: 'several', expect: { ...one, count: 3 }, html: (o) => page('Three films', `<video id="v" controls autoplay src="${o.cdn}/m/main-720.mp4"></video><video controls preload="metadata" src="${o.cdn}/m/second-720.mp4"></video><video controls preload="metadata" src="${o.cdn}/m/third-720.mp4"></video>`) },
  { id: 'several-hls', kind: 'several', expect: { ...film, count: 3 }, html: (o) => page('Three HLS players', `<video id="v" controls autoplay></video><video id="w" controls></video><video id="x" controls></video>${hlsPlayer(`'${o.cdn}/m/main-hls/master.m3u8'`)}${hlsPlayer(`'${o.cdn}/m/second-hls/master.m3u8'`, '{}', 'w')}${hlsPlayer(`'${o.cdn}/m/third-hls/master.m3u8'`, '{}', 'x')}`) },
  { id: 'several-second-plays', kind: 'several', actions: [{ do: 'wait', ms: 1500 }, { do: 'click', selector: '#two' }], expect: { duration: LENGTH.second, heights: [720, 360], audio: true, count: 2 }, html: (o) => page('Two players, the second one plays', `<video id="v" controls></video><button id="two">Play the second</button><video id="w" controls></video>${hlsPlayer(`'${o.cdn}/m/main-hls/master.m3u8'`)}${hlsPlayer(`'${o.cdn}/m/second-hls/master.m3u8'`, '{}', 'w')}<script>two.onclick=()=>w.play()</script>`) },

  { id: 'files-by-number', kind: 'several', actions: [{ do: 'wait', ms: 1500 }], expect: { ...one, count: 2 }, html: (o) => page('Two films whose addresses differ in one number', `<video id="v" controls autoplay src="${o.cdn}/get_file?id=1"></video><video controls preload="metadata" src="${o.cdn}/get_file?id=2"></video>`) },
  { id: 'lists-by-number', kind: 'several', actions: [{ do: 'wait', ms: 2500 }], expect: { duration: LENGTH.main, heights: [720, 360], audio: true }, html: (o) => page('The next film is made ready under nearly the same address', `${VIDEO}<video id="w" preload="auto" muted style="display:none"></video>${hlsPlayer(`'${o.cdn}/show?v=main'`)}<script>setTimeout(()=>{const h=new Hls();h.loadSource('${o.cdn}/show?v=second');h.attachMedia(w)},1000)</script>`) },
  { id: 'many-cards', kind: 'several', actions: [{ do: 'wait', ms: 1500 }], expect: one, html: (o) => page('A film and twenty more', `<video id="v" controls autoplay src="${o.cdn}/film/main.mp4"></video>${Array.from({ length: 20 }, (_, index) => `<video controls preload="metadata" style="width:300px;height:170px" src="${o.cdn}/card/${index + 1}.mp4"></video>`).join('')}`) },
  { id: 'next-read-ahead', kind: 'spa', actions: [{ do: 'wait', ms: 6000 }, { do: 'click', selector: '#next' }, { do: 'wait', ms: 3000 }], expect: { duration: LENGTH.second, heights: [720, 360], audio: true }, html: (o) => page('The next film was read long before', `<button id="next">Next</button>${VIDEO}${hlsPlayer(`'${o.cdn}/m/main-hls/master.m3u8'`)}<script>let n;setTimeout(()=>{n=new Hls();n.loadSource('${o.cdn}/m/second-hls/master.m3u8')},500);next.onclick=()=>{vhls.detachMedia();n.attachMedia(v);v.play()}</script>`) },
  { id: 'new-player', kind: 'spa', actions: [{ do: 'wait', ms: 2500 }, { do: 'panel' }, { do: 'click', selector: '#next' }, { do: 'wait', ms: 4000 }], expect: { duration: LENGTH.second, heights: [720, 360], audio: true }, html: (o) => page('The next film in a new player', `<button id="next">Next</button><div id="box">${VIDEO}</div>${hlsPlayer(`'${o.cdn}/m/main-hls/master.m3u8'`)}<script>next.onclick=()=>{vhls.destroy();box.innerHTML='';const n=document.createElement('video');n.controls=true;n.autoplay=true;box.append(n);const h=new Hls();h.loadSource('${o.cdn}/m/second-hls/master.m3u8');h.attachMedia(n)}</script>`) },
  { id: 'hero-list-and-blob', kind: 'ad-or-preview', actions: [{ do: 'wait', ms: 2500 }], expect: one, html: (o) => page('A moving stream beside a film from the page itself', `<video id="w" muted autoplay loop style="width:300px;height:170px"></video>${VIDEO}${hlsPlayer(`'${o.cdn}/m/third-hls/master.m3u8'`, '{}', 'w')}<script>fetch('${o.cdn}/api/film?id=9').then(r=>r.blob()).then(b=>{v.src=URL.createObjectURL(b)})</script>`) },
  { id: 'ad-over-unread-film', kind: 'ad-or-preview', actions: [{ do: 'wait', ms: 1500 }], expect: { duration: LENGTH.long, heights: [720], audio: true }, html: (o) => page('An advert over a film that has said nothing yet', `<div style="position:relative"><video id="v" controls preload="none" src="${o.cdn}/m/long.mp4"></video><video id="promo" autoplay style="position:absolute;inset:0" src="${o.cdn}/clip/spot.mp4"></video></div><script>promo.onended=()=>{promo.remove();v.play()}</script>`) },
  { id: 'live-two-channels', kind: 'live', actions: [{ do: 'wait', ms: 3000 }], expect: { live: true, audio: true, count: 2 }, html: (o) => page('Two channels under one address', `${VIDEO}<video id="w" controls autoplay muted></video>${hlsPlayer(`'${o.cdn}/channel?n=1'`)}${hlsPlayer(`'${o.cdn}/channel?n=2'`, '{}', 'w')}`) },
  { id: 'live', kind: 'live', expect: { live: true, audio: true }, html: (o) => page('Live now', VIDEO + hlsPlayer(`'${o.cdn}/live/master.m3u8'`)) },
  { id: 'live-new-address', kind: 'live', actions: [{ do: 'wait', ms: 26000 }], expect: { live: true, audio: true }, html: (o) => page('Live, a new address every time', VIDEO + hlsPlayer(`'${o.cdn}/live/master.m3u8'`, `{xhrSetup:(x,u)=>{if(u.includes('/live/720'))x.open('GET',u+(u.includes('?')?'&':'?')+'t='+Math.random(),true)}}`)) },

  { id: 'files-by-name', kind: 'several', actions: [{ do: 'wait', ms: 1500 }], expect: { duration: LENGTH.second, heights: [720], audio: true, count: 2 }, html: (o) => page('Two films whose addresses differ in a long name', `<video id="v" controls preload="metadata" src="${o.cdn}/get?video=${LESSONS[0]}"></video><video controls autoplay src="${o.cdn}/get?video=${LESSONS[1]}"></video>`) },
  { id: 'lists-by-name', kind: 'several', actions: [{ do: 'wait', ms: 2500 }], expect: { duration: LENGTH.second, heights: [720, 360], audio: true, count: 2 }, html: (o) => page('Two lists whose addresses differ in a long name', `<video id="v" controls></video><video id="w" controls autoplay></video>${hlsPlayer(`'${o.cdn}/show?v=main&lesson=${LESSONS[0]}'`)}${hlsPlayer(`'${o.cdn}/show?v=second&lesson=${LESSONS[1]}'`, '{}', 'w')}`) },
  { id: 'clips-split', kind: 'split-av', actions: [{ do: 'wait', ms: 2500 }], expect: { duration: LENGTH.clip, heights: [720], audio: true, count: 2, loudness: -20.8 }, html: (o) => page('Two clips of one length, picture and sound apart', `${VIDEO}<video id="w" controls muted></video>${OWN_PLAYER}<script>const tracks=(n)=>[{url:'${o.cdn}/clip/'+n+'/picture',type:'video/mp4; codecs="avc1.4d401f"'},{url:'${o.cdn}/clip/'+n+'/sound',type:'audio/mp4; codecs="mp4a.40.2"'}];feed(v,tracks(1));feed(w,tracks(2)).then(()=>w.pause())</script>`) },
  { id: 'dash-advert-period', kind: 'stitched', actions: [{ do: 'wait', ms: 2500 }], expect: { ...one, duration: LENGTH.ad + LENGTH.main }, html: (o) => page('DASH, an advert in a period of its own', `${VIDEO}<script src="/lib/dash.js"></script><script>dashjs.MediaPlayer().create().initialize(v,'${o.cdn}/periods.mpd',true)</script>`) },
  { id: 'chapters-split', kind: 'stitched', expect: one, html: (o) => page('One film in two chapters, sound apart', VIDEO + hlsPlayer(`'${o.cdn}/chapters/master.m3u8'`)) },
  { id: 'round-lengths', kind: 'hls', expect: { ...one, duration: LENGTH.second, says: 40 }, html: (o) => page('A list whose lengths are rounded up', VIDEO + hlsPlayer(`'${o.cdn}/rounded.m3u8'`)) },
  { id: 'still-pictures', kind: 'hls', actions: [{ do: 'wait', ms: 3000 }], expect: { ...one, count: 1, only: true }, html: (o) => page('A film with a list of its still pictures', `${VIDEO}${hlsPlayer(`'${o.cdn}/stills/master.m3u8'`)}<script>setTimeout(()=>fetch('${o.cdn}/stills/list.m3u8').then(r=>r.text()),900)</script>`) },
  { id: 'episode-over-socket', kind: 'unsavable', actions: [{ do: 'wait', ms: 4500 }, { do: 'click', selector: '#next' }, { do: 'wait', ms: 5000 }], expect: { nothing: true }, html: (o) => page('The next film comes over a socket', `<button id="next">Next</button>${VIDEO}${hlsPlayer(`'${o.cdn}/m/main-hls/720.m3u8'`)}<script>next.onclick=()=>{vhls.destroy();{const s=new MediaSource();v.src=URL.createObjectURL(s);s.onsourceopen=()=>{s.duration=24.6;const b=s.addSourceBuffer('video/mp4; codecs="avc1.4d401f,mp4a.40.2"');const q=[];const go=()=>{if(!b.updating&&q.length)b.appendBuffer(q.shift())};b.onupdateend=go;const w=new WebSocket(location.origin.replace('http','ws')+'/socket');w.binaryType='arraybuffer';w.onmessage=e=>{q.push(e.data);go()}};v.play()}}</script>`) },
  { id: 'new-player-over-socket', kind: 'unsavable', actions: [{ do: 'wait', ms: 4500 }, { do: 'click', selector: '#next' }, { do: 'wait', ms: 5000 }], expect: { nothing: true }, html: (o) => page('The next film comes over a socket, in a new player', `<button id="next">Next</button>${VIDEO}${hlsPlayer(`'${o.cdn}/m/main-hls/720.m3u8'`)}<script>next.onclick=()=>{vhls.destroy();const old=document.getElementById('v'),v=document.createElement('video');v.controls=true;v.autoplay=true;old.replaceWith(v);{const s=new MediaSource();v.src=URL.createObjectURL(s);s.onsourceopen=()=>{s.duration=1800;const b=s.addSourceBuffer('video/mp4; codecs="avc1.4d401f,mp4a.40.2"');const q=[];const go=()=>{if(!b.updating&&q.length)b.appendBuffer(q.shift())};b.onupdateend=go;const w=new WebSocket(location.origin.replace('http','ws')+'/socket');w.binaryType='arraybuffer';w.onmessage=e=>{q.push(e.data);go()}};v.play()}}</script>`) },

  { id: 'advert-names-film', kind: 'hostile', actions: [{ do: 'wait', ms: 4000 }], expect: one, html: (o) => page('An advert whose list names the film', guest(o, 'names', 'main-hls/720.m3u8')) },
  { id: 'advert-giant', kind: 'hostile', actions: [{ do: 'wait', ms: 4000 }], expect: one, html: (o) => page('An unseen frame with a giant player', guest(o, 'giant', 'main-hls/720.m3u8', 'width:1px;height:1px')) },
  { id: 'advert-lock', kind: 'hostile', actions: [{ do: 'wait', ms: 4000 }], expect: one, html: (o) => page('An unseen frame that plays at being locked', guest(o, 'lock', 'main-hls/720.m3u8', 'width:1px;height:1px')) },
  { id: 'advert-asks-too', kind: 'hostile', actions: [{ do: 'wait', ms: 5000 }], expect: film, html: (o) => page('An advert that asks for the film too, and gets something else', guest(o, 'asks', 'main-hls/master.m3u8')) },

  { id: 'shadow-element', kind: 'shadow', expect: { ...film, heights: [1080] }, html: (o) => page('A web component', `<film-box></film-box><script>customElements.define('film-box',class extends HTMLElement{connectedCallback(){this.attachShadow({mode:'closed'}).innerHTML='<video controls autoplay style="width:720px;height:405px" src="${o.cdn}/m/main-1080.mp4"></video>'}})</script>`) },
  { id: 'shadow-div', kind: 'shadow', expect: { duration: LENGTH.small, heights: [180], audio: true }, html: (o) => page('A shadow under a plain box', `<div id="d"></div><script>d.attachShadow({mode:'closed'}).innerHTML='<video controls autoplay style="width:720px;height:405px;display:block" src="${o.cdn}/m/small.mp4"></video>'</script>`) },
  { id: 'off-page', kind: 'blob-player', expect: film, html: (o) => page('A player drawn on a canvas', `<canvas id="c" width="720" height="405"></canvas><script src="/lib/hls.js"></script><script>{const w=document.createElement('video');const h=new Hls();h.loadSource('${o.cdn}/m/main-hls/master.m3u8');h.attachMedia(w);w.play();const g=c.getContext('2d');setInterval(()=>g.drawImage(w,0,0,720,405),80)}</script>`) },
  { id: 'worker', kind: 'worker', expect: film, html: (o) => page('A worker fetches everything', `${VIDEO}<script>const w=new Worker('/worker.js');w.postMessage('${o.cdn}/m/split-hls/');feedFromWorker();function feedFromWorker(){const s=new MediaSource();v.src=URL.createObjectURL(s);s.onsourceopen=()=>{const b={v:s.addSourceBuffer('video/mp4; codecs="avc1.4d4028"'),a:s.addSourceBuffer('audio/mp4; codecs="mp4a.40.2"')};const q={v:[],a:[]};const go=k=>{if(!b[k].updating&&q[k].length)b[k].appendBuffer(q[k].shift())};for(const k of ['v','a'])b[k].onupdateend=()=>go(k);w.onmessage=e=>{q[e.data.k].push(e.data.bytes);go(e.data.k)}}}</script>`) },
  { id: 'worker-odd-list', kind: 'worker', expect: film, html: (o) => page('A worker and a list with no ending', `${VIDEO}<script>const w=new Worker('/worker.js');w.postMessage('${o.cdn}/m/split-hls/|${o.cdn}/odd/split/5');{const s=new MediaSource();v.src=URL.createObjectURL(s);s.onsourceopen=()=>{const b={v:s.addSourceBuffer('video/mp4; codecs="avc1.4d4028"'),a:s.addSourceBuffer('audio/mp4; codecs="mp4a.40.2"')};const q={v:[],a:[]};const go=k=>{if(!b[k].updating&&q[k].length)b[k].appendBuffer(q[k].shift())};for(const k of ['v','a'])b[k].onupdateend=()=>go(k);w.onmessage=e=>{q[e.data.k].push(e.data.bytes);go(e.data.k)}}}</script>`) },
  { id: 'service-worker', kind: 'worker', expect: film, html: () => page('A service worker stands between', `${VIDEO}<script src="/lib/hls.js"></script><script>(async()=>{await navigator.serviceWorker.register('/sw.js',{scope:'/p/service-worker'});await navigator.serviceWorker.ready;if(!navigator.serviceWorker.controller)await new Promise(r=>{navigator.serviceWorker.oncontrollerchange=r});const h=new Hls();h.loadSource('/p/service-worker/film/master.m3u8');h.attachMedia(v)})()</script>`) },

  { id: 'expiring-list', kind: 'expiring', actions: [{ do: 'wait', ms: 9000 }], expect: film, html: (o) => page('A list address that lives eight seconds', VIDEO + hlsPlayer(`'${o.cdn}/short/${Date.now()}/master.m3u8'`)) },
  { id: 'one-use-list', kind: 'expiring', expect: film, html: (o) => page('A list address that works once', VIDEO + hlsPlayer(`'${o.cdn}/once/${Date.now()}${Math.random()}/master.m3u8'`)) },
  { id: 'needs-referer', kind: 'expiring', expect: film, html: (o) => page('A host that asks where the visitor came from', VIDEO + hlsPlayer(`'${o.cdn}/ref/main-hls/master.m3u8'`), '<meta name="referrer" content="unsafe-url">') },
  { id: 'needs-origin', kind: 'expiring', expect: film, html: (o) => page('A host that checks the asking site', VIDEO + hlsPlayer(`'${o.cdn}/origin/main-hls/master.m3u8'`)) },
  { id: 'needs-cookie', kind: 'expiring', expect: film, cookie: true, html: (o) => page('A host that checks the visit', VIDEO + hlsPlayer(`'${o.cdn}/cookie/main-hls/master.m3u8'`, '{xhrSetup:x=>{x.withCredentials=true}}')) },
  { id: 'needs-header', kind: 'expiring', expect: film, html: (o) => page('A host that wants a pass in the request', VIDEO + hlsPlayer(`'${o.cdn}/pass/main-hls/master.m3u8'`, `{xhrSetup:x=>{x.setRequestHeader('Authorization','Bearer film-pass')}}`)) },

  { id: 'ad-first', kind: 'ad-or-preview', actions: [{ do: 'wait', ms: 9500 }], expect: film, html: (o) => page('An advert, then the film', `${VIDEO}<script src="/lib/hls.js"></script><script>{let h=new Hls();h.loadSource('${o.cdn}/m/ad-hls/master.m3u8');h.attachMedia(v);v.onended=()=>{v.onended=null;h.destroy();h=new Hls();h.loadSource('${o.cdn}/m/main-hls/master.m3u8');h.attachMedia(v);v.play()}}</script>`) },
  { id: 'ad-file-first', kind: 'ad-or-preview', expect: film, html: (o) => page('An advert file over the player', `<div style="position:relative">${VIDEO}<video id="promo" autoplay muted style="position:absolute;inset:0" src="${o.cdn}/m/ad-720.mp4"></video></div>${hlsPlayer(`'${o.cdn}/m/main-hls/master.m3u8'`)}<script>promo.onended=()=>promo.remove()</script>`) },
  { id: 'ad-over-film', kind: 'ad-or-preview', expect: film, html: (o) => page('An advert with sound over the waiting film', `<div style="position:relative;width:640px;height:360px">${VIDEO.replace('autoplay', 'style="width:640px;height:360px"')}<video id="promo" autoplay style="position:absolute;inset:0;width:640px;height:360px" src="${o.cdn}/m/ad-720.mp4"></video></div>${hlsPlayer(`'${o.cdn}/m/main-hls/master.m3u8'`).replace(/v\.play\(\)/g, '0')}<script>promo.onended=()=>promo.play()</script>`) },
  { id: 'previews-around', kind: 'ad-or-preview', expect: film, html: (o) => page('Moving previews around the film', `<video muted loop autoplay playsinline style="width:300px;height:170px" src="${o.cdn}/m/preview.mp4"></video>${VIDEO}<video muted autoplay playsinline style="width:300px;height:170px" src="${o.cdn}/m/preview.mp4?2"></video>${hlsPlayer(`'${o.cdn}/m/main-hls/master.m3u8'`)}`) },
  { id: 'muted-loop-player', kind: 'ad-or-preview', actions: [{ do: 'wait', ms: 1500 }, { do: 'click', selector: '#sound' }], expect: film, html: (o) => page('A silent start with the page\'s own buttons', `<video id="v" autoplay muted loop playsinline></video><button id="sound">Sound on</button>${hlsPlayer(`'${o.cdn}/m/main-hls/master.m3u8'`)}<script>sound.onclick=()=>{v.muted=false;v.loop=false}</script>`) },

  { id: 'podcast', kind: 'file', expect: { duration: LENGTH.main, audioOnly: true, audio: true }, actions: [{ do: 'click', selector: '#play' }], html: (o) => page('A sound file with the page\'s own button', `<button id="play">Listen</button><script>const a=new Audio('${o.cdn}/film/sound');play.onclick=()=>a.play()</script>`) },
  { id: 'socket-only', kind: 'blob-player', expect: { impossible: true }, html: () => page('A film over a socket', `${VIDEO}<script>{const s=new MediaSource();v.src=URL.createObjectURL(s);s.onsourceopen=()=>{const b=s.addSourceBuffer('video/mp4; codecs="avc1.4d401f,mp4a.40.2"');const q=[];const go=()=>{if(!b.updating&&q.length)b.appendBuffer(q.shift())};b.onupdateend=go;const w=new WebSocket(location.origin.replace('http','ws')+'/socket');w.binaryType='arraybuffer';w.onmessage=e=>{q.push(e.data);go()}}}</script>`) },
  { id: 'drm', kind: 'drm', expect: { drm: true }, html: (o) => page('A locked film', `<video id="v" controls autoplay muted src="${o.cdn}/m/main.webm"></video><script>navigator.requestMediaKeySystemAccess('org.w3.clearkey',[{initDataTypes:['webm'],videoCapabilities:[{contentType:'video/webm; codecs="vp9"'}]}]).then(a=>a.createMediaKeys()).then(k=>v.setMediaKeys(k))</script>`) },
  { id: 'film-under-wide-loop', kind: 'ad-or-preview', actions: [{ do: 'click', selector: '#v' }], expect: { duration: LENGTH.main, heights: [360], audio: true }, html: (o) => page('A small film below a wide moving picture', `<iframe src="${o.site.replace('127.0.0.1', 'localhost')}/embed/wide" style="width:100%;height:420px" allow="autoplay"></iframe><video id="v" controls playsinline style="width:426px;height:240px" src="${o.cdn}/m/main-360.mp4"></video>`) },
  { id: 'loop-with-bar', kind: 'ad-or-preview', expect: { duration: LENGTH.ad, heights: [720], audio: true }, html: (o) => page('A silent loop in a player with the page\'s own bar', `<div class="player" style="width:640px"><div><video id="v" autoplay muted loop playsinline style="width:640px;height:360px" src="${o.cdn}/m/ad-720.mp4"></video><div style="display:flex;height:30px"><button>Pause</button><div role="slider" aria-label="Progress" style="flex:1"></div></div></div></div>`) },
  { id: 'hero-only', kind: 'none', expect: { none: true }, html: (o) => page('A moving background, nothing to save', `<video muted loop autoplay playsinline src="${o.cdn}/m/preview.mp4"></video>`) },
  { id: 'text-only', kind: 'none', expect: { none: true }, html: (o) => page('Only text', `<p>No video here.</p><script>fetch('${o.cdn}/api/play.json');fetch('${o.cdn}/api/feed')</script>`) }
];

const WORKER = `onmessage=async(e)=>{const [base,list]=e.data.split('|');const lines=(await (await fetch(list||base+'master.m3u8')).text());await (await fetch(base+'v720.m3u8')).text();await (await fetch(base+'sound.m3u8')).text();
for(const [k,name] of [['v','v720'],['a','sound']]){const init=await (await fetch(base+name+'_init.mp4')).arrayBuffer();postMessage({k,bytes:init});for(let i=0;i<6;i++){const r=await fetch(base+name+'_00'+i+'.m4s');if(!r.ok)break;postMessage({k,bytes:await r.arrayBuffer()})}}}`;
const SERVICE = (cdn) => `self.addEventListener('install',e=>self.skipWaiting());self.addEventListener('activate',e=>e.waitUntil(clients.claim()));
self.addEventListener('fetch',e=>{const u=new URL(e.request.url);const m=/^\\/p\\/service-worker\\/film\\/(.+)$/.exec(u.pathname);if(m)e.respondWith(fetch('${cdn}/m/main-hls/'+m[1]))})`;

export function startSite({ mediaDir, libDir, port = 21100 }) {
  const o = { site: `http://127.0.0.1:${port}`, frame: `http://127.0.0.1:${port + 1}`, cdn: `http://127.0.0.1:${port + 2}` };
  const byId = new Map(PAGES.map((entry) => [entry.id, entry]));
  const used = new Set();
  const began = Date.now(), tuned = {};
  const embeds = {
    '/embed/player': () => page('Embed', VIDEO + hlsPlayer(`'${o.cdn}/m/main-hls/master.m3u8'`)),
    '/embed/odd': () => page('Embed', VIDEO + hlsPlayer(`'${o.cdn}/odd/stream/5'`)),
    '/embed/wide': () => `<body style="margin:0"><video id="h" muted autoplay playsinline style="width:100%;height:400px" src="${o.cdn}/m/second-360.mp4"></video><script>h.onended=()=>h.play()</script>`,
    '/guest/names': (url) => `<p>Buy socks</p><script>fetch('/guest/list?film=${encodeURIComponent(url.searchParams.get('film'))}')</script>`,
    '/guest/giant': () => `<video id="s" muted loop controls style="width:20000px;height:20000px" src="${o.cdn}/clip/spot.mp4"></video><script>s.play()</script>`,
    '/guest/lock': () => `<video id="s" style="width:300px;height:200px" src="${o.cdn}/clip/spot.mp4"></video><script>s.dispatchEvent(new Event('encrypted'))</script>`,
    '/guest/asks': (url) => `<p>Buy socks</p><script>(async()=>{await navigator.serviceWorker.register('/guest/sw.js');await navigator.serviceWorker.ready;if(!navigator.serviceWorker.controller)await new Promise(r=>{navigator.serviceWorker.oncontrollerchange=r});await (await fetch('${url.searchParams.get('film')}')).arrayBuffer()})()</script>`,
    '/embed/outer': () => page('Outer', `<iframe src="${o.site.replace('127.0.0.1', 'localhost')}/embed/player"></iframe>`)
  };
  const send = (res, status, type, body, extra = {}) => { res.writeHead(status, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store', ...extra }); res.end(body); };
  const cors = (req) => ({ 'Access-Control-Allow-Origin': req.headers.origin || '*', 'Access-Control-Allow-Credentials': 'true', 'Access-Control-Allow-Headers': 'range,authorization,content-type', 'Access-Control-Expose-Headers': 'content-range,content-length', 'Timing-Allow-Origin': '*' });
  function file(req, res, name, type) {
    const full = path.join(mediaDir, path.normalize(name));
    if (!full.startsWith(mediaDir) || !fs.existsSync(full) || !fs.statSync(full).isFile()) { send(res, 404, 'text/plain', 'not here', cors(req)); return; }
    const size = fs.statSync(full).size;
    const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
    const start = range ? Number(range[1]) : 0;
    const end = range && range[2] ? Math.min(size - 1, Number(range[2])) : size - 1;
    if (start >= size) { res.writeHead(416, { ...cors(req), 'Content-Range': `bytes */${size}` }).end(); return; }
    res.writeHead(range ? 206 : 200, { ...cors(req), 'Content-Type': type || TYPES[path.extname(full)] || 'application/octet-stream', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store', 'Content-Length': end - start + 1, ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}) });
    if (req.method === 'HEAD') { res.end(); return; }
    fs.createReadStream(full, { start, end }).on('error', () => res.destroy()).pipe(res);
  }
  const text = (name) => fs.readFileSync(path.join(mediaDir, name), 'utf8');
  const absolute = (name, base) => text(name).replace(/^(?!#)(\S+)$/gm, (line) => base + line).replace(/URI="([^"]+)"/g, (_, uri) => `URI="${base}${uri}"`);

  /* A live channel: the film's parts in a loop, five in the window. */
  function live(variant, film = 'main', since = began, first = 20) {
    const now = Math.floor((Date.now() - since) / 4000) + first;
    const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:4', `#EXT-X-MEDIA-SEQUENCE:${now - 5}`, `#EXT-X-DISCONTINUITY-SEQUENCE:${Math.floor((now - 5) / 6)}`];
    for (let n = now - 5; n < now; n += 1) { if (n % 6 === 0) lines.push('#EXT-X-DISCONTINUITY'); lines.push('#EXTINF:4.0,', `${o.cdn}/m/${film}-hls/${variant}_00${n % 6}.ts?n=${n}`); }
    return `${lines.join('\n')}\n`;
  }

  function cdn(req, res, url) {
    const p = url.pathname;
    if (req.method === 'OPTIONS') { res.writeHead(204, cors(req)).end(); return; }
    const refuse = () => send(res, 403, 'text/plain', 'refused', cors(req));
    const list = (body, type = 'application/vnd.apple.mpegurl') => send(res, 200, type, body, cors(req));
    let m;
    if (p.startsWith('/m/')) { file(req, res, p.slice(3)); return; }
    if ((m = /^\/w\/(?:ads\/ad-hoc-lecture|vast-desert)\/(.+)$/.exec(p))) { file(req, res, m[1]); return; }
    if (p === '/film/77') { file(req, res, 'main-720.mp4', 'application/octet-stream'); return; }
    if (p === '/get_file') { file(req, res, url.searchParams.get('id') === '1' ? 'main-720.mp4' : 'second-720.mp4', 'video/mp4'); return; }
    if (p === '/get') { file(req, res, url.searchParams.get('video') === LESSONS[0] ? 'main-720.mp4' : 'second-720.mp4', 'video/mp4'); return; }
    if ((m = /^\/clip\/([12])\/(picture|sound)$/.exec(p))) { file(req, res, `clip-${m[1]}-${m[2]}.mp4`, 'video/mp4'); return; }
    if (p === '/rounded.m3u8') { list(absolute('second-hls/720.m3u8', `${o.cdn}/m/second-hls/`).replace(/#EXTINF:[\d.]+/g, '#EXTINF:5').replace(/(#EXT-X-TARGETDURATION:)\d+/, '$15')); return; }
    if (p === '/periods.mpd') {
      const period = (name, start) => `<Period id="${name}" start="PT${start}S" duration="PT${LENGTH[name]}S"><BaseURL>${o.cdn}/m/dash-${name}/</BaseURL>${text(`dash-${name}/manifest.mpd`).match(/<AdaptationSet[\s\S]*?<\/AdaptationSet>/g).join('')}</Period>`;
      list(`<?xml version="1.0" encoding="utf-8"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011" profiles="urn:mpeg:dash:profile:isoff-live:2011" type="static" mediaPresentationDuration="PT${LENGTH.ad + LENGTH.main}S" minBufferTime="PT8.0S">${period('ad', 0)}${period('main', LENGTH.ad)}</MPD>`, 'application/dash+xml'); return;
    }
    if (p === '/chapters/master.m3u8') { list('#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="English",LANGUAGE="en",DEFAULT=YES,AUTOSELECT=YES,URI="sound.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=1528000,RESOLUTION=1280x720,CODECS="avc1.4d4028,mp4a.40.2",AUDIO="a"\nv720.m3u8\n'); return; }
    if ((m = /^\/chapters\/(v720|sound)\.m3u8$/.exec(p))) {
      const lines = absolute(`split-hls/${m[1]}.m3u8`, `${o.cdn}/m/split-hls/`).split('\n');
      lines.splice(lines.findIndex((line) => line.includes('_003.')) - 1, 0, '#EXT-X-DISCONTINUITY', lines.find((line) => line.startsWith('#EXT-X-MAP'))); list(lines.join('\n')); return;
    }
    if (p === '/stills/master.m3u8') { list(`#EXTM3U\n#EXT-X-VERSION:4\n#EXT-X-STREAM-INF:BANDWIDTH=1528000,RESOLUTION=1280x720,CODECS="avc1.4d4028,mp4a.40.2"\n${o.cdn}/m/main-hls/720.m3u8\n#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=200000,RESOLUTION=640x360,CODECS="avc1.4d4028",URI="list.m3u8"\n`); return; }
    if (p === '/stills/list.m3u8') { list(absolute('main-hls/360.m3u8', `${o.cdn}/m/main-hls/`).replace('#EXTINF', '#EXT-X-I-FRAMES-ONLY\n#EXTINF').replace(/^(#EXTINF.*)$/gm, '$1\n#EXT-X-BYTERANGE:18800@564')); return; }
    if (p === '/film/main.mp4') { file(req, res, 'main-720.mp4'); return; }
    if (p.startsWith('/card/')) { file(req, res, 'small.mp4'); return; }
    if (p === '/clip/spot.mp4') { file(req, res, 'third-720.mp4'); return; }
    if (p === '/show') { const film = url.searchParams.get('v') === 'main' ? 'main' : 'second'; list(`#EXTM3U\n${['720', '360'].map((h) => `#EXT-X-STREAM-INF:BANDWIDTH=${h}000,RESOLUTION=${h === '720' ? '1280x720' : '640x360'},CODECS="avc1.4d4028,mp4a.40.2"\nshow/${h}?v=${film}\n`).join('')}`, 'text/plain'); return; }
    if ((m = /^\/show\/(720|360)$/.exec(p))) { const film = url.searchParams.get('v') === 'main' ? 'main' : 'second'; list(absolute(`${film}-hls/${m[1]}.m3u8`, `${o.cdn}/m/${film}-hls/`), 'text/plain'); return; }
    // Tuned to the first visit: its list has no break then, so nothing but its first letters tell what it is.
    if (p === '/channel') { const film = url.searchParams.get('n') === '2' ? 'second' : 'main'; list(live(720, film, tuned[film] ??= Date.now(), 23), 'text/plain'); return; }
    if (p === '/film/sound') { file(req, res, 'sound.mp3', 'application/octet-stream'); return; }
    if (p === '/api/film') { file(req, res, 'main-720.mp4', 'video/mp4'); return; }
    if (p === '/api/clip') { file(req, res, 'small.mp4', 'video/mp4'); return; }
    if (p === '/track/picture/8') { file(req, res, 'picture-720.mp4', 'application/octet-stream'); return; }
    if (p === '/track/sound/8') { file(req, res, 'sound.mp4', 'application/octet-stream'); return; }
    if (p === '/track/both/8') { file(req, res, 'frag.mp4', 'video/mp4'); return; }
    if (p === '/api/play.json') { send(res, 200, 'application/json', JSON.stringify({ list: Buffer.from(absolute('main-hls/master.m3u8', `${o.cdn}/m/main-hls/`)).toString('base64') }), cors(req)); return; }
    if (p === '/api/feed') { send(res, 200, 'application/json', '{"items":[]}', cors(req)); return; }
    if (p === '/odd/stream/5') { list(text('main-hls/master.m3u8').replace(/^(\d+)\.m3u8$/gm, '/odd/list/$1'), 'text/plain'); return; }
    if (p === '/odd/split/5') { list(absolute('split-hls/master.m3u8', '/m/split-hls/'), 'text/plain'); return; }
    if ((m = /^\/odd\/list\/(\d+)$/.exec(p))) { list(text(`main-hls/${m[1]}.m3u8`).replace(/^(\d+)_(\d+)\.ts$/gm, '/odd/part/$1/$2'), 'application/octet-stream'); return; }
    if ((m = /^\/odd\/part\/(\d+)\/(\d+)$/.exec(p))) { file(req, res, `main-hls/${m[1]}_${m[2]}.ts`, 'application/octet-stream'); return; }
    if (p === '/odd/dash/5') { list(text('dash/manifest.mpd').replace(/<Period /, `<BaseURL>${o.cdn}/m/dash/</BaseURL><Period `), 'text/plain'); return; }
    if (p === '/pic/list/5') { list(text('main-hls/720.m3u8').replace(/^(\d+)_(\d+)\.ts$/gm, '/pic/$1_$2.jpg'), 'text/html'); return; }
    if ((m = /^\/pic\/(\d+_\d+)\.jpg$/.exec(p))) { file(req, res, `main-hls/${m[1]}.ts`, 'image/jpeg'); return; }
    if (p === '/post/list') { if (req.method !== 'POST') { refuse(); return; } list(absolute('main-hls/master.m3u8', `${o.cdn}/m/main-hls/`), 'text/plain'); return; }
    if (p === '/live/master.m3u8') { list(`#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1528000,RESOLUTION=1280x720,CODECS="avc1.4d4028,mp4a.40.2"\n720.m3u8\n`); return; }
    if (p === '/live/720.m3u8') { list(live(720)); return; }
    if ((m = /^\/short\/(\d+)\/master\.m3u8$/.exec(p))) { if (Date.now() - Number(m[1]) > 8000) { refuse(); return; } list(absolute('main-hls/master.m3u8', `${o.cdn}/m/main-hls/`)); return; }
    if ((m = /^\/once\/([\d.]+)\/master\.m3u8$/.exec(p))) { if (used.has(m[1])) { refuse(); return; } used.add(m[1]); list(absolute('main-hls/master.m3u8', `${o.cdn}/m/main-hls/`)); return; }
    if (p.startsWith('/ref/')) { if (!String(req.headers.referer || '').startsWith(`${o.site}/`)) { refuse(); return; } file(req, res, p.slice(5)); return; }
    if (p.startsWith('/origin/')) { if (req.headers.origin !== o.site) { refuse(); return; } file(req, res, p.slice(8)); return; }
    if (p.startsWith('/cookie/')) { if (!/(?:^|;\s*)visit=film/.test(req.headers.cookie || '')) { refuse(); return; } file(req, res, p.slice(8)); return; }
    if (p.startsWith('/pass/')) { if (req.headers.authorization !== 'Bearer film-pass') { refuse(); return; } file(req, res, p.slice(6)); return; }
    send(res, 404, 'text/plain', 'not here', cors(req));
  }
  function web(req, res, url) {
    const p = url.pathname;
    const id = /^\/p\/([\w-]+)$/.exec(p)?.[1];
    const entry = id && byId.get(id);
    if (entry) { send(res, 200, 'text/html; charset=utf-8', entry.html(o), entry.cookie ? { 'Set-Cookie': 'visit=film; Path=/; HttpOnly; SameSite=Lax' } : {}); return; }
    if (embeds[p]) { send(res, 200, 'text/html; charset=utf-8', embeds[p](url)); return; }
    if (/^\/lib\/[\w.-]+\.js$/.test(p)) { send(res, 200, 'text/javascript', fs.readFileSync(path.join(libDir, path.basename(p))), { 'Access-Control-Allow-Origin': '*' }); return; }
    if (p === '/guest/list') { send(res, 200, 'application/vnd.apple.mpegurl', `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=9000000,RESOLUTION=1920x1080,CODECS="avc1.4d4028,mp4a.40.2"\n${o.cdn}/m/ad-hls/720.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=100000,RESOLUTION=640x360,CODECS="avc1.4d4028,mp4a.40.2"\n${url.searchParams.get('film')}\n`); return; }
    if (p === '/guest/sw.js') { send(res, 200, 'text/javascript', `addEventListener('install',e=>skipWaiting());addEventListener('activate',e=>e.waitUntil(clients.claim()));addEventListener('fetch',e=>{if(e.request.url.includes('/m/main-hls/'))e.respondWith(fetch('${o.cdn}/clip/spot.mp4').then(r=>r.arrayBuffer()).then(b=>new Response(b,{headers:{'Content-Type':'video/mp4'}})))})`); return; }
    if (p === '/worker.js') { send(res, 200, 'text/javascript', WORKER); return; }
    if (p === '/sw.js') { send(res, 200, 'text/javascript', SERVICE(o.cdn), { 'Service-Worker-Allowed': '/' }); return; }
    send(res, 404, 'text/plain', 'not here');
  }
  /* Just enough of the WebSocket protocol to push one film to the page. */
  function socket(req, wire) {
    import('node:crypto').then(({ createHash }) => {
      const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
      wire.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
      const bytes = fs.readFileSync(path.join(mediaDir, 'frag.mp4'));
      for (let at = 0; at < bytes.length; at += 200000) {
        const part = bytes.subarray(at, at + 200000);
        const head = Buffer.alloc(10); head[0] = 0x82; head[1] = 127; head.writeBigUInt64BE(BigInt(part.length), 2);
        wire.write(Buffer.concat([head, part]));
      }
    });
    wire.on('error', () => {});
  }
  const servers = [web, web, cdn].map((route) => http.createServer((req, res) => { try { route(req, res, new URL(req.url, 'http://x')); } catch (error) { res.destroy(error); } }));
  servers[0].on('upgrade', socket);
  return Promise.all(servers.map((server, index) => new Promise((resolve, reject) => { server.once('error', reject); server.listen(port + index, '127.0.0.1', resolve); }))).then(() => ({
    ...o, url: (id) => `${o.site}/p/${id}`,
    close: () => Promise.all(servers.map((server) => new Promise((done) => { server.close(done); server.closeAllConnections(); setTimeout(done, 500); })))
  }));
}
