/* What the browser extension says about a page's streams, checked before any tool sees it. The words of an HLS or DASH list come from
   the page (its own player read them), so they are the page's word: every address in them is made absolute and must be an http(s) one that
   the page may aim at, and what yt-dlp is given is rebuilt here. No Electron in this file. */

import { createHash } from 'node:crypto';
import type { Media } from '../src/types';
import { isPrivateTarget, validateUrl } from './media';
import { refererFor } from './sniff-rules';

export type StreamKind = 'hls' | 'dash' | 'file' | 'page' | 'maybe';
export interface PageStream { url: string; kind: StreamKind; referer?: string; /** Where a list without an address of its own was read. It names the film and is no referer. */ page?: string; origin?: string; track?: string; fed?: boolean; /** The frame that asked for it or read it: 0 is the page itself. */ frame?: number; /** A film from before the page put a new player in the old one's place. */ before?: boolean; /** It may be a clip, a part of something, or the film before: it counts only when it is as long as what a player plays. */ unsure?: boolean; /** The list's own words, absolute addresses only. */ list?: PageList; }
export interface PageList { kind: 'hls' | 'dash'; text: string; /** It names other lists: the qualities first, then their sounds. */ master: boolean; children: string[]; /** Copy protection: only a player with a licence can open it. */ locked?: boolean; /** Lists of still pictures for a preview: no films. */ stills?: string[]; still?: boolean; duration?: number; live: boolean; }
export interface PagePlayer { src: string; duration?: number; live: boolean; /** The frame it is in: 0 is the page itself. */ frame?: number; /** It lies over another large player that has not said how long its film is. */ over?: boolean; }

const MAX_TEXT = 8_000_000;
const MAX_LINES = 60_000;
/** How many keys may be open at once, how much one list may make yt-dlp note down, and how long the pieces of a stitched film may be in all. */
const MAX_KEYS = 8, MAX_NOTED = 20_000_000, MAX_PIECED = 24_000_000;
/** How many other lists one list may name. Each of them is held against every stream of the page. */
const MAX_NAMED = 1000;
/** Stands in a rebuilt master for a child list the page made up itself (a blob: address): its words travel with the info, never its address. */
const STAND_IN = 'https://mk-list.invalid/';
export const isStandIn = (url: string) => url.startsWith(STAND_IN);
const digest = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 24);
export const standInFor = (address: string) => `${STAND_IN}${digest(address)}.m3u8`;

const web = (value: string | undefined) => Boolean(value && /^https?:/i.test(value));
class Refused extends Error {}

/** An address inside a list: absolute, http(s), no sign-in details, and never the LAN unless the page itself is there. */
function address(raw: string, base: string, allowPrivate: boolean): string {
  let url: string;
  try { url = validateUrl(new URL(raw.trim(), web(base) ? base : undefined).href); } catch { throw new Refused('address'); }
  if (!allowPrivate && isPrivateTarget(url)) throw new Refused('private');
  // FFmpeg takes a backslash in a list for the start of an escaped sign.
  return url.replace(/\\/g, '%5C');
}

// Nothing of the page's text is passed on as it came: the tools split lines, pair quotes and join text by rules of their own, and what is
// harmless by ours may be an address by theirs. So a list is taken apart and written anew, from the few parts a film needs.

/** Tags that stand alone or have one plain word or number. */
const HLS_PLAIN = /^#(?:EXT-X-(?:ENDLIST|DISCONTINUITY|INDEPENDENT-SEGMENTS|(?:VERSION|TARGETDURATION|MEDIA-SEQUENCE|DISCONTINUITY-SEQUENCE|PLAYLIST-TYPE|BYTERANGE):\s*[A-Z0-9@.]{1,40})|UPLYNK-SEGMENT:[\w,.:-]{1,200}|ANVATO-SEGMENT-INFO:[\w,.:=-]{1,200})\s*$/;
const HLS_NAMED = /^#(EXT-X-(?:STREAM-INF|MEDIA|KEY|SESSION-KEY|MAP)):/;
/** The values of the other tags that say something about a film. A name that is not here is left out: a tool may take it for another one. */
const HLS_KNOWN = new Set(['URI', 'BANDWIDTH', 'AVERAGE-BANDWIDTH', 'CODECS', 'SUPPLEMENTAL-CODECS', 'RESOLUTION', 'FRAME-RATE', 'HDCP-LEVEL', 'VIDEO-RANGE', 'AUDIO', 'VIDEO', 'SUBTITLES', 'CLOSED-CAPTIONS', 'NAME', 'PROGRAM-ID', 'TYPE', 'GROUP-ID', 'LANGUAGE', 'ASSOC-LANGUAGE', 'DEFAULT', 'AUTOSELECT', 'FORCED', 'INSTREAM-ID', 'CHARACTERISTICS', 'CHANNELS', 'METHOD', 'IV', 'KEYFORMAT', 'KEYFORMATVERSIONS', 'BYTERANGE']);
const HLS_VALUE = /\s*([\w-]{1,60})?\s*(?:=\s*(?:"([^"]*)"|([^",]*)))?\s*(?:,|$)/y;
/** A header that stands in the list itself: only a real one, never another list. */
const isHeader = (link: string) => { const at = link.indexOf(','); return /;base64$/i.test(link.slice(0, at)) && ['ftyp', 'styp', 'moov', 'sidx'].includes(Buffer.from(link.slice(at + 1, at + 25), 'base64').subarray(4, 8).toString('latin1')); };

