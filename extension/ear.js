/* The page ear. Runs in the page's own world before the page's scripts do, in every frame, and listens to what
   the page's own player reads. An HLS or DASH list is known by its first letters, whatever its address or type
   says; a file is known by its first bytes. It changes no answer and no call, keeps nothing, sends nothing
   anywhere but to the content script beside it, and never hears back.
   The page can see, forge or break all of this, so everything said here is only the page's word: the content
   script, the worker and the app each check it again, and nothing here knows of the app or its key. */
(() => {
  'use strict';

  const { apply } = Reflect;
  const LIST_BYTES = 2 * 1024 * 1024;
  const MIN_FILE_BYTES = 64 * 1024;
  /* So many words at once, and so many more each second: a page can neither flood us nor use us up. */
  const MAX_SAID = 400;
  const SAID_PER_SECOND = 2;
  /* The same for the players outside the page, by themselves: what they use up is never taken from the lists. */
  const MAX_LOOSE_SAID = 60;
  /* A shorter sound is a click of the page. */
  const MIN_LOOSE_SECONDS = 3;

  /* Taken before the page can replace them. */
  const { WeakMap, WeakSet, Set, Uint8Array, TextDecoder, Proxy, setTimeout, Number, ArrayBuffer, Blob } = window;
  const then = Promise.prototype.then;
  const now = performance.now.bind(performance);
  const slice = String.prototype.slice;
  const listen = EventTarget.prototype.addEventListener;
  const headerOf = Headers.prototype.get;
  const xhrHeader = XMLHttpRequest.prototype.getResponseHeader;
  const blobText = Blob.prototype.text;
  const blobSlice = Blob.prototype.slice;
  const getter = (proto, name) => Object.getOwnPropertyDescriptor(proto, name)?.get;
  const get = {
    url: getter(Response.prototype, 'url'), headers: getter(Response.prototype, 'headers'), type: getter(XMLHttpRequest.prototype, 'responseType'),
    text: getter(XMLHttpRequest.prototype, 'responseText'), body: getter(XMLHttpRequest.prototype, 'response'), from: getter(XMLHttpRequest.prototype, 'responseURL'),
    status: getter(XMLHttpRequest.prototype, 'status'), blobSize: getter(Blob.prototype, 'size'), blobType: getter(Blob.prototype, 'type'),
    connected: getter(Node.prototype, 'isConnected')
  };

  const channel = new MessageChannel();
  const post = channel.port1.postMessage.bind(channel.port1);
  const teller = (most) => {
    let left = most;
    let last = now();
    return (message) => {
      const time = now();
      left += ((time - last) / 1000) * SAID_PER_SECOND;
      if (left > most) left = most;
      last = time;
      if (left < 1) return;
      left -= 1;
      try { post(message); } catch { /* The page is going away. */ }
    };
  };
  const say = teller(MAX_SAID);
  const sayLoose = teller(MAX_LOOSE_SAID);
  /* Whichever of the two scripts comes second starts the talk. Both run before any script of the page, and the one that
     takes the port says so: after that nothing answers here, so a page that asks learns nothing. */
  const hand = () => !window.dispatchEvent(new MessageEvent('mk-ear', { ports: [channel.port2], cancelable: true }));
  if (!hand()) window.addEventListener('mk-ear-ready', hand, { once: true });

  /* Runs the page's own call first and hands back its result; what is looked at afterwards can never throw into the page. */
  function after(owner, name, look) {
    const original = owner?.[name];
    if (typeof original !== 'function') return;
    const wrapped = new Proxy(original, {
      apply(target, self, args) {
        const result = apply(target, self, args);
        try { return look(self, args, result) || result; } catch { return result; }
      }
    });
    try { Object.defineProperty(owner, name, { ...Object.getOwnPropertyDescriptor(owner, name), value: wrapped }); } catch { /* Frozen by the browser: leave it. */ }
  }

  /* The page's promise with a look at what it brings. The page gets this one, so a refusal nobody handles is still seen as such. */
  const watched = (promise, look) => apply(then, promise, [(value) => { try { look(value); } catch { /* Not ours to break. */ } return value; }]);

  function afterGetter(owner, name, look) {
    const found = owner && Object.getOwnPropertyDescriptor(owner, name);
    if (!found?.get) return;
    const wrapped = new Proxy(found.get, {
      apply(target, self, args) {
        const result = apply(target, self, args);
        try { look(self, result); } catch { /* Not ours to break. */ }
        return result;
      }
    });
    try { Object.defineProperty(owner, name, { ...found, get: wrapped }); } catch { /* Frozen by the browser: leave it. */ }
  }

  /* ---- What a body is ---- */

  function listKind(text) {
    const head = apply(slice, text, [0, 3000]).replace(/^\uFEFF?\s+/, '');
    if (/^\uFEFF?#EXTM3U/.test(head)) return 'hls';
    if (head[0] !== '<') return null;
    /* Step by step over what may stand before the list: one pattern for all of it can take minutes on a text made of comments. */
    const past = (from, end) => { let at = head.indexOf(end, from); if (at < 0) return -1; at += end.length; while (head[at] <= ' ') at += 1; return at; };
    let at = head.startsWith('<?xml') ? past(0, '?>') : 0;
    while (at >= 0 && head.startsWith('<!--', at)) at = past(at + 4, '-->');
    return at >= 0 && /^<(?:\w{1,20}:)?MPD[\s>]/.test(head.slice(at, at + 30)) ? 'dash' : null;
  }

  /* A whole media file starts like this; a part of a stream starts with styp, moof, a sync byte or a cluster. */
  function fileMagic(bytes) {
    const at = (offset, word) => { for (let i = 0; i < word.length; i += 1) if (bytes[offset + i] !== word.charCodeAt(i)) return false; return true; };
    if (at(4, 'ftyp')) return 'video/mp4';
    if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return 'video/webm';
    if (at(0, 'OggS')) return 'audio/ogg';
    if (at(0, 'ID3')) return 'audio/mpeg';
    if (at(0, 'fLaC')) return 'audio/flac';
    return at(0, 'RIFF') && at(8, 'WAVE') ? 'audio/wav' : null;
  }

  /* A list starts with "#" or "<", perhaps after a mark or blank space. A film starts with neither. */
  function textStart(bytes) {
    const first = bytes[0] === 0xef ? bytes[3] : bytes[0];
    return first === 0x23 || first === 0x3c || first === 0x20 || (first >= 0x09 && first <= 0x0d);
  }

  const decode = (buffer, length) => new TextDecoder().decode(new Uint8Array(buffer, 0, length));

  function sayList(kind, url, text) {
    say({ t: 'list', kind, url, text: text.length <= LIST_BYTES ? text : '' });
  }

  function fromText(text, source) {
    if (typeof text !== 'string' || text.length < 8) return;
    const kind = listKind(text);
    if (kind) sayList(kind, source.url, text);
  }

  const sources = new WeakMap(); /* A buffer or blob the page got from the network, and where from. */

  function fromBuffer(buffer, source) {
    if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < 8) return;
    sources.set(buffer, source);
    const bytes = new Uint8Array(buffer, 0, Math.min(16, buffer.byteLength));
    if (textStart(bytes) && buffer.byteLength <= LIST_BYTES) {
      const kind = listKind(decode(buffer, Math.min(3000, buffer.byteLength)));
      if (kind) sayList(kind, source.url, decode(buffer, buffer.byteLength));
      return;
    }
    const mime = fileMagic(bytes);
    const size = source.total || buffer.byteLength;
    if (mime && size >= MIN_FILE_BYTES) say({ t: 'file', url: source.url, mime, bytes: size });
  }

  function fromBlob(blob, source) {
    if (!(blob instanceof Blob)) return;
    sources.set(blob, source);
    const size = apply(get.blobSize, blob, []);
    if (size > LIST_BYTES || size < 8) return;
    const head = apply(blobText, apply(blobSlice, blob, [0, 3000]), []);
    apply(then, head, [(text) => {
      const kind = listKind(text);
      if (kind) apply(then, apply(blobText, blob, []), [(whole) => sayList(kind, source.url, whole), () => {}]);
    }, () => {}]);
  }

  /* The full size of the thing behind a ranged or whole answer. */
  function totalOf(range, length) {
    const all = /\/(\d+)\s*$/.exec(range || '');
    return all ? Number(all[1]) : Number(length) || 0;
  }

  /* ---- fetch ---- */

  function sourceOf(response) {
    const headers = apply(get.headers, response, []);
    const header = (name) => apply(headerOf, headers, [name]);
    return { url: apply(get.url, response, []), total: totalOf(header('content-range'), header('content-length')) };
  }
  for (const [name, look] of [['text', fromText], ['arrayBuffer', fromBuffer], ['blob', fromBlob]]) {
    after(Response.prototype, name, (response, args, promise) => {
      const source = sourceOf(response);
      return source.url ? watched(promise, (body) => look(body, source)) : undefined;
    });
  }

  /* A player that reads an answer piece by piece. The first piece says what it is; only a list is gathered to its end. */
  const bodies = new WeakMap();
  const readers = new WeakMap();
  afterGetter(Response.prototype, 'body', (response, stream) => { if (stream && !bodies.has(stream)) bodies.set(stream, response); });
  after(window.ReadableStream?.prototype, 'getReader', (stream, args, reader) => {
    const response = bodies.get(stream);
    if (response) readers.set(reader, { source: sourceOf(response), parts: null, size: 0 });
  });
  function fromPiece(reader, { done, value }) {
    const read = readers.get(reader);
    if (!read) return;
    if (done || !value) {
      if (read.parts) fromText(new TextDecoder().decode(new Uint8Array(read.parts)), read.source);
      readers.delete(reader);
      return;
    }
    sources.set(value.buffer, read.source);
    if (read.size === 0) {
      const mime = fileMagic(value);
      if (mime && read.source.total >= MIN_FILE_BYTES) say({ t: 'file', url: read.source.url, mime, bytes: read.source.total });
      if (textStart(value) && !(read.source.total > LIST_BYTES)) read.parts = [];
    }
    read.size += value.byteLength;
    if (!read.parts) return;
    if (read.size > LIST_BYTES || (read.parts.length === 0 && value.byteLength > 12 && !maybeList(value))) { read.parts = null; return; }
    for (let i = 0; i < value.byteLength; i += 1) read.parts.push(value[i]);
  }
  const maybeList = (bytes) => /^\uFEFF?\s*(?:#EXTM3U|<\?xml|<!--|<(?:\w+:)?MPD)/.test(new TextDecoder().decode(bytes.subarray(0, 200)));
  for (const name of ['ReadableStreamDefaultReader', 'ReadableStreamBYOBReader']) {
    after(window[name]?.prototype, 'read', (reader, args, promise) => {
      return readers.has(reader) ? watched(promise, (piece) => fromPiece(reader, piece)) : undefined;
    });
  }

  /* ---- XMLHttpRequest ---- */

  function sourceOfRequest(request) {
    const url = apply(get.from, request, []);
    /* A header another site keeps to itself is not asked for: Chrome would write an error into the page's console. */
    const open = url.startsWith('blob:') || url.startsWith(`${location.origin}/`);
    return { url, total: open ? totalOf(apply(xhrHeader, request, ['content-range']), apply(xhrHeader, request, ['content-length'])) : 0 };
  }
  function fromRequest(request) {
    const status = apply(get.status, request, []);
    if (status && (status < 200 || status > 299)) return;
    const source = sourceOfRequest(request);
    if (!source.url) return;
    const type = apply(get.type, request, []);
    if (type === '' || type === 'text') fromText(apply(get.text, request, []), source);
    else if (type === 'arraybuffer') fromBuffer(apply(get.body, request, []), source);
    else if (type === 'blob') fromBlob(apply(get.body, request, []), source);
  }
  /* The page's own handler can run before ours and use the body at once, so where it came from is noted as the page takes it. */
  afterGetter(XMLHttpRequest.prototype, 'response', (request, body) => {
    if ((body instanceof ArrayBuffer || body instanceof Blob) && !sources.has(body)) sources.set(body, sourceOfRequest(request));
  });
  const heard = new WeakSet();
  after(XMLHttpRequest.prototype, 'send', (request) => {
    if (heard.has(request)) return;
    heard.add(request);
    apply(listen, request, ['load', () => { try { fromRequest(request); } catch { /* Not ours to break. */ } }]);
  });

  /* ---- What the page hands to a player ---- */

  after(URL, 'createObjectURL', (self, [thing], url) => {
    if (!(thing instanceof Blob)) return;
    const source = sources.get(thing);
    const size = apply(get.blobSize, thing, []);
    if (!source) { fromBlob(thing, { url }); return; }
    if (size < 4096) return;
    const head = apply(blobSlice, thing, [0, 16]).arrayBuffer();
    apply(then, head, [(buffer) => {
      const mime = fileMagic(new Uint8Array(buffer)) || (/^(?:video|audio)\//.test(apply(get.blobType, thing, [])) ? apply(get.blobType, thing, []) : null);
      if (mime) say({ t: 'file', url: source.url, mime, bytes: size, blob: url });
    }, () => {}]);
  });

  /* A player that fills its buffers from one address each plays whole files: a picture file and a sound file, perhaps.
     One that takes a new address for every part plays a stream, and its list is what counts. */
  const mimes = new WeakMap();
  const fed = new WeakMap();
  let buffers = 0;
  after(window.MediaSource?.prototype, 'addSourceBuffer', (self, [mime], buffer) => { mimes.set(buffer, String(mime)); });
  after(window.SourceBuffer?.prototype, 'appendBuffer', (self, [data]) => {
    const source = sources.get(data instanceof ArrayBuffer ? data : data?.buffer);
    const known = fed.get(self);
    if (!source || known?.parts || known?.url === source.url) return;
    if (known) { known.parts = true; say({ t: 'parts', id: known.id }); return; }
    buffers += 1;
    fed.set(self, { id: buffers, url: source.url, parts: false });
    say({ t: 'fed', id: buffers, url: source.url, mime: mimes.get(self) || '', bytes: source.total });
  });

  /* A player that is not in the page (new Audio(), a video drawn on a canvas) is out of the content script's sight. A page may make a new one for
     every track: each is told of when it plays, and once it was told of, also when it rests, ends or is emptied. */
  const loose = new WeakSet();
  let looseCount = 0;
  after(HTMLMediaElement.prototype, 'play', (element) => {
    if (loose.has(element) || apply(get.connected, element, [])) return;
    loose.add(element);
    looseCount += 1;
    const id = looseCount;
    let told = false;
    const tell = () => {
      if (!told && element.duration < MIN_LOOSE_SECONDS) return;
      told = true;
      sayLoose({ t: 'loose', id, tag: element.localName, src: element.currentSrc || element.src || '', duration: element.duration, loop: element.loop, muted: element.muted || element.volume === 0, inPage: apply(get.connected, element, []), paused: element.paused, ended: element.ended, at: element.currentTime });
    };
    for (const name of ['loadedmetadata', 'durationchange', 'playing']) apply(listen, element, [name, tell]);
    for (const name of ['pause', 'ended']) apply(listen, element, [name, () => { if (told) tell(); }]);
    apply(listen, element, ['emptied', () => { if (told) sayLoose({ t: 'loose', id, gone: true }); told = false; }]);
    if (element.readyState > 0) tell();
  });

  /* ---- Things only told, never touched ---- */

  let shadows = 0;
  after(Element.prototype, 'attachShadow', (element) => {
    if (element.localName.includes('-') || shadows > 40) return;
    shadows += 1;
    say({ t: 'shadow' });
  });

  if (typeof window.Worker === 'function') {
    let workers = 0;
    try {
      window.Worker = new Proxy(window.Worker, {
        construct(target, args, asked) {
          if (workers < 10) { workers += 1; say({ t: 'worker' }); }
          return Reflect.construct(target, args, asked);
        }
      });
      Object.defineProperty(window.Worker.prototype, 'constructor', { ...Object.getOwnPropertyDescriptor(window.Worker.prototype, 'constructor'), value: window.Worker });
    } catch { /* Frozen: leave it. */ }
  }
})();
