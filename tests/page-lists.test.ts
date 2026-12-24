import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Media } from '../src/types';
import { atAddress, dropTwins, isPlayed, isStandIn, isStitched, keptInfo, orderItems, pairUp, readPageList, readPlayers, readStreams, roundedLengths, sameAddress, splitPieces, standInFor, tellingPart, withoutChildren, wordsLink, type FoundItem, type PageStream } from '../electron/page-lists';

const open = { allowPrivate: false };
const header = (value: unknown) => typeof value === 'string' && !/[\r\n\0]/.test(value) ? value : undefined;
const BASE = 'https://cdn.test/a/b/list';
const media = (extra: Partial<Media> = {}): Media => ({ id: 'x', url: 'https://cdn.test/x', title: 'T', site: 'Generic', heights: [720], hasAudio: true, hasVideo: true, duration: 100, ...extra });
const found = (url: string, extra: Partial<Media> = {}, kind: PageStream['kind'] = 'file'): FoundItem => ({ media: media({ url, ...extra }), stream: { url, kind } });
const MASTER = '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="en",URI="sound/en.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720,AUDIO="a"\n720.m3u8?token=1\n#EXT-X-STREAM-INF:BANDWIDTH=2,RESOLUTION=1920x1080,AUDIO="a"\n/top/1080.m3u8\n';
const PARTS = '#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:4.0,\nseg0.m4s\n#EXTINF:3.5,\nhttps://other.test/seg1.m4s\n#EXT-X-ENDLIST\n';

