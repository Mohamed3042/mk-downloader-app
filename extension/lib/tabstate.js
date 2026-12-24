/* Per-tab page state and the rules for when it goes stale. Pure data in, data out: the worker owns
   storage and messaging. No chrome.* and no DOM in this file. */
(function (root) {
  'use strict';

  const MAX_STREAMS = 16;
  const MAX_HINTS = 6;
  const MAX_PAST = 6;
  /* A player fetches the next manifest just before it swaps the picture, so streams that young
     still belong to the new video. */
  const SWAP_GRACE_MS = 2500;
  /* A page that changes its address without reloading often starts the next film first. */
  const MOVE_GRACE_MS = 4000;

  function blankTab(tabId, url = '', extra = {}) {
    return {
      tabId, url, key: root.MKDetect.pageKey(url), loadId: null, incognito: false, streams: [], frames: {}, scannedAt: 0,
      items: null, inspectId: null, inspectAt: 0, inspectError: null, job: null, jobReferer: null, sessionRetried: null,
      jobPage: null, jobChecked: false, offline: false, connection: 'ok', ...extra
    };
  }

  /* A top-frame message from a new page: a different address, or the same address loaded again
     (a new content script instance has a new loadId). The first loadId a tab sees is adopted. */
  function needsReset(tab, { pageUrl, loadId }) {
    if (pageUrl && root.MKDetect.pageKey(pageUrl) !== tab.key) return true;
    return Boolean(loadId && tab.loadId && loadId !== tab.loadId);
  }

  /* The page for a report: a frame with nothing left to offer is forgotten, not stored empty. */
  function recordReport(tab, frameId, report, now = Date.now()) {
    const elements = (report.elements || []).slice(0, 60).map(({ src, decorative, qualifies, large, protected: locked, w, h, len, live, playing, started, chosen, quiet, seen, front, over }) => (
      { src, decorative, qualifies, large, protected: locked, w, h, len, live, playing, started, chosen, quiet, seen, front, over }));
    if (!elements.length && !report.embed) delete tab.frames[frameId];
    else tab.frames[frameId] = { url: report.frameUrl || '', elements, embed: report.embed || null, ...(report.bare === true ? { bare: true } : {}) };
    tab.scannedAt = now;
  }

  /* The player swapped its media without the address changing: what was read for the old video
     (quality list, an inspect in flight, an error) no longer applies, nor do its older streams. They are only set aside:
     a list that was read ahead for the next film counts again when nothing newer is as long as what now plays. */
  function applySwap(tab, { renewed = false } = {}, now = Date.now()) {
    tab.items = null;
    tab.inspectId = null;
    tab.inspectError = null;
    /* A new player in place of the old one may play what was read long before: that stays, but only while its length is no other. */
    if (renewed) for (const stream of tab.streams) { if (stream.at < now - SWAP_GRACE_MS) stream.before = true; }
    else setAside(tab, tab, (stream) => stream.at < now - SWAP_GRACE_MS);
  }

  function setAside(tab, from, left) {
    tab.past = [...from.streams.filter(left), ...(from.past || [])].slice(0, MAX_PAST);
    tab.streams = from.streams.filter((stream) => !left(stream));
  }

  /* Who speaks of a stream: the frame that the browser itself saw asking for it (`asked`, -1 for a worker, which its address `by` tells
     from others), or a frame that says it read it (`frame`). */
  const houseOf = (url) => { try { return new URL(url).origin; } catch { return ''; } };
  const seen = (stream) => stream.asked !== undefined;
  const pagesOwn = (tab, stream) => (stream.asked === -1 ? houseOf(stream.by) === houseOf(tab.url) : (seen(stream) ? stream.asked : stream.frame) === 0);

  function sameSpeaker(a, b) {
    if (seen(a) && seen(b)) return a.asked === b.asked && (a.asked !== -1 || houseOf(a.by) === houseOf(b.by));
    const [asker, reader] = seen(a) ? [a, b] : [b, a];
    if (reader.frame === undefined || (!seen(asker) && asker.frame === undefined)) return true;
    if (!seen(asker)) return asker.frame === reader.frame;
    return asker.asked === -1 ? houseOf(asker.by) === houseOf(reader.referer) : asker.asked === reader.frame;
  }

  /* The frame a stream belongs to, as the app is told: 0 is the page itself, -1 a worker that no frame can be found for. */
  function frameOf(tab, stream) {
    if (stream.asked >= 0) return stream.asked;
    if (stream.frame !== undefined || !seen(stream)) return stream.frame;
    if (pagesOwn(tab, stream)) return 0;
    const own = Object.entries(tab.frames).find(([, frame]) => houseOf(frame.url) === houseOf(stream.by));
    return own ? Number(own[0]) : -1;
  }

  /* What a second sighting of the same address adds: its size, its words (the frame that read them), its request headers. One stream has
     one speaker. The page itself counts more than any frame in it, and whom the browser saw more than who only says so; otherwise the first
     stays. So an advert's frame cannot put its own list, its referer or its type under the page's address, whether it speaks before the page,
     after it, or asks too. */
  function merge(tab, known, stream) {
    if (!sameSpeaker(known, stream)) {
      const weight = (one) => (pagesOwn(tab, one) ? 2 : seen(one) ? 1 : 0);
      if (weight(stream) <= weight(known)) return;
      for (const name of ['asked', 'by', 'list', 'frame', 'track', 'fed', 'origin', 'sent', 'near', 'referer', 'refererSeen', 'bare', 'bytes']) delete known[name];
    }
    known.bytes = Math.max(known.bytes || 0, stream.bytes || 0) || undefined;
    /* The browser's own word on the referer beats the frame's, also when it sent none. */
    if (stream.refererSeen || (!known.refererSeen && stream.referer && (seen(stream) || !known.referer))) known.referer = stream.referer;
    for (const name of ['asked', 'by', 'list', 'frame', 'track', 'fed', 'origin', 'sent', 'near', 'refererSeen', 'bare']) if (stream[name] !== undefined) known[name] = stream[name];
    delete known.before;
  }

  /* When the list is full, the oldest address that has a younger twin (a live list under a new address each time) goes
     first, then the oldest file if most are files, then the oldest of all but the first list: that one is the master,
     and it is read only once. */
  function makeRoom(streams) {
    const path = (url) => root.MKDetect.steadyPath(url, true, true);
    const twin = streams.findIndex((stream, index) => streams.slice(index + 1).some((later) => later.kind === stream.kind && path(later.url) === path(stream.url)));
    const first = streams.findIndex((stream) => stream.kind !== 'file');
    const files = streams.filter((stream) => stream.kind === 'file').length;
    const file = files > streams.length / 2 ? streams.findIndex((stream) => stream.kind === 'file') : -1;
    streams.splice(twin >= 0 ? twin : file >= 0 ? file : first === 0 ? 1 : 0, 1);
  }

  /* An address without its numbers and its query: the parts of one stream have it in common. */
  const shapeOf = (url) => url.split('?')[0].replace(/\d+/g, '#');

  /* Files that a script (`byScript`) fetches one after the other, and whose addresses differ only in their numbers, are the parts of a stream. */
  function isPart(tab, stream) {
    const shape = shapeOf(stream.url);
    if ((tab.parts || []).includes(shape)) return true;
    const same = tab.streams.filter((item) => item.byScript && !item.fed && item.url !== stream.url && shapeOf(item.url) === shape);
    if (same.length < 2) return false;
    tab.streams = tab.streams.filter((item) => !same.includes(item));
    tab.parts = [...(tab.parts || []), shape].slice(-MAX_HINTS);
    return true;
  }

  /* `was` names the same list under its last address: it moves, and stays one entry. */
  function addStream(tab, { was, ...stream }, now = Date.now()) {
    if (stream.kind === 'file' && stream.byScript && !stream.fed && isPart(tab, stream)) return false;
    const known = tab.streams.find((item) => item.url === stream.url);
    if (known) { merge(tab, known, stream); return false; }
    const back = (tab.past || []).find((item) => item.url === stream.url);
    if (back) { tab.past = tab.past.filter((item) => item !== back); merge(tab, back, stream); }
    /* Only the frame that read a list can say that its address is another one now. */
    const moved = was && tab.streams.find((item) => item.url === was && item.list && item.frame === stream.frame);
    /* A pass was given to the last address, not to this one. */
    if (moved) { moved.url = stream.url; if (moved.refererSeen && !moved.referer) moved.bare = true; for (const name of ['sent', 'asked', 'by', 'near', 'refererSeen']) delete moved[name]; merge(tab, moved, stream); return false; }
    if (tab.streams.length >= MAX_STREAMS) makeRoom(tab.streams);
    tab.streams.push({ ...(back || stream), at: now });
    return true;
  }

  /* What may be a film, though nothing says so. Small files whose addresses differ only in their numbers are the parts of a stream. */
  function addHint(tab, hint) {
    const hints = tab.hints || [], parts = tab.parts || [];
    const shape = hint.small ? shapeOf(hint.url) : '';
    if (hints.some((item) => item.url === hint.url) || (shape && parts.includes(shape))) return false;
    if (shape && hints.filter((item) => item.shape === shape).length >= 2) {
      tab.hints = hints.filter((item) => item.shape !== shape);
      tab.parts = [...parts, shape].slice(-MAX_HINTS);
      return true;
    }
    if (hints.filter((item) => Boolean(item.small) === Boolean(hint.small)).length >= MAX_HINTS) return false;
    tab.hints = [...hints, shape ? { ...hint, shape } : hint];
    return true;
  }

  /* The state of the next page. A page that only changed its address keeps the streams it started a moment ago, but not
     what a player on the old page was seen to play or what was read about it. `moved` marks them, and a page that turns
     out to be a new document drops them. */
  function nextPage(tab, url, { loadId = null, sameDocument = false } = {}, now = Date.now()) {
    const fresh = blankTab(tab.tabId, url, { loadId, incognito: tab.incognito });
    if (sameDocument) {
      const old = new Set([...Object.values(tab.frames).flatMap((frame) => (frame.elements || []).map((media) => media.src)), ...(tab.items || []).map((item) => item.url)]);
      setAside(fresh, { streams: tab.streams.filter((stream) => !old.has(stream.url)).map((stream) => ({ ...stream, moved: true })) }, (stream) => stream.at < now - MOVE_GRACE_MS);
      fresh.lastLoadId = loadId ? null : tab.loadId || tab.lastLoadId || null;
    }
    return fresh;
  }

  /* Every stream of the tab, the ones set aside last. */
  const allStreams = (tab) => [...tab.streams, ...(tab.past || [])];

  /* The first word from a page's top frame: another document than the one the kept streams came from, so they go. */
  function adoptLoad(tab, loadId) {
    if (tab.lastLoadId && tab.lastLoadId !== loadId) { tab.streams = tab.streams.filter((stream) => !stream.moved); tab.past = []; }
    tab.lastLoadId = null;
    tab.loadId = loadId;
  }

  /* Each frame's media carries that frame's own address, which is the referer its CDN expects. */
  function directSources(tab, fallbackReferer) {
    const sources = [];
    for (const [id, frame] of Object.entries(tab.frames)) {
      for (const media of frame.elements || []) {
        if (media.qualifies && /^https?:/.test(media.src || '') && !root.MKDetect.isAdElement({ src: media.src, duration: media.len })) sources.push({ url: media.src, referer: frame.url || fallbackReferer, frame: Number(id), ...(frame.bare ? { bare: true } : {}) });
      }
    }
    return sources;
  }

  const api = { blankTab, needsReset, recordReport, applySwap, addStream, addHint, allStreams, frameOf, nextPage, adoptLoad, directSources, MAX_STREAMS, SWAP_GRACE_MS, MOVE_GRACE_MS };
  root.MKTab = api;
  if (typeof module === 'object' && module && module.exports) module.exports = api;
})(globalThis);