function readHls(source: string, base: string, allowPrivate: boolean): PageList {
  const lines = source.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/);
  if (lines.length > MAX_LINES) throw new Refused('long');
  const master = /^#EXT-X-(?:STREAM-INF|MEDIA:)/m.test(source);
  const variants: string[] = [], tracks: string[] = [], stills: string[] = [], out = ['#EXTM3U'];
  let seconds = 0, still = false, keys = 0, locked = false;
  const named = (list: string[], url: string) => { if (variants.length + tracks.length + stills.length >= MAX_NAMED) throw new Refused('long'); list.push(url); };
  const child = (raw: string, list: string[]) => {
    const url = /^blob:/i.test(raw.trim()) && master ? standInFor(raw.trim()) : address(raw, base, allowPrivate);
    named(list, url);
    return url;
  };
  const attributes = (tag: string, words: string) => {
    const kept = new Map<string, string>(), key = /KEY$/.test(tag);
    let refused: unknown;
    for (HLS_VALUE.lastIndex = 0; HLS_VALUE.lastIndex < words.length;) {
      const from = HLS_VALUE.lastIndex, part = HLS_VALUE.exec(words);
      // What cannot be read is left out, up to the next comma.
      if (!part) { const comma = words.indexOf(',', from); if (comma < 0) break; HLS_VALUE.lastIndex = comma + 1; continue; }
      const [, name = '', quoted, plain] = part, value = (quoted ?? plain)?.trim();
      if (!HLS_KNOWN.has(name) || value === undefined) continue;
      if (name !== 'URI') { kept.set(name, (quoted === undefined || name === 'METHOD') && /^[\w.+-]+$/.test(value) ? value : `"${value.replace(/\\/g, '')}"`); continue; }
      // A key may stand in the list itself; a DRM key address (skd:) stays as it is, so yt-dlp still sees the lock.
      const whole = value.replace(/\s/g, '');
      if (!whole.includes('\\') && (key ? /^(?:data:|skd:)/i.test(whole) : tag === 'EXT-X-MAP' && /^data:/i.test(whole) && isHeader(whole))) kept.set(name, `"${whole}"`);
      else {
        try { kept.set(name, `"${tag === 'EXT-X-MEDIA' ? child(value, tracks) : address(value, base, allowPrivate)}"`); }
        catch (error) { if (!key) throw error; refused = error; }
      }
    }
    // Only a plain AES-128 key is for everybody. Any other method, a key in the form of a licence system or one under its address is a lock.
    if (key && kept.get('METHOD') !== 'NONE') {
      if (kept.get('METHOD') !== 'AES-128' || !/^"?(?:identity)?"?$/i.test(kept.get('KEYFORMAT') ?? '') || /^"skd:/i.test(kept.get('URI') ?? '')) locked = true;
      else if (refused) throw refused;
    }
    // The address stands first: FFmpeg drops what is beyond the 4096th sign of a line, and half an address may be another one. Before it only a
    // key's method: yt-dlp looks for it right behind the name of the tag, and takes the list for an open one when it stands anywhere else.
    const rank = (name: string) => name === 'METHOD' ? 0 : name === 'URI' ? 1 : 2;
    return [...kept].sort(([a], [b]) => rank(a) - rank(b)).map(([name, value]) => `${name}=${value}`).join(',');
  };
  for (const line of lines) {
    let trimmed = line.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').trim();
    // One blank says as much as a million, and takes no time to read.
    if (trimmed.startsWith('#')) trimmed = trimmed.replace(/\s+/g, ' ');
    if (!trimmed) continue;
    if (!trimmed.startsWith('#')) { keys = 0; out.push(master ? child(trimmed, variants) : address(trimmed, base, allowPrivate)); continue; }
    if (/^#EXTINF:/i.test(trimmed)) {
      const length = Math.max(0, Number.parseFloat(trimmed.slice(8)) || 0);
      seconds += length;
      out.push(`#EXTINF:${Number(length.toFixed(6))},`);
    } else if (HLS_PLAIN.test(trimmed)) out.push(trimmed);
    else if (/^#EXT-X-FAXS-CM\b/.test(trimmed)) locked = true;
    else if (trimmed.startsWith('#EXT-X-I-FRAMES-ONLY')) still = true;
    else if (master && trimmed.startsWith('#EXT-X-I-FRAME-STREAM-INF:')) {
      let url = '';
      try { url = address(/[:,] ?URI ?= ?"([^"]*)"/.exec(trimmed)?.[1] ?? '', base, allowPrivate); } catch { /* Not saved anyway. */ }
      if (url) named(stills, url);
    }
    else {
      const tag = HLS_NAMED.exec(trimmed)?.[1];
      if (!tag) continue;
      // Every open key is written out again for the parts after it.
      if (tag === 'EXT-X-KEY' && ++keys > MAX_KEYS) throw new Refused('long');
      try { out.push(`#${tag}:${attributes(tag, trimmed.slice(tag.length + 2))}`); }
      // Subtitles are not saved: one that stands somewhere odd is no reason to refuse the film.
      catch (error) { if (!(error instanceof Refused) || !/TYPE=\s*"?SUBTITLES/.test(trimmed)) throw error; }
    }
  }
  const live = !master && !out.includes('#EXT-X-ENDLIST') && !out.some(line => /^#EXT-X-PLAYLIST-TYPE:\s*VOD/.test(line));
  // yt-dlp knows only some locks by their names, but every one by this tag.
  if (locked) out.splice(1, 0, '#EXT-X-FAXS-CM:');
  const children = [...variants, ...tracks], text = `${out.join('\n')}\n`;
  // yt-dlp notes the whole list with every quality it names.
  if (children.length * text.length > MAX_NOTED) throw new Refused('long');
  return { kind: 'hls', text, master, children, live, ...(locked ? { locked } : {}), ...(stills.length ? { stills } : {}), ...(still ? { still } : {}), ...(seconds > 0 && !live ? { duration: seconds } : {}) };
}

const unescapeXml = (value: string) => value.replace(/&([^&;]{0,10})(;?)/g, (_, name: string, end: string) => {
  const number = /^#(?:x([\da-f]{1,6})|(\d{1,7}))$/i.exec(name), code = number ? Number.parseInt(number[1] ?? number[2], number[1] ? 16 : 10) : 0;
  const sign = number ? code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : undefined : ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" } as Record<string, string>)[name];
  // A name that only a declaration could explain.
  if (!end || sign === undefined) throw new Refused('unreadable');
  return sign;
});
const escapeXml = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** A length in seconds; one that is written in another way than lists do is refused, because the tools would read something else in it. */
function isoSeconds(value: string | undefined): number {
  if (!value) return 0;
  const match = /^P(?:0+Y)?(?:0+M)?(?:(\d{1,9}(?:\.\d+)?)D)?(?:T(?:(\d{1,9}(?:\.\d+)?)H)?(?:(\d{1,9}(?:\.\d+)?)M)?(?:(\d{1,9}(?:\.\d+)?)S)?)?$/.exec(value);
  if (!match) throw new Refused('length');
  return (Number(match[1]) || 0) * 86400 + (Number(match[2]) || 0) * 3600 + (Number(match[3]) || 0) * 60 + (Number(match[4]) || 0);
}

/** The parts of a DASH list that say where the film is and what it is like. Everything else (events, clocks, other places of the list) is left out. */
const DASH_PARTS = new Set(['MPD', 'Period', 'AdaptationSet', 'Representation', 'BaseURL', 'SegmentTemplate', 'SegmentTimeline', 'S', 'SegmentList', 'SegmentURL', 'SegmentBase', 'Initialization', 'RepresentationIndex', 'ContentProtection', 'AudioChannelConfiguration', 'Role']);
const DASH_ADDRESS = new Set(['media', 'initialization', 'sourceURL', 'index']);
const DASH_TAG = /<(\/?)(?:[A-Za-z_][\w.-]{0,60}:)?([A-Za-z_][\w.-]{0,60})((?:\s+[A-Za-z_][\w.:-]{0,100}\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/y;
const DASH_VALUE = /\s+([A-Za-z_][\w.:-]{0,100})\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/g;
const DASH_NUMBER = new Set(['r', 'd', 't', 'timescale', 'duration', 'startNumber', 'presentationTimeOffset']);
const MAX_TAGS = 400_000, MAX_PARTS = 300_000, MAX_NAMES = 200_000_000;
/** The gaps in a part's name that a list may have: a plain number, at most twenty signs wide, or the name of the quality. */
const DASH_GAP = /^(?:RepresentationID|(?:Number|Time|Bandwidth)(?:%0?(?:1?\d|20)d)?)?$/;
/** What a level of the list says about its parts. What a film (Representation) does not say itself, the levels around it say for it. */
interface Parts { timescale?: number; duration?: number; /** By its timeline, and by its list of addresses. */ timed?: number; named?: number; seconds?: number; }

function readDash(source: string, base: string, allowPrivate: boolean): PageList {
  // An address in a part's name may stay as short as it is, but only where no reader could take it for more than a path.
  const partAddress = (raw: string, template: boolean) => {
    const value = raw.trim();
    if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(value)) throw new Refused('address');
    const gaps = template ? value.split('$') : [value];
    if (gaps.length % 2 === 0 || gaps.some((gap, index) => index % 2 && !DASH_GAP.test(gap))) throw new Refused('address');
    longest = Math.max(longest, value.length + gaps.length * 10); named = Math.max(named, gaps.filter(gap => gap === 'RepresentationID').length);
    if (/^https?:/i.test(value)) { address(value.replace(/\$[^$]*\$/g, '1'), base, allowPrivate); return value; }
    if (/^[a-z][\w+.-]*:|^[\\/]{2}|:\/\/|^:/i.test(value)) throw new Refused('address');
    return value;
  };
  interface Open { name: string; base: string; own?: boolean; from: number; named?: boolean; ranged?: boolean; parts: Parts; films: Parts[]; }
  const out: string[] = [], open: Open[] = [];
  // The longest name of a part, how often it has the quality's own name in it, and how long that is.
  let longest = 0, named = 0, widest = 0;
  const own = web(base) ? address('.', base, allowPrivate) : '';
  const place = (url: string) => url && `<BaseURL>${escapeXml(url)}</BaseURL>`;
  // A few signs can say billions of parts, and the tools write all of them down: they are counted the way yt-dlp does.
  const count = (node: Open, parent?: Open) => {
    const { name, parts } = node;
    if (name === 'SegmentTimeline' || name === 'SegmentTemplate' || name === 'SegmentList') {
      const into = parent?.parts;
      if (into) for (const key of ['timed', 'named', 'timescale', 'duration'] as const) if (parts[key] !== undefined) into[key] = key === 'duration' ? Math.min(into[key] ?? Infinity, parts[key]) : Math.max(into[key] ?? 0, parts[key]);
      return;
    }
    if (name === 'Representation') node.films.push({});
    for (const film of node.films) { for (const key of ['timescale', 'duration', 'timed', 'named'] as const) film[key] ??= parts[key]; film.seconds ||= parts.seconds; }
    if (parent) { for (const film of node.films) parent.films.push(film); return; }
    const all = node.films.reduce((sum, { timed, named: addresses, duration, timescale, seconds }) => sum + Math.max(timed ?? 0, addresses ?? 0, timed === undefined && duration !== undefined ? Math.ceil((seconds ?? 0) * (timescale || 1) / (duration || 1)) : 0), 0);
    if (all > MAX_PARTS || all * (longest + named * widest) > MAX_NAMES) throw new Refused('long');
  };
  let at = 0, words = '', skipped = 0, tags = 0, rootAt = -1;
  let head: Record<string, string> = {};
  for (;;) {
    const next = source.indexOf('<', at);
    if (next < 0) break;
    words += source.slice(at, next);
    const aside = source.startsWith('<!--', next) ? '-->' : source.startsWith('<?', next) ? '?>' : '';
    if (source.startsWith('<![CDATA[', next)) { const end = source.indexOf(']]>', next); if (end < 0) throw new Refused('unreadable'); if (!skipped) words += escapeXml(source.slice(next + 9, end)); at = end + 3; continue; }
    if (aside) { const end = source.indexOf(aside, next + 2); if (end < 0) throw new Refused('unreadable'); at = end + aside.length; continue; }
    DASH_TAG.lastIndex = next;
    const tag = DASH_TAG.exec(source);
    // A declaration can pull in other files or blow up in memory; no real list has one.
    if (!tag || ++tags > MAX_TAGS) throw new Refused('unreadable');
    at = DASH_TAG.lastIndex;
    const [, closing, name, values, alone] = tag, text = words, top = open.at(-1);
    words = '';
    if (skipped) { if (!alone) skipped += closing ? -1 : 1; continue; }
    if (closing) {
      if (!top || top.name !== name) throw new Refused('unreadable');
      open.pop();
      const parent = open.at(-1);
      count(top, parent);
      if (name === 'BaseURL') {
        // Written out whole, below its parent's address: no reader puts it together in a way of its own. Only the first of several counts.
        if (!parent || parent.own) continue;
        parent.own = true;
        parent.base = address(unescapeXml(text), parent.base, allowPrivate);
        if (parent.name === 'MPD') out[rootAt] = place(parent.base); else out.push(place(parent.base));
      // Parts that are only ranges of the representation's one file: the file itself says it all, and yt-dlp cannot read the ranges.
      } else if (name === 'SegmentList' && parent?.own && top.ranged && !top.named) out.length = top.from;
      else out.push(`</${name}>`);
      continue;
    }
    if (!DASH_PARTS.has(name) || (!top && name !== 'MPD') || (top?.name === 'BaseURL')) { if (!alone) skipped = 1; continue; }
    if (name === 'BaseURL') { if (!alone) open.push({ name, base: '', from: out.length, parts: {}, films: [] }); continue; }
    const attributes: Record<string, string> = {};
    for (const [, key, double, single] of values.matchAll(DASH_VALUE)) {
      if (key.includes(':') || key === 'xmlns') continue;
      const raw = double ?? single;
      const value = unescapeXml(raw);
      attributes[key] = DASH_ADDRESS.has(key) ? partAddress(value, name === 'SegmentTemplate') : value.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim();
      if (DASH_NUMBER.has(key) && !(name === 'Period' || name === 'MPD') && !/^-?\d{1,18}$/.test(attributes[key])) throw new Refused('unreadable');
    }
    if (open.length > 12) throw new Refused('unreadable');
    const list = open.find(one => one.name === 'SegmentList');
    if (list) { if (attributes.media || attributes.sourceURL) list.named = true; if (attributes.mediaRange) list.ranged = true; }
    const number = (key: string) => attributes[key] ? Math.abs(Number(attributes[key])) : undefined;
    const node: Open = { name, base: top?.base ?? own, from: out.length, parts: {}, films: [] };
    if (name === 'Period' || name === 'MPD') node.parts.seconds = isoSeconds(attributes.duration ?? attributes.mediaPresentationDuration);
    if (name === 'Representation') widest = Math.max(widest, (attributes.id ?? '').length);
    if (/^Segment(?:Template|List)$/.test(name)) Object.assign(node.parts, { timescale: number('timescale'), duration: number('duration') });
    if (name === 'S' && top) top.parts.timed = (top.parts.timed ?? 0) + Math.max(0, Number(attributes.r ?? 0)) + 1;
    if (name === 'SegmentURL' && top) top.parts.named = (top.parts.named ?? 0) + 1;
    if (!alone) open.push(node); else if (name !== 'S' && name !== 'SegmentURL') count(node, top);
    out.push(`<${name}${top ? '' : ' xmlns="urn:mpeg:dash:schema:mpd:2011"'}${Object.entries(attributes).map(([key, value]) => ` ${key}="${escapeXml(value)}"`).join('')}${alone ? '/' : ''}>`);
    // The list's own place, for the readers that are not told it.
    if (!top) { if (rootAt >= 0) throw new Refused('unreadable'); head = attributes; rootAt = out.push(place(own)) - 1; }
  }
  if (rootAt < 0 || open.length || skipped) throw new Refused('no list');
  const live = head.type === 'dynamic', seconds = isoSeconds(head.mediaPresentationDuration ?? '');
  return { kind: 'dash', text: out.join('\n'), master: true, children: [], live, ...(seconds > 0 && !live ? { duration: seconds } : {}) };
}

/** Reads a list's words, or null when they are no list, too long or aim where the page may not. */
export function readPageList(source: unknown, base: string, options: { allowPrivate: boolean }): PageList | null {
  if (typeof source !== 'string' || source.length < 8 || source.length > MAX_TEXT) return null;
  const start = source.slice(0, 3000).replace(/^\uFEFF?\s*/, '');
  try {
    if (start.startsWith('#EXTM3U')) return readHls(source, base, options.allowPrivate);
    if (/<(?:\w+:)?MPD[\s>]/.test(start)) return readDash(source, base, options.allowPrivate);
  } catch (error) { if (!(error instanceof Refused)) throw error; }
  return null;
}

// ---- a film with adverts put into it by the server ----------------------------------------------------------
// Each piece comes from another encoder. Saved as one file, players and FFmpeg read it only as far as the first piece's tracks go. In a DASH
// list each piece is a period of its own, and yt-dlp takes only one of them when their qualities differ.

export interface Piece { text: string; seconds: number; }
/** Every piece of a list as a complete list of its own: with its header, its open key and that key's start value, and the place of every
 *  part in its file written out, because all of these may stand in the list before the piece begins. A new header begins a piece too. */
export function splitPieces(text: string): Piece[] {
  if (!text.startsWith('#EXTM3U')) return splitPeriods(text);
  const pieces: { lines: string[]; seconds: number; longest: number; map: string; keys: string; first: number }[] = [];
  const ends = new Map<string, number>();
  let piece: (typeof pieces)[number] | undefined, written = 0, map = '', mapKeys = '', keys: string[] = [], keyed = false, number = 0, length = 0, range = '';
  const NONE = '#EXT-X-KEY:METHOD=NONE';
  const locked = (at: number) => keys.map(key => /METHOD=AES-128/.test(key) && !/[:,]IV=/.test(key) ? `${key},IV=0x${at.toString(16).padStart(32, '0')}` : key).join('\n');
  let skipping = false;
  for (const line of text.split('\n')) {
    if (line === '#EXT-X-DISCONTINUITY') piece = undefined;
    // Parts that the list itself marks as adverts: yt-dlp leaves them out, and a piece of nothing else would be an empty file.
    else if (/^#(?:UPLYNK-SEGMENT:.*,ad|ANVATO-SEGMENT-INFO:.*type=ad.*)$/.test(line)) skipping = true;
    else if (/^#(?:UPLYNK-SEGMENT:.*,segment|ANVATO-SEGMENT-INFO:.*type=master.*)$/.test(line)) skipping = false;
    else if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) number = Number.parseInt(line.slice(22), 10) || 0;
    else if (line.startsWith('#EXT-X-MAP:')) { map = line; mapKeys = locked(number); }
    else if (line.startsWith('#EXT-X-KEY:')) { if (!keyed) keys = []; keyed = true; if (!/METHOD=NONE/.test(line)) keys.push(line); }
    else if (line.startsWith('#EXTINF:')) length = Number.parseFloat(line.slice(8)) || 0;
    else if (line.startsWith('#EXT-X-BYTERANGE:')) range = line.slice(17).trim();
    else if (line && !line.startsWith('#')) {
      const [size, from] = range.split('@').map(Number), start = from ?? ends.get(line) ?? 0;
      if (range) ends.set(line, start + size);
      if (skipping) { number++; length = 0; range = ''; keyed = false; continue; }
      if (!piece || piece.map !== map) { piece = { lines: [], seconds: 0, longest: 0, map, keys: '', first: number }; pieces.push(piece); if (map) { if (mapKeys) piece.lines.push(mapKeys); piece.lines.push(map); piece.keys = mapKeys; } }
      const now = locked(number);
      if (now !== piece.keys) { piece.lines.push(now || NONE); piece.keys = now; }
      if (range) piece.lines.push(`#EXT-X-BYTERANGE:${size}@${start}`);
      piece.lines.push(`#EXTINF:${length},`, line);
      // Keys that are written out with every part can grow beyond all bounds; such a list is left to the ordinary way.
      if ((written += now.length + mapKeys.length + line.length) > MAX_PIECED) return [];
      piece.seconds += length; piece.longest = Math.max(piece.longest, length);
      number++; length = 0; range = ''; keyed = false;
    }
  }
  return pieces.map(({ lines, seconds, longest, first }) => ({ seconds, text: `#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-TARGETDURATION:${Math.ceil(longest) || 1}\n#EXT-X-MEDIA-SEQUENCE:${first}\n#EXT-X-PLAYLIST-TYPE:VOD\n${lines.join('\n')}\n#EXT-X-ENDLIST\n` }));
}
/** Every period of a DASH list, as readDash wrote it, as a list of its own. */
function splitPeriods(text: string): Piece[] {
  const lines = text.split('\n'), first = lines.findIndex(line => line.startsWith('<Period'));
  if (first < 0) return [];
  const value = (line: string, name: string) => { try { return isoSeconds(new RegExp(`\\s${name}="([^"]*)"`).exec(line)?.[1]); } catch { return 0; } };
  const periods: { lines: string[]; start?: number; seconds: number }[] = [];
  for (const line of lines.slice(first)) {
    if (line.startsWith('<Period')) periods.push({ lines: [], seconds: value(line, 'duration'), ...(/\sstart="/.test(line) ? { start: value(line, 'start') } : {}) });
    if (!line.startsWith('</MPD')) periods.at(-1)?.lines.push(line);
  }
  const whole = value(lines[0], 'mediaPresentationDuration');
  let at = 0;
  periods.forEach((period, index) => {
    const start = period.start ?? at, next = periods[index + 1]?.start ?? (index === periods.length - 1 ? whole : 0);
    period.seconds ||= Math.max(0, next - start);
    at = start + period.seconds;
  });
  return periods.filter(period => period.lines.some(line => line.startsWith('<Representation'))).map(period => ({
    seconds: period.seconds, text: [lines[0].replace(/ mediaPresentationDuration="[^"]*"/, '').replace(/>$/, `${period.seconds ? ` mediaPresentationDuration="PT${Number(period.seconds.toFixed(6))}S"` : ''}>`), ...lines.slice(1, first), ...period.lines, '</MPD>'].join('\n')
  }));
}
/** Every part is said to be of one length, the last one too: that is a packager's round number, and the film may well be shorter. */
export const roundedLengths = (text: string) => new Set(text.match(/^#EXTINF:[\d.]+/gm)).size === 1;
/** Does the list join several pieces? */
export const isStitched = (text: string) => splitPieces(text).length > 1;
/** Windows takes command lines of some 32,000 characters. */
const LONGEST_LINK = 24_000;
/** The one address that tells what an HLS list's film is like: the header or the first part of its longest piece. Locked parts (an open key) can
 *  only be read through a list, so they are given as one. */
export function tellingPart(text: string): string | undefined {
  const pieces = [{ seconds: 0, map: '', key: '', part: '' }];
  for (const line of text.split('\n')) {
    const piece = pieces[pieces.length - 1];
    if (line === '#EXT-X-DISCONTINUITY') pieces.push({ ...piece, seconds: 0, part: '' });
    else if (line.startsWith('#EXT-X-MAP')) piece.map = /[:,]URI="([^"]+)"/.exec(line)?.[1] ?? '';
    else if (line.startsWith('#EXT-X-KEY')) piece.key = /METHOD=NONE/.test(line) ? '' : line;
    else if (line.startsWith('#EXTINF:')) piece.seconds += Number.parseFloat(line.slice(8)) || 0;
    else if (line && !line.startsWith('#')) piece.part ||= line;
  }
  const { map, key, part } = pieces.reduce((best, piece) => piece.seconds > best.seconds ? piece : best);
  const whole = map.startsWith('data:');
  if (part && (whole || (key && !map))) {
    const link = wordsLink({ kind: 'hls', text: `#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-TARGETDURATION:30\n${whole ? `#EXT-X-MAP:URI="${map}"\n` : ''}${key ? `${key}\n` : ''}#EXTINF:10,\n${part}\n#EXT-X-ENDLIST\n` });
    return link.length <= LONGEST_LINK ? link : undefined;
  }
  return (whole ? undefined : map || part) || undefined;
}

/** What a player needs to know about a piece before it can show it. Pieces that say the same can be put together as they are. */
export function pieceShape(probe: any): string {
  return JSON.stringify((probe?.streams ?? []).filter((stream: any) => ['video', 'audio'].includes(stream.codec_type)).map((stream: any) => [stream.codec_type, stream.codec_name, stream.width, stream.height, stream.pix_fmt, stream.sample_rate, stream.channels, stream.extradata_hash]));
}

/** The link that gives a list's words to yt-dlp without any address of ours. */
export const wordsLink = (list: Pick<PageList, 'kind' | 'text'>) => `data:${list.kind === 'hls' ? 'application/vnd.apple.mpegurl' : 'application/dash+xml'};base64,${Buffer.from(list.text, 'utf8').toString('base64')}`;

const plainPath = (url: string) => { try { const parsed = new URL(url); return parsed.origin + parsed.pathname; } catch { return url; } };
/** Words in the name of a value that say who asks, until when or for which bytes: such a value never tells one film from another. */
const PASS_WORD = /^(?:tokens?|sig|sign|signature|signed|expir(?:es?|ed|y|ation)|exp|hmac|auth\w*|policy|nonce|credentials?|digest|hdn\w*|acl|cmcd|ip|ua|cache\w*|nocache|rand|random|rnd|cb|range|byte(?:start|end|range)|rn|rbuf|wmsauthsign)$/;
/** Words that mean that only when the value looks it: session=2 may be the second one of a day. */
const MAYBE_PASS = /^(?:hash|session\w*|sess|request|visitor|client|device|user\w*|play|e|ts|t|st|sid|uid|start|end|time|md5)$/;
const NAMING = /(?:^|[_-]|[a-z])id$|^(?:v|f|m|n|q|p|file|src|url|name|path|slug|key|title)$/i;
/** A date in seconds, a chance number, or a long word with letters and digits in it. */
const MADE_UP = /^\d{10}(?:\d{3})?$|^0?\.\d{6,}$|^(?=.*\d)(?=.*[a-z])[\w.~%+/=-]{16,}$/i;
/** Does this value of an address tell one film from another, or does it say who asks, until when or for which bytes? By its name: a value that
 *  only looks made up may be the number of the film. `loosely`: whatever may be a pass counts as one; only for addresses of which something else
 *  says that they belong together. The extension has the same rule (detect.js, telling). */
export function telling(name: string, value: string, loosely = false): boolean {
  const words = name.replace(/([a-z\d])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z\d]+/).filter(Boolean);
  if (!words.length || /^x-(?:amz|goog)-|^_hls_|key-?pair/i.test(name) || words.some(word => PASS_WORD.test(word))) return false;
  if (words.some(word => MAYBE_PASS.test(word))) return !loosely && !MADE_UP.test(value);
  return !loosely || NAMING.test(name) || !MADE_UP.test(value);
}
/** An address without its token: what is left names the film. */
const filmAddress = (url: string, loosely = false) => {
  if (!web(url)) return url;
  try { return `${plainPath(url)}?${[...new URL(url).searchParams].filter(([name, value]) => telling(name, value, loosely)).map(String).sort().join('&')}`; } catch { return url; }
};
/** The same thing under a new token: equal but for the values that do not name the film. */
export function sameAddress(a: string, b: string, loosely = false): boolean {
  return a === b || (web(a) && plainPath(a) === plainPath(b) && filmAddress(a, loosely) === filmAddress(b, loosely));
}
/** Finds the things at an address, whatever token it carries. Each address is taken apart once: a list may name a thousand others, too many to
 *  hold each against every stream. */
export function byAddress<T>(things: T[], of: (thing: T) => string): (url: string) => T[] {
  const places = new Map<string, T[]>();
  for (const thing of things) { const at = filmAddress(of(thing)), known = places.get(at); if (known) known.push(thing); else places.set(at, [thing]); }
  return url => places.get(filmAddress(url)) ?? [];
}
/** Of several things with an address, the one at this very address, else the one that differs in no more than its token. */
export function atAddress<T>(things: T[], url: string, of: (thing: T) => string): T | undefined {
  return things.find(thing => of(thing) === url) ?? things.find(thing => sameAddress(of(thing), url));
}
/** May the words of one stream say something about another? Only when one frame asked for both, or the page itself speaks: an advert's list
 *  that names the page's film is no reason to take that film for a part of the advert. */
export const speaksFor = (one: { frame?: number }, other: { frame?: number }) => one.frame === other.frame || one.frame === 0;

/** The streams of a page without the ones another list already names: a master stands for its variants. Masters come first. */
export function withoutChildren(streams: PageStream[]): PageStream[] {
  const names = streams.filter(stream => stream.list?.master).map(({ frame, list }) => ({ frame, all: [...list!.children, ...list!.stills ?? []] }));
  const exact = names.map(({ all }) => new Set(all));
  const alike = names.map(({ all }) => byAddress(all, child => child));
  const kept = streams.filter(stream => !stream.list?.still && (stream.list?.master && stream.list.children.length ? true
    : !names.some((one, index) => speaksFor(one, stream) && (exact[index].has(stream.url) || (stream.url.startsWith('blob:') && exact[index].has(standInFor(stream.url))) || alike[index](stream.url).length))));
  const weight = (stream: PageStream) => stream.kind === 'hls' || stream.kind === 'dash' ? stream.list?.master ? 0 : 1 : 2;
  return kept.map((stream, index) => ({ stream, index })).sort((a, b) => weight(a.stream) - weight(b.stream) || a.index - b.index).map(({ stream }) => stream);
}

// ---- which film goes on top --------------------------------------------------------------------------------

export interface FoundItem { media: Media; stream: PageStream; }
const LONGEST_AD = 65;
export const close = (a: number, b: number) => Math.abs(a - b) <= Math.max(1.5, Math.max(a, b) * 0.012);

/** Is this what the player plays: the same address, a live one for a live one, or the same length? An address that is only nearly the same
 *  does not count when the lengths say otherwise. */
export function fitsPlayer({ media, stream }: FoundItem, player: PagePlayer): boolean {
  const lengths = Boolean(player.duration && media.duration), alike = lengths && close(player.duration!, media.duration!);
  if (player.src && (stream.url === player.src || (sameAddress(stream.url, player.src) && (!lengths || alike)))) return true;
  return Boolean((player.live && media.isLive) || alike);
}
/** A film nobody can be sure of, such as the one before this one: only one that is just as long as what plays now, to a third of a second. */
export const isPlayed = ({ media, stream }: FoundItem, player: PagePlayer) => Boolean((player.src && stream.url === player.src) || (player.live && media.isLive) || (player.duration && media.duration && Math.abs(player.duration - media.duration) <= 0.35));

/** The person's film first. The player they are watching tells its length and sometimes its address; what no player shows comes after,
 *  and a short piece that shares the only player with a much longer film, or lies over the player of one, is the advert before it. What
 *  another frame asked for comes after what the player's own frame or the page did. */
export function orderItems(items: FoundItem[], players: PagePlayer[]): FoundItem[] {
  const known = players.some(player => player.src || player.duration || player.live);
  // 0: asked for by the player's own frame (or nobody knows), 1: by the page around it, 2: by some other frame.
  const farness = (stream: PageStream, frame: number | undefined) => frame === undefined || stream.frame === undefined || stream.frame === frame ? 0 : stream.frame === 0 ? 1 : 2;
  // What fits no player comes last: a film of another length is surely not the one that plays, one of unknown length may be. Of several
  // that fit a player, the one at its address is meant, then the one nearest to its length.
  const place = (item: FoundItem) => {
    const at = players.findIndex(player => fitsPlayer(item, player)), player = players[at];
    if (!player) return { at: players.length + (known && item.media.duration ? 1 : 0), far: farness(item.stream, players[0]?.frame), gap: 0 };
    return { at, far: farness(item.stream, player.frame), gap: player.src && item.stream.url === player.src ? -2 : player.src && sameAddress(item.stream.url, player.src) ? -1 : player.duration && item.media.duration ? Math.abs(player.duration - item.media.duration) : 0 };
  };
  const sorted = items.map((item, index) => ({ item, index, ...place(item) })).sort((a, b) => a.at - b.at || Number(a.far > 1) - Number(b.far > 1) || Number(b.item.media.hasVideo) - Number(a.item.media.hasVideo) || a.gap - b.gap || a.far - b.far || a.index - b.index).map(({ item }) => item);
  const [top, ...rest] = sorted;
  if ((players.length === 1 || players[0]?.over) && top?.media.duration && top.media.duration <= LONGEST_AD) {
    const film = rest.find(item => item.media.hasVideo && speaksFor(item.stream, top.stream) && (item.media.isLive || (item.media.duration ?? 0) >= top.media.duration! * 3));
    if (film) return [film, ...sorted.filter(item => item !== film)];
  }
  return sorted;
}

/** The same film twice: read under two addresses, or a variant of a list that is there too. */
export function dropTwins(items: FoundItem[], formatsOf: (item: FoundItem) => string[]): FoundItem[] {
  const kept: FoundItem[] = [];
  const twins = (a: FoundItem, b: FoundItem) => a.media.isLive === b.media.isLive && String(a.media.heights) === String(b.media.heights) && (a.media.isLive ? sameAddress(a.stream.url, b.stream.url) : a.media.duration === b.media.duration && sameAddress(a.stream.url, b.stream.url, true));
  const holds = (list: FoundItem, other: FoundItem) => speaksFor(list.stream, other.stream) && formatsOf(list).some(url => url === other.stream.url);
  for (const item of items) {
    if (kept.some(other => twins(other, item) || holds(other, item))) continue;
    for (let i = kept.length - 1; i >= 0; i--) if (holds(item, kept[i])) kept.splice(i, 1);
    kept.push(item);
  }
  return kept;
}

// ---- picture and sound apart -------------------------------------------------------------------------------

export interface Pair { pictures: number[]; sound: number; }
const folder = (url: string) => plainPath(url).replace(/[^/]*$/, '');
/** Finds a film that a page keeps as a picture file and a sound file: picture only and sound only, of one length, from one page. A length
 *  that is only near is not enough by itself: then both must lie in one folder. Every picture first looks for the sound that suits it best;
 *  only pictures that look for the same one, and differ in size, are the qualities of one film. */
export function pairUp(items: FoundItem[]): Pair | null {
  const only = (kind: 'picture' | 'sound') => items.map((item, index) => ({ item, index, fed: Boolean(item.stream.fed) })).filter(({ item }) => !item.media.isLive && item.stream.kind !== 'page' && Boolean(item.media.duration) && item.media.hasVideo === (kind === 'picture') && item.media.hasAudio === (kind === 'sound'));
  const pictures = only('picture'), sounds = only('sound');
  const beside = (a: FoundItem, b: FoundItem) => folder(a.stream.url) === folder(b.stream.url);
  const gap = (a: FoundItem, b: FoundItem) => Math.abs(a.media.duration! - b.media.duration!);
  // How far two addresses are written alike from their start.
  const alike = (a: FoundItem, b: FoundItem) => { const one = plainPath(a.stream.url), two = plainPath(b.stream.url); let at = 0; while (at < one.length && one[at] === two[at]) at++; return at; };
  type Side = (typeof pictures)[number];
  const soundOf = ({ item: picture, index, fed }: Side) => sounds.map(sound => ({ ...sound, gap: gap(sound.item, picture), near: beside(sound.item, picture), alike: alike(sound.item, picture), own: sound.item.stream.frame === picture.stream.frame, far: Math.abs(sound.index - index) }))
    .filter(sound => sound.gap <= (sound.near ? Math.max(1.5, picture.media.duration! * 0.02) : 0.7))
    // A quarter of a second in length says more than the names, and the names more than who came first.
    .sort((a, b) => Number(b.own) - Number(a.own) || Number(b.fed === fed) - Number(a.fed === fed) || Number(b.near) - Number(a.near) || Math.round(a.gap * 4) - Math.round(b.gap * 4) || b.alike - a.alike || a.gap - b.gap || a.far - b.far)[0];
  const looks = pictures.map(picture => ({ ...picture, sound: soundOf(picture) })).filter(({ sound }) => sound);
  // Of the pictures that want one sound, the one that suits it best has it.
  const [first] = looks.sort((a, b) => Number(b.fed) - Number(a.fed) || a.index - b.index);
  if (!first) return null;
  const rivals = looks.filter(({ sound }) => sound.index === first.sound.index), size = ({ item }: Side) => item.media.heights[0] ?? 0;
  const [best] = [...rivals].sort((a, b) => Number(b.fed) - Number(a.fed) || Math.round(a.sound.gap * 4) - Math.round(b.sound.gap * 4) || b.sound.alike - a.sound.alike || a.sound.gap - b.sound.gap || a.index - b.index);
  const taken = [best];
  for (const other of rivals) if (gap(other.item, best.item) <= (beside(other.item, best.item) ? 0.3 : 0.15) && !taken.some(one => size(one) === size(other))) taken.push(other);
  return { pictures: taken.map(({ index }) => index).sort((a, b) => a - b), sound: best.sound.index };
}

// ---- what the download is given ----------------------------------------------------------------------------

const HEADER_NAME = /^[A-Za-z][A-Za-z0-9-]{0,39}$/;
const COPIED = ['format_id', 'vcodec', 'acodec', 'width', 'height', 'fps', 'tbr', 'vbr', 'abr', 'asr', 'filesize', 'filesize_approx', 'dynamic_range', 'resolution', 'language', 'quality', 'preference', 'source_preference', 'language_preference'];
const LISTED = new Set(['m3u8', 'm3u8_native', 'http_dash_segments']);
const MAX_FRAGMENTS = 100_000;
/** How many formats, and how many characters of lists, one film's info file holds. */
const MAX_FORMATS = 200, MAX_KEPT = 24_000_000;

/** One format of a read, rebuilt from a whitelist: only addresses the page may aim at, only names we choose. Null when nothing is left of it. */
function keptFormat(format: any, options: { allowPrivate: boolean; lists: Map<string, string> }): any | null {
  if (!format || typeof format.url !== 'string' || format.has_drm) return null;
  const protocol = String(format.protocol ?? 'https');
  const listed = LISTED.has(protocol);
  if (!listed && protocol !== 'http' && protocol !== 'https') return null;
  const check = (url: string) => address(url, '', options.allowPrivate);
  const out: any = {};
  try {
    if (/^data:/i.test(format.url)) {
      const words = options.lists.get(format.url);
      if (protocol === 'http_dash_segments') out.url = STAND_IN;
      else if (words) { out.url = STAND_IN; out.hls_media_playlist_data = words; } else return null;
    } else if (isStandIn(format.url)) {
      const words = options.lists.get(format.url);
      if (!words) return null;
      out.url = format.url; out.hls_media_playlist_data = words;
    } else out.url = check(format.url);
    if (protocol === 'http_dash_segments') {
      if (!Array.isArray(format.fragments) || !format.fragments.length || format.fragments.length > MAX_FRAGMENTS) return null;
      const base = typeof format.fragment_base_url === 'string' ? check(format.fragment_base_url) : undefined;
      const hosts = new Set<string>();
      out.fragments = format.fragments.map((fragment: any) => {
        const url = new URL(String(fragment?.url ?? fragment?.path ?? ''), base);
        if (!hosts.has(url.origin)) { check(url.href); hosts.add(url.origin); }
        return { url: url.href, ...(Number(fragment.duration) > 0 ? { duration: Number(fragment.duration) } : {}) };
      });
    }
  } catch { return null; }
  out.protocol = listed ? (protocol === 'http_dash_segments' ? protocol : 'm3u8_native') : new URL(out.url).protocol.slice(0, -1);
  out.ext = format.vcodec === 'none' ? 'm4a' : 'mp4';
  for (const key of COPIED) if (typeof format[key] === 'string' || typeof format[key] === 'number') out[key] = format[key];
  out.format_id = String(out.format_id ?? 'one').replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 40) || 'one';
  return out;
}

/** The info file of a film that no single address stands for: a list only the page has, or a picture and a sound apart. */
export function keptInfo(reads: { raw: any; headers: Record<string, string>; sound?: boolean; picture?: boolean }[], options: { allowPrivate: boolean; lists: Map<string, string>; title: string; duration?: number; live?: boolean; /** How many formats may be in it. */ room?: number }): any | null {
  const formats: any[] = [];
  let room = MAX_KEPT;
  reads.forEach(({ raw, headers, sound, picture }, part) => {
    const entry = Array.isArray(raw?.entries) ? raw.entries.find(Boolean) : raw;
    for (const format of Array.isArray(entry?.formats) && entry.formats.length ? entry.formats : entry ? [entry] : []) {
      const kept = keptFormat(format, options);
      if (!kept || formats.length >= (options.room ?? MAX_FORMATS) || (room -= kept.hls_media_playlist_data?.length ?? 0) < 0) continue;
      if (sound) kept.vcodec = 'none';
      if (picture) kept.acodec = 'none';
      if (sound) kept.ext = 'm4a';
      if (reads.length > 1) kept.format_id = `${part}-${kept.format_id}`.slice(0, 40);
      kept.http_headers = Object.fromEntries(Object.entries(headers).filter(([name, value]) => HEADER_NAME.test(name) && !/[\r\n\0]/.test(value)));
      formats.push(kept);
    }
  });
  if (!formats.length) return null;
  return {
    _type: 'video', id: digest(formats.map(format => format.url + (format.hls_media_playlist_data ?? '')).join('\n')), title: options.title.slice(0, 300) || 'Untitled media',
    extractor: 'generic', extractor_key: 'Generic', ext: formats.some(format => format.vcodec !== 'none') ? 'mp4' : 'm4a', formats,
    ...(options.duration ? { duration: options.duration } : {}), ...(options.live ? { is_live: true, live_status: 'is_live' } : {})
  };
}

/** Checks what the extension sent, one stream at a time; a bad one is dropped, never repaired. */
export function readStreams(input: unknown, page: string, options: { allowPrivate: boolean; header: (value: unknown) => string | undefined }): PageStream[] {
  if (!Array.isArray(input)) return [];
  const streams: PageStream[] = [];
  for (const raw of input.slice(0, 40)) {
    try {
      const kind: StreamKind = ['hls', 'dash', 'file', 'page', 'maybe'].includes(raw?.kind) ? raw.kind : 'file';
      const made = typeof raw?.url === 'string' && /^(?:blob:|mk-list:)/.test(raw.url) && raw.url.length < 400;
      const url = made ? raw.url as string : validateUrl(raw?.url);
      if (!made && !options.allowPrivate && isPrivateTarget(url)) continue;
      const list = kind === 'hls' || kind === 'dash' ? readPageList(raw.text, url, options) ?? undefined : undefined;
      if (made && !list) continue;
      // '' says that the browser sent none. Where nobody said anything: what a browser would send; a list that the page made has no server.
      const referer = raw.referer === '' ? undefined : options.header(raw.referer) || (made ? `${new URL(page).origin}/` : refererFor(page, url));
      const from = made && typeof raw.page === 'string' && raw.page.length <= 8192 && web(raw.page) && (options.allowPrivate || !isPrivateTarget(raw.page)) ? options.header(raw.page) : undefined;
      const origin = typeof raw.origin === 'string' && /^https?:\/\/[^/\s]+$/.test(raw.origin) ? raw.origin : undefined;
      streams.push({ url, kind, referer, ...(from ? { page: from } : {}), ...(origin ? { origin } : {}), ...(typeof raw.track === 'string' ? { track: raw.track.slice(0, 200) } : {}), ...(raw.fed === true ? { fed: true } : {}), ...(Number.isInteger(raw.frame) ? { frame: raw.frame } : {}), ...(raw.before === true ? { before: true } : {}), ...(raw.unsure === true ? { unsure: true } : {}), ...(list ? { list } : {}) });
    } catch { /* Dropped. */ }
  }
  return streams;
}

export function readPlayers(input: unknown): PagePlayer[] {
  if (!Array.isArray(input)) return [];
  return input.slice(0, 8).map(raw => ({ src: typeof raw?.src === 'string' && web(raw.src) ? raw.src.slice(0, 8192) : '', duration: Number(raw?.duration) > 0 ? Number(raw.duration) : undefined, live: raw?.live === true, ...(Number.isInteger(raw?.frame) ? { frame: raw.frame } : {}), ...(raw?.over === true ? { over: true } : {}) }));
}