// ---- the words of a list
test('a master is known by its words, and every address in it is made absolute', () => {
  const list = readPageList(MASTER, BASE, open)!;
  assert.equal(list.master, true);
  assert.deepEqual(list.children, ['https://cdn.test/a/b/720.m3u8?token=1', 'https://cdn.test/top/1080.m3u8', 'https://cdn.test/a/b/sound/en.m3u8'], 'the pictures first: the first one tells about the film');
  assert.match(list.text, /URI="https:\/\/cdn\.test\/a\/b\/sound\/en\.m3u8"/);
  assert.match(Buffer.from(wordsLink(list).split(',')[1], 'base64').toString(), /^#EXTM3U\n/);
});
test('a list of parts knows its length; one without an end is live', () => {
  const list = readPageList(PARTS, BASE, open)!;
  assert.deepEqual([list.master, list.live, list.duration], [false, false, 7.5]);
  assert.match(list.text, /URI="https:\/\/cdn\.test\/a\/b\/init\.mp4"/);
  const live = readPageList(PARTS.replace('#EXT-X-ENDLIST\n', ''), BASE, open)!;
  assert.deepEqual([live.live, live.duration], [true, undefined]);
});
test('a DASH list gets its own address as the base, once', () => {
  const plain = readPageList('<?xml version="1.0"?><m:MPD xmlns:m="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT1M4.5S"><m:Location>https://cdn.test/other</m:Location><m:Period><m:AdaptationSet/></m:Period></m:MPD>', `${BASE}?a=1&b=2`, open)!;
  assert.deepEqual([plain.kind, plain.live, plain.duration], ['dash', false, 64.5]);
  assert.match(plain.text, /<BaseURL>https:\/\/cdn\.test\/a\/b\/<\/BaseURL>\n<Period>/);
  assert.doesNotMatch(plain.text, /Location|other/);
  const own = readPageList('<MPD type="dynamic"><BaseURL>v/</BaseURL><Period/></MPD>', BASE, open)!;
  assert.equal(own.live, true);
  assert.equal(own.text.match(/<BaseURL>/g)!.length, 1);
  assert.match(own.text, /<BaseURL>https:\/\/cdn\.test\/a\/b\/v\/<\/BaseURL>/);
  // Every level is written out whole, so no reader joins them in a way of its own.
  const nested = readPageList('<MPD><Period><BaseURL>p/</BaseURL><AdaptationSet><Representation id="1"><BaseURL>v.mp4?a=1&amp;b=2</BaseURL></Representation></AdaptationSet></Period></MPD>', BASE, open)!;
  assert.match(nested.text, /<BaseURL>https:\/\/cdn\.test\/a\/b\/p\/v\.mp4\?a=1&amp;b=2<\/BaseURL>/);
  assert.match(readPageList('<MPD><Period><AdaptationSet><ContentProtection schemeIdUri="urn:uuid:edef8ba9"><cenc:pssh>AAAA</cenc:pssh></ContentProtection></AdaptationSet></Period></MPD>', BASE, open)!.text, /<ContentProtection schemeIdUri="urn:uuid:edef8ba9">\n<\/ContentProtection>/, 'the lock stays visible');
});
test('parts that are only ranges of one file become that file', () => {
  const ranges = '<MPD type="static"><Period><AdaptationSet><Representation id="1"><BaseURL>v.mp4</BaseURL><SegmentList><Initialization range="0-9"/><SegmentURL mediaRange="10-99"/></SegmentList></Representation></AdaptationSet></Period></MPD>';
  assert.doesNotMatch(readPageList(ranges, BASE, open)!.text, /SegmentList/);
  const named = ranges.replace('mediaRange="10-99"', 'media="1.m4s"');
  assert.match(readPageList(named, BASE, open)!.text, /SegmentList/);
});
test('a page cannot aim the app at this PC, the LAN, a file or a sign-in address through the words of a list', () => {
  for (const bad of ['http://127.0.0.1:47613/v1/hello', 'http://192.168.1.1/admin', 'http://localhost/x', 'http://[::1]/x', 'file:///etc/passwd', 'ftp://cdn.test/x', 'https://user:pass@cdn.test/x', 'concat:/etc/passwd']) {
    const words = [
      `#EXTM3U\n#EXTINF:4,\n${bad}\n#EXT-X-ENDLIST\n`, `#EXTM3U\n#EXT-X-MAP:URI="${bad}"\n#EXTINF:4,\nx.ts\n`, `#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="${bad}"\n#EXTINF:4,\nx.ts\n`,
      `#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=${bad}\n#EXTINF:4,\nx.ts\n`, `#EXTM3U\n#EXT-X-MAP:URI="ok.mp4",URI="${bad}"\n#EXTINF:4,\nx.ts\n`,
      `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\n${bad}\n`, `#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",URI="${bad}"\n#EXT-X-STREAM-INF:BANDWIDTH=1\nv.m3u8\n`
    ];
    for (const text of words) assert.equal(readPageList(text, BASE, open), null, text);
  }
  for (const bad of ['http://127.0.0.1:47613/x', 'http://192.168.1.1/x', '//192.168.1.1/x']) {
    for (const text of [`<MPD><BaseURL>${bad}</BaseURL><Period/></MPD>`, `<MPD><Period><BaseURL>${bad}</BaseURL></Period></MPD>`, `<MPD><Period><SegmentTemplate media="${bad}/$Number$.m4s"/></Period></MPD>`, `<MPD><Period><BaseURL><![CDATA[${bad}]]></BaseURL></Period></MPD>`, `<MPD><Period><BaseURL>&#104;ttp://192.168.1.1/x</BaseURL></Period></MPD>`]) assert.equal(readPageList(text, BASE, open), null, text);
  }
  assert.equal(readPageList('<!DOCTYPE MPD [<!ENTITY a SYSTEM "file:///etc/passwd">]><MPD><Period>&a;</Period></MPD>', BASE, open), null);
  assert.ok(readPageList('#EXTM3U\n#EXTINF:4,\nhttp://192.168.1.9/x.ts\n', 'http://192.168.1.9/l', { allowPrivate: true }), 'a page on the LAN may play from the LAN');
});
test('what another reader would take apart in its own way is not passed on', () => {
  const evil = 'http://127.0.0.1/x', ok = '#EXTINF:4,\nx.ts\n';
  const list = (text: string) => readPageList(`#EXTM3U\n${text}`, BASE, open)?.text ?? '';
  // Line ends that only some readers know, names that end in URI, quotes that can be paired in two ways, lists inside a list.
  for (const mark of ['\u2028', '\u2029', '\u0085', '\u000b', '\u000c', '\u001c', '\u0000']) assert.doesNotMatch(list(`#EXTINF:4,title${mark}${evil}\nx.ts\n`), /127\.0\.0\.1/);
  for (const line of [`#EXT-X-KEY:METHOD=AES-128,xURI="${evil}"`, `#EXT-X-KEY:METHOD=AES-128,_URI="${evil}"`, `#EXT-X-KEY:METHOD=AES-128,URI="https://ok.test/?,URI="${evil}"`, `#EXT-X-NEW:URI="${evil}"`, `# ${evil}`,
    `#EXT-X-MAP:URI="data:application/vnd.apple.mpegurl;base64,${Buffer.from(`#EXTM3U\n${evil}\n`).toString('base64')}"`, `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",URI="data:application/vnd.apple.mpegurl;base64,AAAA"`]) {
    assert.doesNotMatch(list(`${line}\n${ok}`), /127\.0\.0\.1|mpegurl/, line);
  }
  const header = `data:video/mp4;base64,${Buffer.from('\0\0\0\x18ftypisom\0\0\0\0isom').toString('base64')}`;
  assert.ok(list(`#EXT-X-MAP:URI="${header}"\n${ok}`).includes(header), 'a real header may stand in the list');
  assert.equal(readPageList('#EXTM3U url-tvg="x"\n#EXT-X-STREAM-INF:PROGRAM-ID=1, BANDWIDTH=5,RESOLUTION=640x360,NAME=a b,\nv.m3u8\n', BASE, open)!.text, '#EXTM3U\n#EXT-X-STREAM-INF:PROGRAM-ID=1,BANDWIDTH=5,RESOLUTION=640x360,NAME="a b"\nhttps://cdn.test/a/b/v.m3u8\n');
  const dash = (inside: string) => readPageList(`<MPD><Period>${inside}</Period></MPD>`, BASE, open)?.text ?? '';
  for (const inside of [`<BaseURL>h<!-- -->ttp://127.0.0.1/x</BaseURL>`, `<BaseURL>h<?x ?>ttp://127.0.0.1/x</BaseURL>`, `<BaseURL>http</BaseURL><AdaptationSet><BaseURL>://127.0.0.1/x</BaseURL></AdaptationSet>`, `<SegmentTemplate media="h\tttp://127.0.0.1/x"/>`, `<SegmentTemplate media='http://127.0.0.1/$Time$'/>`]) {
    assert.doesNotMatch(dash(inside), /<BaseURL>(?!https:\/\/cdn\.test\/)|media="[^"]*127/, inside);
  }
});
test('FFmpeg reads a list in its own way too: no name that ends in URI, no space, no backslash gives it another address', () => {
  const evil = 'http://127.0.0.1:8080/x';
  for (const line of [`#EXT-X-MAP:X-URI="${evil}",URI="https://ok.test/i.mp4"`, `#EXT-X-KEY:METHOD=AES-128,URI="https://ok.test/k",X=a URI=${evil}`, `#EXT-X-KEY:METHOD=AES-128,URI="https://ok.test/k",KEYFORMAT=a URI=${evil}`,
    `#EXT-X-KEY:METHOD=AES-128,URI="https://ok.test/k",X="a\\",Y=",URI=${evil},"`, `#EXT-X-KEY:METHOD=AES-128,KEYFORMAT="a\\",URI="https://ok.test/k",IV=",URI=${evil},"`]) {
    const { text } = readPageList(`#EXTM3U\n${line}\n#EXTINF:4,\nx.ts\n#EXT-X-ENDLIST\n`, BASE, open)!;
    // What stands outside quotes, with a quote after a backslash read as FFmpeg does.
    assert.doesNotMatch(text.replace(/"(?:\\.|[^"\\])*"/g, '""'), /127\.0/, line);
    assert.doesNotMatch(tellingPart(text) ?? '', /127\.0/, line);
  }
  assert.match(readPageList('#EXTM3U\n#EXTINF:4,\nx.ts?a=\\"b\n#EXT-X-ENDLIST\n', BASE, open)!.text, /x\.ts\?a=%5C%22b/);
});
test('odd but harmless signs do not cost the film', () => {
  assert.match(readPageList('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=5,NAME=720"HD",RESOLUTION=1280x720\nv.m3u8\n', BASE, open)!.text, /BANDWIDTH=5,RESOLUTION=1280x720\nhttps:/);
  assert.match(readPageList('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=key.bin\n#EXTINF:4,\nx.ts\n', BASE, open)!.text, /URI="https:\/\/cdn\.test\/a\/b\/key\.bin"/);
  assert.equal(readPageList('#EXTM3U\n#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",NAME="en",URI="data:text/vtt,x"\n#EXT-X-STREAM-INF:BANDWIDTH=5\nv.m3u8\n', BASE, open)!.children.length, 1);
  const dash = readPageList('<MPD type="static" mediaPresentationDuration="P0Y0M0DT0H1M4.500S"><Period><EventStream><Event><![CDATA[<a>&b;</a>]]></Event></EventStream><BaseURL><![CDATA[v/?a=1&b=2]]></BaseURL><AdaptationSet label="Director&#39;s &#x201C;cut&#x201D;"/></Period></MPD>', BASE, open)!;
  assert.equal(dash.duration, 64.5);
  assert.match(dash.text, /<BaseURL>https:\/\/cdn\.test\/a\/b\/v\/\?a=1&amp;b=2<\/BaseURL>\n<AdaptationSet label="Director's “cut”"\/>/);
  assert.equal(readPageList('<MPD><Period><BaseURL>&#104;ttp://127.0.0.1/x</BaseURL></Period></MPD>', BASE, open), null, 'a number stands for the same sign');
  assert.ok(readPageList(`#EXTM3U\n${Array.from({ length: 2400 }, (_, index) => `#EXTINF:4,\n${index}.ts?sig=${'x'.repeat(900)}\n`).join('')}#EXT-X-ENDLIST\n`, BASE, open), 'two million signs are not too many');
});
test('a few signs cannot say a billion parts', () => {
  const film = (inside: string, films = 1) => readPageList(`<MPD type="static" mediaPresentationDuration="PT2H"><Period><AdaptationSet>${inside}${'<Representation id="1"/>'.repeat(films)}</AdaptationSet></Period></MPD>`, BASE, open);
  const line = (r: string) => `<SegmentTemplate media="$Number$.m4s" timescale="1"><SegmentTimeline><S d="1" r="${r}"/></SegmentTimeline></SegmentTemplate>`;
  for (const inside of [line('2000000000'), line('1e9'), '<SegmentTemplate media="$Number$.m4s" duration="1" timescale="1000000000"/>', '<SegmentTemplate media="$Number$.m4s" duration="0.0000001"/>']) assert.equal(film(inside), null, inside);
  assert.equal(film(line('90000'), 9), null, 'each of nine films has them');
  assert.ok(film(line('5400'), 9));
  assert.ok(film('<SegmentTemplate media="$Number$.m4s" duration="180180" timescale="90000"/>', 12));
});

// ---- a list that joins several pieces
test('every piece of a list stands for itself: its header, its key with the start value, the place of its parts in the file', () => {
  const list = readPageList('#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:7\n#EXT-X-KEY:METHOD=AES-128,URI="k"\n#EXT-X-MAP:URI="i.mp4"\n#EXTINF:4,\n#EXT-X-BYTERANGE:100@0\nall.bin\n#EXTINF:4,\n#EXT-X-BYTERANGE:50\nall.bin\n#EXT-X-DISCONTINUITY\n#EXTINF:6,\n#EXT-X-BYTERANGE:70\nall.bin\n#EXT-X-KEY:METHOD=NONE\n#EXTINF:1,\nplain.ts\n#EXT-X-ENDLIST\n', BASE, open)!;
  const [first, second, ...none] = splitPieces(list.text);
  assert.deepEqual([first.seconds, second.seconds, none.length], [8, 7, 0]);
  assert.match(second.text, /#EXT-X-MEDIA-SEQUENCE:9\n[^]*#EXT-X-MAP:URI="https:\/\/cdn\.test\/a\/b\/i\.mp4"\n#EXT-X-KEY:METHOD=AES-128,URI="https:\/\/cdn\.test\/a\/b\/k",IV=0x0{31}9\n#EXT-X-BYTERANGE:70@150\n#EXTINF:6,\n[^\n]*all\.bin\n#EXT-X-KEY:METHOD=NONE\n#EXTINF:1,\n[^\n]*plain\.ts\n#EXT-X-ENDLIST\n$/);
  assert.equal(splitPieces(PARTS).length, 1);
  assert.equal(splitPieces(PARTS.replace('#EXTINF:3.5', '#EXT-X-MAP:URI="other.mp4"\n#EXTINF:3.5')).length, 2, 'a new header begins a piece too');
  const marked = splitPieces('#EXTM3U\n#UPLYNK-SEGMENT:1,00,ad\n#EXTINF:4,\nad.ts\n#UPLYNK-SEGMENT:2,00,segment\n#EXT-X-DISCONTINUITY\n#EXTINF:5,\nx.ts\n#EXT-X-ENDLIST\n');
  assert.deepEqual(marked.map(piece => piece.seconds), [5], 'what the list itself calls an advert is left out, as yt-dlp does');
});

test('no list, however it is written, takes long to check', () => {
  const start = Date.now();
  for (const piece of ['<MPD ', '<BaseURL', '>https:', '<!-- ', '<!---->', '<MPD a="', '<S><S>', ' ']) readPageList(`<MPD>${piece.repeat(1_400_000 / piece.length)}`, BASE, open);
  for (const piece of ['#EXT-X-KEY:', 'URI="', 'A=,', ' ', '#EXTINF:', '\n#EXT-X-KEY:A=,']) readPageList(`#EXTM3U\n#EXT-X-KEY:${piece.repeat(1_400_000 / piece.length)}`, BASE, open);
  assert.ok(Date.now() - start < 3000, `${Date.now() - start} ms`);
});
test('a lock stays visible: the address of a DRM key is left as it is', () => {
  assert.match(readPageList('#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://key"\n#EXTINF:4,\nx.ts\n', BASE, open)!.text, /URI="skd:\/\/key"/);
});
test('a locked list is known as locked, whatever the lock is called, and yt-dlp sees the lock in our words too', () => {
  /* The two checks of yt-dlp's downloader (HlsFD): a list it does not take itself goes to FFmpeg, one with DRM is refused. */
  const refused = (text: string) => /#EXT-X-FAXS-CM:|#EXT-X-(?:SESSION-)?KEY:.*?(?:URI="skd:\/\/|KEYFORMAT="com\.(?:apple\.streamingkeydelivery|microsoft\.playready)")/.test(text);
  const native = (text: string) => !/#EXT-X-KEY:METHOD=(?!NONE|AES-128)/.test(text) && !refused(text);
  const film = (tags: string) => readPageList(`#EXTM3U\n${tags}\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:4,\na.m4s\n#EXT-X-ENDLIST\n`, BASE, open)!;
  const widevine = 'URI="data:text/plain;base64,AAAA",KEYFORMAT="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed",KEYFORMATVERSIONS="1"';
  for (const tags of [
    `#EXT-X-KEY:METHOD=SAMPLE-AES-CTR,${widevine}`, `#EXT-X-KEY:${widevine},METHOD=SAMPLE-AES-CTR`, `#EXT-X-KEY:METHOD="SAMPLE-AES",${widevine}`, `#EXT-X-KEY:METHOD=AES-128,${widevine}`,
    '#EXT-X-KEY:METHOD=SAMPLE-AES,URI="key"', '#EXT-X-KEY:METHOD=AES-256,URI="key"', '#EXT-X-KEY:URI="key"', '#EXT-X-KEY:METHOD=AES-128,URI="skd://key"', '#EXT-X-FAXS-CM:MIIbase64==', '#EXT-X-FAXS-CM:URI="key"', '#EXT-X-FAXS-CM',
    `#EXT-X-SESSION-KEY:METHOD=SAMPLE-AES-CTR,${widevine}`, '#EXT-X-KEY:METHOD=NONE\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI="key"',
  ]) {
    const list = film(tags);
    assert.equal(list.locked, true, tags);
    assert.equal(refused(list.text), true, list.text);
    assert.equal(native(list.text), false, list.text);
  }
  assert.equal(readPageList(`#EXTM3U\n#EXT-X-SESSION-KEY:METHOD=SAMPLE-AES,${widevine}\n#EXT-X-STREAM-INF:BANDWIDTH=1\na.m3u8\n`, BASE, open)!.locked, true);
  for (const tags of ['#EXT-X-KEY:METHOD=AES-128,URI="key"', '#EXT-X-KEY:METHOD=AES-128,URI="key",KEYFORMAT="identity"', '#EXT-X-KEY:METHOD="AES-128",URI="key"', '#EXT-X-KEY:METHOD=NONE', '#EXT-X-VERSION:7']) {
    const list = film(tags);
    assert.equal(list.locked, undefined, tags);
    assert.equal(native(list.text), true, list.text);
  }
});
test('what is no list, or far too long, is not read', () => {
  for (const text of [undefined, 7, '', '{"a":1}', '<html><MP></html>', `#EXTM3U\n${'x\n'.repeat(60_001)}`, `#EXTM3U\n${'x'.repeat(8_000_001)}`]) assert.equal(readPageList(text, BASE, open), null);
});

// ---- what the extension sends
test('streams from the page are checked one by one; a made-up list counts only with its words', () => {
  const streams = readStreams([
    { url: 'https://cdn.test/a', kind: 'hls', text: MASTER, referer: 'https://page.test/', origin: 'https://page.test' },
    { url: 'blob:https://page.test/1', kind: 'hls', text: PARTS.replace('init.mp4', 'https://cdn.test/init.mp4').replace('seg0', 'https://cdn.test/seg0') },
    { url: 'blob:https://page.test/2', kind: 'hls' }, { url: 'blob:https://page.test/3', kind: 'hls', text: PARTS }, { url: 'http://192.168.1.1/x.m3u8', kind: 'hls' }, { url: 'file:///etc/passwd', kind: 'file' }, null, 7, { url: 'mk-list:x', kind: 'file' },
    { url: 'https://cdn.test/f.mp4', kind: 'file', origin: 'https://page.test/\r\nX: 1', referer: 'a\r\nb' }
  ], 'https://page.test/p', { ...open, header });
  assert.deepEqual(streams.map(stream => stream.url), ['https://cdn.test/a', 'blob:https://page.test/1', 'https://cdn.test/f.mp4']);
  assert.deepEqual([streams[0].origin, streams[2].origin, streams[2].referer], ['https://page.test', undefined, 'https://page.test/']);
  assert.deepEqual(readPlayers([{ src: 'blob:x', duration: 'a' }, { src: 'https://a.test/v', duration: 9, live: true }, null]), [{ src: '', duration: undefined, live: false }, { src: 'https://a.test/v', duration: 9, live: true }, { src: '', duration: undefined, live: false }]);
});
test('a master stands for its variants, also when they came first or carry another token', () => {
  const list = readPageList(MASTER, BASE, open)!;
  const variant = (url: string): PageStream => ({ url, kind: 'hls', list: readPageList(PARTS, BASE, open)! });
  const left = withoutChildren([variant('https://cdn.test/a/b/720.m3u8?token=2'), variant('https://cdn.test/top/1080.m3u8'), { url: 'https://cdn.test/other.mp4', kind: 'file' }, variant('https://cdn.test/second.m3u8'), { url: 'https://cdn.test/a/b/list', kind: 'hls', list }]);
  assert.deepEqual(left.map(stream => stream.url), ['https://cdn.test/a/b/list', 'https://cdn.test/second.m3u8', 'https://cdn.test/other.mp4']);
  const made = readPageList('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nblob:https://page.test/v\n', 'https://page.test/', open)!;
  assert.ok(isStandIn(made.children[0]) && made.children[0] === standInFor('blob:https://page.test/v'));
  assert.deepEqual(withoutChildren([variant('blob:https://page.test/v'), { url: 'blob:https://page.test/m', kind: 'hls', list: made }]).map(stream => stream.url), ['blob:https://page.test/m']);
});

// ---- which one is the person's film
test('the film of the watched player comes first, by its address or its length', () => {
  const items = [found('https://cdn.test/1.mp4', { duration: 40 }), found('https://cdn.test/2.mp4', { duration: 90 }), found('https://cdn.test/3.mp4', { duration: 200 })];
  const order = (players: any[]) => orderItems(items, players).map(item => item.stream.url.at(-5));
  assert.deepEqual(order([]), ['1', '2', '3']);
  assert.deepEqual(order([{ src: '', duration: 200.4, live: false }, { src: '', duration: 90, live: false }]), ['3', '2', '1']);
  assert.deepEqual(order([{ src: 'https://cdn.test/2.mp4?token=new', live: false }]), ['2', '1', '3']);
});
test('of several films near to the player\'s length the nearest one is meant, and an advert over a player that says nothing gives way', () => {
  const episodes = [found('https://cdn.test/1.m3u8', { duration: 2970 }), found('https://cdn.test/2.m3u8', { duration: 3000 })];
  assert.equal(orderItems(episodes, [{ src: '', duration: 3000, live: false }])[0].media.duration, 3000);
  const items = [found('https://cdn.test/spot.mp4', { duration: 15 }), found('https://cdn.test/film.mp4', { duration: 1500 })], below = { src: 'https://cdn.test/film.mp4', live: false };
  assert.equal(orderItems(items, [{ src: '', duration: 15, live: false, over: true }, below])[0].media.duration, 1500);
  assert.equal(orderItems(items, [{ src: '', duration: 15, live: false }, below])[0].media.duration, 15);
});
test('an address is the same under a new token, and another one under another number of the film', () => {
  const same = (a: string, b: string, loosely?: boolean) => sameAddress(`https://cdn.test/get?${a}`, `https://cdn.test/get?${b}`, loosely);
  for (const [a, b] of [['id=1&token=a', 'id=1&token=b'], ['v=x&expires=1&sig=a', 'sig=b&expires=2&v=x'], ['v=x', 'v=x&_=1700000000000'], ['hash=8f14e45fceea167a5a36', 'hash=c9f0f895fb98ab9159f5'], ['accessToken=a', 'accessToken=b'], ['X-Amz-Date=1', 'X-Amz-Date=2'], ['bytestart=0&byteend=9', 'bytestart=10&byteend=19']]) assert.equal(same(a, b), true, `${a} | ${b}`);
  for (const [a, b] of [['id=1', 'id=2'], ['v=main', 'v=second'], ['n=1', 'n=2'], ['id=8f14e45fceea167a5a36', 'id=c9f0f895fb98ab9159f5'], ['id=1', ''], ['episode=3', 'episode=4'], ['hash=one', 'hash=two'], ['video=8f14e45fceea167a5a36', 'video=c9f0f895fb98ab9159f5'], ['x=1700000000', 'x=1700000001']]) assert.equal(same(a, b), false, `${a} | ${b}`);
  assert.equal(same('x=8f14e45fceea167a5a36', 'x=c9f0f895fb98ab9159f5'), false, 'a value that only looks made up may be the number of the film');
  assert.equal(same('x=8f14e45fceea167a5a36', 'x=c9f0f895fb98ab9159f5', true), true, 'unless more than the address says that they are the same');
});
test('a short piece in the only player gives way to the long film beside it; two players do not', () => {
  const items = [found('https://cdn.test/spot.mp4', { duration: 15 }), found('https://cdn.test/film.m3u8', { duration: 1500 })];
  assert.equal(orderItems(items, [{ src: '', duration: 15, live: false }])[0].media.duration, 1500);
  assert.equal(orderItems(items, [{ src: '', duration: 15, live: false }, { src: '', duration: 1500, live: false }])[0].media.duration, 15);
  assert.equal(orderItems([found('https://cdn.test/clip.mp4', { duration: 200 }), items[1]], [{ src: '', duration: 200, live: false }])[0].media.duration, 200);
});
test('the same film under two tokens is listed once, and a variant goes under its master', () => {
  const twice = [found('https://cdn.test/f.mp4?token=1'), found('https://cdn.test/f.mp4?token=2'), found('https://cdn.test/get?id=1', { duration: 10 }), found('https://cdn.test/get?id=2', { duration: 20 })];
  assert.equal(dropTwins(twice, () => []).length, 3);
  const master = found('https://cdn.test/m.m3u8', { heights: [1080, 720] }, 'hls'), variant = found('https://cdn.test/720.m3u8', {}, 'hls');
  const formats = (item: FoundItem) => item === master ? ['https://cdn.test/720.m3u8'] : [];
  assert.deepEqual([dropTwins([variant, master], formats), dropTwins([master, variant], formats)], [[master], [master]]);
});
test('a picture and a sound of one length are one film; other lengths, live and whole films are left alone', () => {
  const picture = (url: string, height: number) => found(url, { hasAudio: false, heights: [height] }), sound = (duration: number) => found('https://cdn.test/s.m4a', { hasVideo: false, heights: [], duration });
  assert.deepEqual(pairUp([picture('https://cdn.test/v', 720), sound(100.6), picture('https://cdn.test/w', 1080)]), { pictures: [0, 2], sound: 1 });
  assert.equal(pairUp([picture('https://cdn.test/v', 720), sound(60)]), null);
  assert.equal(pairUp([found('https://cdn.test/v'), sound(100)]), null);
  assert.equal(pairUp([{ ...picture('https://cdn.test/v', 720), media: media({ hasAudio: false, isLive: true }) }, sound(100)]), null);
  const at = (url: string, duration: number, kind: 'picture' | 'sound', fed = false) => { const item = found(url, { duration, hasAudio: kind === 'sound', hasVideo: kind === 'picture' }); return { ...item, stream: { ...item.stream, fed } }; };
  assert.deepEqual(pairUp([at('https://cdn.test/a/v', 60, 'picture'), at('https://cdn.test/a/s', 60, 'sound'), at('https://cdn.test/b/v', 60.4, 'picture'), at('https://cdn.test/b/s', 60.4, 'sound')]), { pictures: [0], sound: 1 }, 'two films of nearly one length stay two');
  assert.equal(pairUp([at('https://cdn.test/a/v', 60, 'picture'), at('https://songs.test/s', 61, 'sound')]), null, 'a song that happens to be nearly as long');
  assert.deepEqual(pairUp([at('https://cdn.test/v', 60, 'picture', true), at('https://cdn.test/s1', 60, 'sound'), at('https://cdn.test/s2', 60.1, 'sound', true)]), { pictures: [0], sound: 2 }, 'the sound the player was really fed');
});

// ---- what the download is given
test('the info of a joined film holds only checked addresses, chosen names and plain headers', () => {
  const picture = { raw: { formats: [{ url: 'https://cdn.test/v.mp4', format_id: 'a/../b', height: 720, vcodec: 'h264', acodec: 'unknown', downloader: 'evil', cookies: 'x', http_headers: { Cookie: 'x' } }, { url: 'http://192.168.1.1/x.mp4' }, { url: 'https://cdn.test/locked.mp4', has_drm: true }] }, headers: { Referer: 'https://page.test/', 'Bad\r\nName': 'x', Origin: 'a\r\nb' }, picture: true };
  const sound = { raw: { url: 'https://cdn.test/s.mp4', format_id: '0', acodec: 'aac' }, headers: {}, sound: true };
  const info = keptInfo([picture, sound], { ...open, lists: new Map(), title: 'T', duration: 24 });
  assert.equal(info.formats.length, 2);
  assert.deepEqual(info.formats.map((format: any) => [format.url, format.vcodec, format.acodec, format.ext]), [['https://cdn.test/v.mp4', 'h264', 'none', 'mp4'], ['https://cdn.test/s.mp4', 'none', 'aac', 'm4a']]);
  assert.deepEqual(info.formats[0].http_headers, { Referer: 'https://page.test/' });
  assert.doesNotMatch(JSON.stringify(info), /evil|cookies|\.\.\//);
});
test('a list only the page has travels as words; one whose words are unknown is left out', () => {
  const list = readPageList(PARTS, BASE, open)!, link = wordsLink(list), child = standInFor('blob:https://page.test/v');
  const lists = new Map([[link, list.text], [child, list.text]]);
  const read = (url: string) => ({ raw: { formats: [{ url, protocol: 'm3u8_native', format_id: 'x' }] }, headers: {} });
  assert.equal(keptInfo([read(link)], { ...open, lists, title: 'T' }).formats[0].hls_media_playlist_data, list.text);
  assert.equal(keptInfo([read(child)], { ...open, lists, title: 'T' }).formats[0].hls_media_playlist_data, list.text);
  assert.equal(keptInfo([read(standInFor('blob:other'))], { ...open, lists, title: 'T' }), null);
  assert.equal(keptInfo([read('data:text/plain,hello')], { ...open, lists, title: 'T' }), null);
});
test('DASH parts keep only addresses the page may aim at', () => {
  const read = (path: string) => ({ raw: { formats: [{ url: 'data:application/dash+xml;base64,x', protocol: 'http_dash_segments', format_id: 'v', fragment_base_url: 'https://cdn.test/d/', fragments: [{ url: 'https://cdn.test/d/init.mp4' }, { path, duration: 4 }] }] }, headers: {} });
  assert.deepEqual(keptInfo([read('1.m4s')], { ...open, lists: new Map(), title: 'T' }).formats[0].fragments, [{ url: 'https://cdn.test/d/init.mp4' }, { url: 'https://cdn.test/d/1.m4s', duration: 4 }]);
  assert.equal(keptInfo([read('http://127.0.0.1:47613/x')], { ...open, lists: new Map(), title: 'T' }), null);
});

test('a list that names one long list again and again does not become an info file of hundreds of megabytes', () => {
  const words = `#EXTM3U\n${'#EXTINF:4,\nhttps://cdn.test/part.ts\n'.repeat(30_000)}`;
  const raw = { formats: Array.from({ length: 400 }, (_, index) => ({ url: standInFor('blob:x'), protocol: 'm3u8_native', format_id: String(index) })) };
  const info = keptInfo([{ raw, headers: {} }], { allowPrivate: false, lists: new Map([[standInFor('blob:x'), words]]), title: 'x' });
  assert.ok(JSON.stringify(info).length < 30_000_000);
  assert.ok(info.formats.length > 10);
});

// ---- lists written to make the app or its tools stand still
const MPD = (head: string, body: string) => `<MPD type="static" ${head}><Period><AdaptationSet mimeType="video/mp4">${body}</AdaptationSet></Period></MPD>`;
test('no list costs much to read: not by blanks, not by keys that stay open, not by one address named again and again', () => {
  const start = Date.now(), memory = process.memoryUsage().rss;
  for (const text of [`#EXTM3U\n#EXT-X-KEY:METHOD=${' '.repeat(400_000)}"\n#EXTINF:5,\na.ts\n#EXT-X-ENDLIST\n`, `#EXTM3U\n#EXT-X-TARGETDURATION:4\n${'#EXT-X-KEY:METHOD=AES-128,URI="k"\n'.repeat(20_000)}${'#EXTINF:1,\na\n'.repeat(20_000)}#EXT-X-ENDLIST\n`, `#EXTM3U\n${'#EXT-X-STREAM-INF:\nblob:a\n'.repeat(25_000)}`]) {
    const list = readPageList(text, BASE, open);
    if (list) { splitPieces(list.text); isStitched(list.text); }
  }
  assert.ok(Date.now() - start < 2000, `${Date.now() - start} ms`);
  assert.ok(process.memoryUsage().rss - memory < 300e6, `${process.memoryUsage().rss - memory} bytes`);
});
test('a stream whose referer nobody said gets what a browser would send, and one that came without gets none', () => {
  const page = 'https://page.test/p?id=1#x', made = { url: 'mk-list:1', kind: 'hls', text: PARTS.replaceAll(/^(?=seg0)/gm, 'https://cdn.test/').replace('"init.mp4"', '"https://cdn.test/init.mp4"') };
  const streams = readStreams([{ url: 'https://cdn.test/f.mp4' }, { url: 'https://page.test/f.mp4' }, { url: 'http://cdn.test/f.mp4' }, { url: 'https://cdn.test/g.mp4', referer: '' }, { url: 'https://cdn.test/h.mp4', referer: 'https://player.test/e/1' }, made, { ...made, url: 'mk-list:2', page: 'https://player.test/e/1', referer: 'https://player.test/' }, { ...made, url: 'mk-list:3', page: 'file:///etc/passwd' }], page, { allowPrivate: false, header: value => value as string });
  assert.deepEqual(streams.map(({ referer }) => referer), ['https://page.test/', 'https://page.test/p?id=1', undefined, undefined, 'https://player.test/e/1', 'https://page.test/', 'https://player.test/', 'https://page.test/']);
  assert.deepEqual(streams.map(stream => stream.page).slice(5), [undefined, 'https://player.test/e/1', undefined]);
});
test('lists that name tens of thousands of others, still pictures too, hold nothing up', () => {
  const names = (count: number, line: (index: number) => string) => `#EXTM3U\n${Array.from({ length: count }, (_, index) => line(index)).join('\n')}\n`;
  const still = (index: number) => `#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=1,URI="i${index}.m3u8"`;
  assert.equal(readPageList(names(40_000, still) + '#EXT-X-STREAM-INF:BANDWIDTH=1\nv.m3u8\n', BASE, open), null);
  /* The most that is still let through, in as many streams as a check takes: none of them may name another. */
  const most = names(400, still) + names(400, index => `#EXT-X-STREAM-INF:BANDWIDTH=1\nv${index}.m3u8`).slice(8);
  assert.equal(readPageList(most, BASE, open)!.stills!.length, 400);
  const start = Date.now();
  const streams = readStreams(Array.from({ length: 40 }, (_, index) => ({ url: `https://cdn.test/${index}/list.m3u8`, kind: 'hls', ...(index < 20 ? { text: most } : {}) })), 'https://page.test/', { allowPrivate: false, header: value => value as string });
  assert.equal(withoutChildren(streams).length, 40);
  assert.ok(Date.now() - start < 1500, `${Date.now() - start} ms`);
  /* The same with all of them under one path, told from each other by their values only. */
  const values = Array.from({ length: 60 }, (_, index) => `p${index}=${index}x`).join('&'), one = `#EXTM3U\n${Array.from({ length: 998 }, (_, index) => `#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=1,URI="https://cdn.test/x?i=${index}&${values}"`).join('\n')}\n#EXT-X-STREAM-INF:BANDWIDTH=1\nhttps://cdn.test/y\n`;
  const others = readStreams([{ url: 'https://cdn.test/m.m3u8', kind: 'hls', text: one }, ...Array.from({ length: 39 }, (_, index) => ({ url: `https://cdn.test/x?i=${index < 38 ? `z${index}` : 7}&${values}&token=2`, kind: 'hls' }))], 'https://page.test/', { allowPrivate: false, header: value => value as string });
  const used = process.cpuUsage(), left = withoutChildren(others), { user, system } = process.cpuUsage(used);
  assert.equal(left.length, 39, 'one of them is named by the list, under another pass');
  assert.ok((user + system) / 1000 < 700, `${(user + system) / 1000} ms`);
});
test('a DASH list that would make yt-dlp write out millions of parts, or a name without end, is not passed on', () => {
  const film = (body: string, head = 'mediaPresentationDuration="PT24S"') => readPageList(MPD(head, body), BASE, open);
  const one = '<Representation id="1" bandwidth="1"/>';
  assert.ok(film(`<SegmentTemplate media="$Number%05d$.m4s" duration="4"/>${one}`));
  for (const [body, head] of [
    ['<SegmentTemplate media="$Number$.m4s" timescale="1000000000"/><Representation id="1" bandwidth="1"><SegmentTemplate duration="1"/></Representation>'],
    [`<SegmentTemplate media="$Number$.m4s" duration="1"/>${one}`, 'mediaPresentationDuration="P1YT10000H"'],
    [`<SegmentTemplate media="$Number$.m4s" duration="1"/>${one}`, 'mediaPresentationDuration="a year"'],
    [`<SegmentTemplate media="$Number%0400000000d$.m4s" duration="4"/>${one}`],
    [`<SegmentTemplate media="$Number$.m4s" duration="1"/>${one.repeat(400)}`, 'mediaPresentationDuration="PT10000S"'],
  ] as const) assert.equal(film(body, head), null, body.slice(0, 90));
});
test('the address stands first in every tag, after the method of a key, where FFmpeg still reads it: it cuts long lines', () => {
  const list = readPageList(`#EXTM3U\n#EXT-X-KEY:KEYFORMATVERSIONS="${'x'.repeat(300)}",URI="k",IV=0x1,METHOD=AES-128\n#EXT-X-MAP:BYTERANGE="9@0",URI="i"\n#EXTINF:4,\na.ts\n#EXT-X-ENDLIST\n`, BASE, open)!;
  assert.match(list.text, /\n#EXT-X-KEY:METHOD=AES-128,URI="https:\/\/cdn\.test\/a\/b\/k",/);
  assert.match(list.text, /\n#EXT-X-MAP:URI="https:\/\/cdn\.test\/a\/b\/i",BYTERANGE/);
});
test('a list of the film\'s still pictures is no film', () => {
  const master = readPageList(`${MASTER}#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=1,URI="still.m3u8"\n`, BASE, open)!, still = readPageList(PARTS.replace('#EXTINF', '#EXT-X-I-FRAMES-ONLY\n#EXTINF'), BASE, open)!;
  assert.deepEqual([master.stills, master.children.includes('https://cdn.test/a/b/still.m3u8'), still.still], [['https://cdn.test/a/b/still.m3u8'], false, true]);
  const film: PageStream = { url: BASE, kind: 'hls', list: master };
  assert.deepEqual(withoutChildren([film, { url: 'https://cdn.test/a/b/still.m3u8', kind: 'hls' }, { url: 'https://cdn.test/x', kind: 'hls', list: still }]), [film]);
});

// ---- whose word counts, and which film is which
test('an advert\'s frame says nothing about the page\'s film: its list does not swallow it, and comes after it', () => {
  const film: PageStream = { url: 'https://cdn.test/a/b/720.m3u8', kind: 'hls', frame: 0 }, advert: PageStream = { url: 'https://ads.test/m', kind: 'hls', frame: 7, list: readPageList(MASTER, BASE, open)! };
  assert.deepEqual(withoutChildren([advert, film]).map(({ url }) => url).sort(), [advert.url, film.url]);
  assert.deepEqual(withoutChildren([{ ...advert, frame: 0 }, film]).map(({ url }) => url), [advert.url], 'the page itself may say it');
  const item = (stream: PageStream, extra: Partial<Media> = {}): FoundItem => ({ media: media({ url: stream.url, ...extra }), stream });
  assert.equal(orderItems([item(advert), item(film)], [{ src: '', duration: 100, live: false, frame: 0 }])[0].stream, film);
  assert.equal(orderItems([item(film), item(advert)], [{ src: '', duration: 100, live: false, frame: 7 }])[0].stream, advert, 'a player in a frame plays what that frame asked for');
});
test('of two addresses nearly alike the very one is meant', () => {
  const things = ['https://cdn.test/f?token=1', 'https://cdn.test/f?token=2', 'https://cdn.test/g?video=8f14e45fceea167a5a36'];
  assert.equal(atAddress(things, 'https://cdn.test/f?token=2', String), things[1]);
  assert.equal(atAddress(things, 'https://cdn.test/f?token=3', String), things[0]);
  assert.equal(atAddress(things, 'https://cdn.test/g?video=c9f0f895fb98ab9159f5', String), undefined);
});
test('the film before counts only when it is as long as what plays now, to a third of a second', () => {
  const before = found('https://cdn.test/before', { duration: 24.6 });
  assert.equal(isPlayed(before, { src: '', duration: 24, live: false }), false);
  assert.equal(isPlayed(before, { src: '', duration: 24.5, live: false }), true);
});
test('two clips on one page, picture and sound apart, are never crossed', () => {
  const clip = (name: string, duration: number) => [found(`https://cdn.test/clip/${name}/v.mp4`, { hasAudio: false, duration }), found(`https://cdn.test/clip/${name}/a.mp4`, { hasVideo: false, heights: [], duration })];
  const [av, aa] = clip('a', 15), [bv, ba] = clip('b', 15);
  for (const items of [[av, aa, bv, ba], [av, bv, ba, aa], [ba, aa, bv, av]]) {
    const pair = pairUp(items)!, [picture] = pair.pictures.map(index => items[index].stream.url);
    assert.equal(pair.pictures.length, 1, 'two pictures of one size are two films');
    assert.equal(items[pair.sound].stream.url, picture.replace('v.mp4', 'a.mp4'));
  }
  const near = [found('https://cdn.test/x/1', { hasAudio: false, duration: 15 }), found('https://cdn.test/y/2', { hasAudio: false, heights: [360], duration: 15.6 }), found('https://cdn.test/z/3', { hasVideo: false, heights: [], duration: 15.6 })];
  assert.deepEqual(pairUp(near), { pictures: [1], sound: 2 });
});

// ---- DASH films with adverts, and lengths in round numbers
test('every period of a DASH film is a list of its own, with its own length', () => {
  const period = (id: string, seconds: number) => `<Period id="${id}" duration="PT${seconds}S"><BaseURL>${id}/</BaseURL><AdaptationSet mimeType="video/mp4"><SegmentTemplate media="$Number$.m4s" duration="4"/><Representation id="1" bandwidth="1"/></AdaptationSet></Period>`;
  const list = readPageList(`<MPD type="static" mediaPresentationDuration="PT82S">${period('ad', 7)}${period('film', 75)}</MPD>`, BASE, open)!;
  const pieces = splitPieces(list.text);
  assert.deepEqual([isStitched(list.text), pieces.map(({ seconds }) => seconds)], [true, [7, 75]]);
  for (const [index, id, other] of [[0, 'ad', 'film'], [1, 'film', 'ad']] as const) {
    assert.match(pieces[index].text, new RegExp(`mediaPresentationDuration="PT${pieces[index].seconds}S"`));
    assert.ok(pieces[index].text.includes(`"${id}"`) && !pieces[index].text.includes(`"${other}"`) && pieces[index].text.includes('<BaseURL>'), pieces[index].text);
    assert.equal(readPageList(pieces[index].text, BASE, open)?.duration, pieces[index].seconds);
  }
});
test('lengths that are all one round number are known as such', () => {
  assert.deepEqual([roundedLengths('#EXTM3U\n#EXTINF:10,\na\n#EXTINF:10,\nb\n'), roundedLengths('#EXTM3U\n#EXTINF:10,\na\n#EXTINF:1,\nb\n')], [true, false]);
});
