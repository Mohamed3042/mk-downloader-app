/* The page reader's rules, with no Electron in this file: what counts as media, what is an ad, which
   hosts are off limits, how finds are ranked and how a rendered page's markup is read. The window code
   in page-sniff.ts calls these; the tests call them directly. The ad and segment rules mirror
   extension/lib/detect.js so the extension and the app agree. */

import { getDomain } from 'tldts';

export type CandidateKind = 'media' | 'page';
export interface Candidate { url: string; referer: string; kind: CandidateKind; seq: number; /** The page itself declares this as its video (og:video, VideoObject). */ declared?: boolean }

export const MAX_STREAMS = 8;
/** The longest address the reader works with. A page can set its own address (history.replaceState) up to Chromium's 2 MB: anything
 *  longer than this is never used as a base, a requester or a referer, and never parsed or matched. */
export const MAX_URL = 8192;
/** Finds kept per read; past it only declared finds and one embed get in, up to the hard ceiling. */
export const MAX_FINDS = 300;
export const MAX_FINDS_HARD = 320;
const MIN_FILE_BYTES = 150 * 1024;

function parse(url: string): URL | null {
  try { return new URL(url); } catch { return null; }
}

function hostIs(host: string, domain: string) { return host === domain || host.endsWith(`.${domain}`); }

// ---- private and local hosts ----------------------------------------------------------------------------

function ipv4Private(parts: number[]): boolean {
  const [a, b] = parts;
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224; // 224+: multicast and reserved
}

export function isPrivateHost(host: string): boolean {
  let name = String(host || '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (!name) return true;
  if (name.includes(':')) {
    const mapped = /^::ffff:(.+)$/.exec(name);
    if (mapped) {
      const dotted = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(mapped[1]);
      if (dotted) return ipv4Private(dotted.slice(1).map(Number));
      const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(mapped[1]);
      if (hex) { const high = parseInt(hex[1], 16), low = parseInt(hex[2], 16); return ipv4Private([high >> 8, high & 255, low >> 8, low & 255]); }
      return true;
    }
    if (name.startsWith('::')) return true; // ::, ::1 and the old IPv4-compatible ::a.b.c.d
    const nat64 = /^64:ff9b::([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(name);
    if (nat64) { const high = parseInt(nat64[1], 16), low = parseInt(nat64[2], 16); return ipv4Private([high >> 8, high & 255, low >> 8, low & 255]); }
    if (name.startsWith('64:ff9b:1:')) return true; // NAT64 for local use
    const sixToFour = /^2002:([0-9a-f]{1,4}):([0-9a-f]{0,4})/.exec(name);
    if (sixToFour) { const high = parseInt(sixToFour[1], 16), low = parseInt(sixToFour[2] || '0', 16); return ipv4Private([high >> 8, high & 255, low >> 8, low & 255]); }
    const first = parseInt(name.split(':')[0] || '0', 16);
    return (first >= 0xfc00 && first <= 0xfdff) || (first >= 0xfe80 && first <= 0xfeff) || first >= 0xff00;
  }
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(name);
  if (v4) return ipv4Private(v4.slice(1).map(Number));
  if (!name.includes('.')) return true; // a single label (localhost, intranet, a router's name) is never the public web
  return ['localhost', 'local', 'localdomain', 'lan', 'home', 'internal', 'home.arpa', 'intranet', 'corp', 'private', 'fritz.box'].some(suffix => hostIs(name, suffix));
}

export interface VerdictOptions { type?: string; allowOrigins?: string[] }

/** One verdict per request: only http(s) pages and sub-requests to public hosts. `allowOrigins` is how a test
 *  script reaches its own loopback fixtures; production never passes it. */
export function requestVerdict(url: string, options: VerdictOptions = {}): { allow: boolean; reason?: string } {
  const parsed = parse(url);
  if (!parsed) return { allow: false, reason: 'bad-url' };
  const type = options.type || 'other';
  const frame = type === 'mainFrame' || type === 'subFrame';
  switch (parsed.protocol) {
    case 'http:': case 'https:': case 'ws:': case 'wss:':
      if (options.allowOrigins?.includes(parsed.origin)) return { allow: true };
      return isPrivateHost(parsed.hostname) ? { allow: false, reason: 'private-host' } : { allow: true };
    case 'data:': case 'blob:':
      return frame ? { allow: false, reason: 'scheme' } : { allow: true };
    default:
      return { allow: false, reason: 'scheme' };
  }
}

/** What a DNS answer means for a request. Only a clean answer with at least one address and none private is public: a failed,
 *  timed-out or empty lookup is "unknown" and is refused, because Chromium would otherwise do its own lookup and could get a
 *  different (private) answer. */
export function dnsVerdict(result: { endpoints?: { address: string }[] } | undefined): 'public' | 'private' | 'unknown' {
  const endpoints = result?.endpoints;
  if (!Array.isArray(endpoints) || !endpoints.length) return 'unknown';
  return endpoints.some(endpoint => isPrivateHost(endpoint.address)) ? 'private' : 'public';
}

export function sameOrigin(a: string, b: string): boolean {
  const first = parse(a), second = parse(b);
  return Boolean(first && second && first.origin !== 'null' && first.origin === second.origin);
}

/** The Referer a found stream may carry, from the page (or frame) it was found on: never the fragment; another origin gets only
 *  the page's origin + "/"; an http stream found on an https page gets none (undefined). */
export function refererFor(pageUrl: string, mediaUrl: string): string | undefined {
  if (typeof pageUrl !== 'string' || typeof mediaUrl !== 'string' || pageUrl.length > MAX_URL || mediaUrl.length > MAX_URL) return undefined;
  const page = parse(pageUrl), media = parse(mediaUrl);
  if (!page || !/^https?:$/.test(page.protocol)) return undefined;
  if (page.protocol === 'https:' && media?.protocol === 'http:') return undefined;
  if (!media || page.origin !== media.origin) return `${page.origin}/`;
  page.hash = '';
  return page.href;
}

/** The longest Referer + format address + user agent ffprobe is given. The bundled ffprobe (FFmpeg 6.1.1, the older 4.0.2 had
 *  4 KB) builds each request in 8 KB and, past that, refuses it ("overlong headers"). A first request fits up to about 8,000
 *  characters of the three, but later requests of the same read carry more (a seek re-sends the cookies the server set, a redirect
 *  can point to a longer address, playlist parts have their own addresses), so about half of that is kept free
 *  (tests/probe-request.test.ts runs the real ffprobe against a server that does all of that). */
export const PROBE_REQUEST_BUDGET = 4000;

/** The Referer ffprobe sends when it reads a format. A plain file on the read address's own origin gets the read's referer without
 *  its fragment: yt-dlp has just sent it there and the download sends it again, so a server that asks for the page it stands on gets the right one
 *  (the page origin alone when that would not fit the budget). Anything else (another origin, a playlist whose parts can sit on
 *  other hosts) gets what refererFor allows, cut to the page origin when it would not fit. */
export function probeReferer(referer: string | undefined, formatUrl: string, readUrl: string, plainFile: boolean, userAgent = ''): string | undefined {
  if (typeof referer !== 'string' || !referer || typeof formatUrl !== 'string') return undefined;
  const fits = (value: string) => value.length + formatUrl.length + (typeof userAgent === 'string' ? userAgent.length : 0) <= PROBE_REQUEST_BUDGET;
  if (plainFile && referer.length <= MAX_URL && sameOrigin(formatUrl, readUrl)) {
    const page = parse(referer);
    if (page && /^https?:$/.test(page.protocol)) { page.hash = ''; return fits(page.href) ? page.href : `${page.origin}/`; }
  }
  const ruled = refererFor(referer, formatUrl);
  if (!ruled || fits(ruled)) return ruled;
  const origin = parse(ruled)?.origin;
  return origin && origin !== 'null' ? `${origin}/` : undefined;
}

/** Same site for the saved sign-in: the same host name, or the same registrable domain by the Public Suffix List, its private
 *  section included (attacker.herokuapp.com and victim.herokuapp.com are two sites, so are two *.github.io or *.cloudfront.net hosts).
 *  An address or a name with no registrable domain matches only itself. */
export function sameSite(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length > MAX_URL || b.length > MAX_URL) return false;
  const first = parse(a)?.hostname.toLowerCase().replace(/\.$/, ''), second = parse(b)?.hostname.toLowerCase().replace(/\.$/, '');
  if (!first || !second) return false;
  if (first === second) return true;
  const domain = (host: string) => (host.includes(':') || host.startsWith('[') || /^[\d.]+$/.test(host) ? null : getDomain(host, { allowPrivateDomains: true }));
  const one = domain(first), two = domain(second);
  return Boolean(one && two && one === two);
}

/** The live address of the page being read, when it is usable as a base or requester: http(s) and at most MAX_URL long. Else the typed one. */
export function liveBase(live: unknown, typed: string): string {
  return typeof live === 'string' && live.length <= MAX_URL && /^https?:/i.test(live) ? live : typed;
}

/** Whether a connection's reported address may be judged as the site's own. For a proxied request Chromium reports the proxy's
 *  address, so only a request that went DIRECT is judged; one with no proxy answer yet is judged too (fail closed). */
export function connectedPrivate(ip: string | undefined, proxyAnswer: string | undefined): boolean {
  if (!ip) return false;
  if (proxyAnswer !== undefined && proxyAnswer.trim().toUpperCase() !== 'DIRECT') return false;
  return isPrivateHost(ip);
}

/** Whether a webRequest event belongs to the run: a request this run allowed, from its own window (or from no window at all). */
export function runOwnsEvent(details: { id: number; webContentsId?: number }, allowed: Set<number>, contentsId: number): boolean {
  return allowed.has(details.id) && (details.webContentsId === undefined || details.webContentsId === contentsId);
}

export type LookupAll = (host: string) => Promise<{ address: string }[]>;

/** Whether yt-dlp or ffprobe may be pointed at a found address. They resolve names themselves, outside the reader's window, so
 *  the name is resolved here too: 'public' only for http(s) whose host is not a private literal (the WHATWG parser has already
 *  turned decimal, octal and hex IPv4 forms into dotted ones) and whose every address is public. A lookup that fails, times out
 *  or returns nothing is 'unknown'; non-http(s) and private hosts are 'refused'. */
export async function toolTargetVerdict(url: string, lookup: LookupAll, timeoutMs = 5000): Promise<'public' | 'refused' | 'unknown'> {
  const parsed = parse(url);
  if (!parsed || !/^https?:$/.test(parsed.protocol) || parsed.username || parsed.password) return 'refused';
  const host = parsed.hostname;
  if (isPrivateHost(host)) return 'refused';
  if (host.startsWith('[') || /^\d+\.\d+\.\d+\.\d+$/.test(host)) return 'public';
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const answers = await Promise.race([lookup(host), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timed out')), timeoutMs); })]);
    if (!Array.isArray(answers) || !answers.length) return 'unknown';
    return answers.some(answer => typeof answer?.address !== 'string' || isPrivateHost(answer.address)) ? 'refused' : 'public';
  } catch { return 'unknown'; }
  finally { clearTimeout(timer); }
}

// ---- ads, segments and media responses -------------------------------------------------------------------

export const AD_HOSTS = [
  'doubleclick.net', 'googlesyndication.com', 'googleadservices.com', 'imasdk.googleapis.com', 'adservice.google.com',
  'gvt1.com', '2mdn.net', 'amazon-adsystem.com', 'moatads.com', 'adnxs.com', 'fwmrm.net', 'springserve.com', 'spotxchange.com',
  'spotx.tv', 'teads.tv', 'taboola.com', 'outbrain.com', 'pubmatic.com', 'rubiconproject.com', 'criteo.com',
  'adsrvr.org', 'innovid.com', 'serving-sys.com', 'flashtalking.com', 'adform.net', 'smartadserver.com',
  'tremorhub.com', 'advertising.com', 'yieldmo.com'
];
const AD_PATH = /(?:^|[/_.-])(?:ads?|adserver|adunit|preroll|midroll|postroll|vast|vpaid|ima3|(?:dclk|web)_video_ads)(?:[/_.-]|$)/i;

/** Only the host: for the page or frame that makes a request, whose own path ("/news/ad-week") says nothing about it. */
export function isAdHost(url: string): boolean {
  const parsed = parse(url);
  const host = parsed?.hostname.toLowerCase() ?? '';
  return AD_HOSTS.some(domain => hostIs(host, domain));
}

export function isAdUrl(url: string): boolean {
  const parsed = parse(url);
  return Boolean(parsed) && (isAdHost(url) || AD_PATH.test(parsed!.pathname));
}

const AD_MEDIA_PATH = /(?:^|\/)ads\/|(?:dclk|web)_video_ads|(?:^|[/_.-])(?:preroll|midroll|postroll|vpaid|ima3)(?:[/_.-]|$)/i;
const AD_FOLDER = /(?:^|\/)(?:ads?|adserver|adunit|vast)\//i;

/** An address that only sounds like an advert (vast-desert.mp4, ad-hoc-lecture.m3u8). It is kept, and any other find comes before it. */
export function isDoubtful(url: string): boolean {
  const path = parse(url)?.pathname ?? '';
  return isAdUrl(url) && !isAdHost(url) && !AD_MEDIA_PATH.test(path) && !AD_FOLDER.test(path);
}

const MANIFEST_EXTENSIONS = ['m3u8', 'mpd'];
const MEDIA_EXTENSIONS = ['mp4', 'm4v', 'webm', 'mov', 'mkv', 'ogv', 'mp3', 'm4a', 'ogg', 'oga', 'opus', 'flac', 'wav', 'aac'];
const FILE_EXT = new RegExp(`\\.(${MEDIA_EXTENSIONS.join('|')})$`, 'i');
const ANY_MEDIA_EXT = new RegExp(`\\.(${[...MANIFEST_EXTENSIONS, ...MEDIA_EXTENSIONS].join('|')})$`, 'i');
const SEGMENT_EXT = /\.(ts|m4s|m4f|cmfv|cmfa|mp2t)$/i;
const SEGMENT_NAME = /(?:^|[/_-])(?:seg|segment|frag|fragment|chunk|init)[-_.]?[^/]*\.(?:mp4|m4a|m4v|webm)$/i;
// A page picks its own addresses: nothing longer than this reaches a regex (a real path is far shorter; signed URLs carry their tokens in the query).
const MAX_PATH = 2048;
function tooLong(url: string, parsed: URL | null): boolean { return url.length > MAX_URL || !parsed || parsed.pathname.length > MAX_PATH; }
const SEGMENT_MIME = /^(?:video\/mp2t|video\/iso\.segment|audio\/iso\.segment)$/;
const HLS_MIME = /^(?:application\/(?:vnd\.apple\.mpegurl|x-mpegurl)|audio\/(?:x-)?mpegurl)$/;
const DASH_MIME = /^application\/dash\+xml$/;
const NOT_MEDIA_MIME = /^(?:text\/html|text\/css|image\/|font\/|application\/json|application\/javascript|text\/javascript)/;
const SKIPPED_TYPES = new Set(['image', 'font', 'stylesheet', 'script', 'ping', 'cspReport', 'webSocket', 'mainFrame', 'subFrame']);

function bareMime(mime: unknown) { return String(mime || '').split(';')[0].trim().toLowerCase(); }

export function headerValue(headers: Record<string, string | string[]> | undefined, name: string): string | undefined {
  for (const [key, value] of Object.entries(headers || {})) {
    if (key.toLowerCase() === name.toLowerCase()) return Array.isArray(value) ? value[0] : value;
  }
  return undefined;
}

/** Full size of a response: the Content-Range total wins over Content-Length, because players fetch in ranges. */
export function responseBytes(headers: Record<string, string | string[]> | undefined): number | undefined {
  const total = /\/(\d+)\s*$/.exec(headerValue(headers, 'content-range') || '');
  if (total) return Number(total[1]);
  const length = Number(headerValue(headers, 'content-length'));
  return headerValue(headers, 'content-length') !== undefined && Number.isFinite(length) ? length : undefined;
}

export interface ResponseInfo { url: string; type?: string; mime?: string; bytes?: number; status?: number }

/** 'hls', 'dash' or 'file' for a response worth offering; null for segments, ads, web assets and failures. */
export function classifyResponse({ url, type, mime, bytes, status }: ResponseInfo): 'hls' | 'dash' | 'file' | null {
  if (typeof url !== 'string' || url.length > MAX_URL) return null;
  const parsed = parse(url);
  if (!parsed || tooLong(url, parsed) || !/^https?:$/.test(parsed.protocol)) return null;
  if (status !== undefined && (status < 200 || status > 299)) return null;
  if (type && SKIPPED_TYPES.has(type)) return null;
  if (isAdUrl(url) && !isDoubtful(url)) return null;
  const clean = bareMime(mime);
  const path = parsed.pathname.toLowerCase();
  if (SEGMENT_MIME.test(clean) || SEGMENT_EXT.test(path) || path.includes('videoplayback')) return null;
  if (NOT_MEDIA_MIME.test(clean)) return null;
  if (HLS_MIME.test(clean) || path.endsWith('.m3u8')) return 'hls';
  if (DASH_MIME.test(clean) || path.endsWith('.mpd')) return 'dash';
  if (SEGMENT_NAME.test(path.slice(path.lastIndexOf('/')))) return null;
  if (!/^(?:video|audio)\//.test(clean) && !FILE_EXT.test(path)) return null;
  if (typeof bytes === 'number' && Number.isFinite(bytes)) return bytes >= MIN_FILE_BYTES ? 'file' : null;
  return type === 'media' ? 'file' : null;
}

// ---- embedded players -----------------------------------------------------------------------------------

const ID = /^[\w-]{6,}$/;

/** An iframe's URL to the page a downloader can read. The CDN URLs these players use are signed, so only the player page is useful. */
export function embedPage(url: string): { url: string; site: string } | null {
  const parsed = parse(url);
  if (!parsed || !/^https?:$/.test(parsed.protocol) || isPrivateHost(parsed.hostname) || isAdUrl(url)) return null;
  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  const parts = parsed.pathname.split('/').filter(Boolean);
  const query = parsed.searchParams;
  const keep = (site: string) => ({ url: parsed.href, site });
  if (hostIs(host, 'youtube.com') || hostIs(host, 'youtube-nocookie.com')) {
    if (parts[0] !== 'embed' || !ID.test(parts[1] || '') || parts[1] === 'videoseries') return null;
    if (query.get('controls') === '0' && query.get('loop') === '1' && query.get('mute') === '1') return null;
    return { url: `https://www.youtube.com/watch?v=${parts[1]}`, site: 'YouTube' };
  }
  if (host === 'player.vimeo.com') {
    if (query.get('background') === '1') return null;
    return parts[0] === 'video' && /^\d+$/.test(parts[1] || '') ? keep('Vimeo') : null;
  }
  if (host === 'dailymotion.com' || host === 'geo.dailymotion.com') {
    const id = parts[0] === 'embed' && parts[1] === 'video' ? parts[2] : parts[0] === 'player' ? query.get('video') : null;
    return id && /^\w+$/.test(id) ? { url: `https://www.dailymotion.com/video/${id}`, site: 'Dailymotion' } : null;
  }
  if (host === 'players.brightcove.net') return /^\d+$/.test(parts[0] || '') && parts[2] === 'index.html' && /^\d+$/.test(query.get('videoId') || '') ? keep('Brightcove') : null;
  if (host === 'facebook.com' || host === 'web.facebook.com') {
    if (parts[0] !== 'plugins' || parts[1] !== 'video.php') return null;
    const target = parse(query.get('href') || '');
    return target && /^https?:$/.test(target.protocol) && hostIs(target.hostname.toLowerCase(), 'facebook.com') ? { url: target.href, site: 'Facebook' } : null;
  }
  if (host === 'cdn.jwplayer.com') return (parts[0] === 'players' || parts[0] === 'previews') && parts[1] ? keep('JW Player') : null;
  if (host === 'streamable.com') return parts[0] === 'e' && /^\w+$/.test(parts[1] || '') ? { url: `https://streamable.com/${parts[1]}`, site: 'Streamable' } : null;
  if (host === 'rumble.com') return parts[0] === 'embed' && /^v\w+$/.test(parts[1] || '') ? keep('Rumble') : null;
  if (host === 'tiktok.com') {
    const id = (parts[0] === 'embed' && parts[1] === 'v2') || (parts[0] === 'player' && parts[1] === 'v1') ? parts[2] : parts[0] === 'embed' ? parts[1] : '';
    return /^\d{8,}$/.test(id || '') ? { url: `https://www.tiktok.com/embed/${id}`, site: 'TikTok' } : null;
  }
  return null;
}

/** An embed address embedPage rebuilt from a video ID alone (YouTube, TikTok, Dailymotion, Streamable): nothing in it but the ID
 *  was chosen by the page, so it may keep the saved sign-in. Page-chosen addresses (Facebook's href, Vimeo, Brightcove, ...) may not. */
export function idRebuiltEmbed(url: string): boolean {
  return typeof url === 'string' && url.length <= 200 && (/^https:\/\/www\.youtube\.com\/watch\?v=[\w-]{6,}$/.test(url) || /^https:\/\/www\.tiktok\.com\/embed\/\d{8,}$/.test(url) ||
    /^https:\/\/www\.dailymotion\.com\/video\/\w+$/.test(url) || /^https:\/\/streamable\.com\/\w+$/.test(url));
}

// ---- ranking --------------------------------------------------------------------------------------------

/** A numbered or sized rendition of a stream, not the master playlist that lists them all. */
export function isVariantPlaylist(url: string): boolean {
  const parsed = parse(url);
  if (!parsed || tooLong(url, parsed) || !/\.m3u8$/i.test(parsed.pathname)) return false;
  const path = parsed.pathname.toLowerCase();
  const file = path.split('/').pop() || '';
  // The leftmost keyword gives the longest name after it, so its digits include every later keyword's.
  const named = /(?:^|[/_-])(?:chunklist|media|index|playlist|video|stream)[_-](\w+)\.m3u8$/.exec(path);
  return Boolean(named && /\d/.test(named[1])) ||
    /(?:^|[/_-])\d{3,4}p?(?:[/_.-]|$)/.test(path.replace(file, '')) && /^(?:index|playlist|prog_index|stream|chunklist)\.m3u8$/.test(file) ||
    /[_-]\d{3,4}p\.m3u8$/.test(path) || /\/\d{3,4}x\d{3,4}\//.test(path);
}

function stripHash(url: string) { return url.split('#')[0]; }

/** Candidates minus the ones whose URL (fragment ignored) is in `urls`: the page's decorative loops. */
export function dropUrls(list: Candidate[], urls: Set<string>): Candidate[] {
  return list.filter(item => !urls.has(stripHash(item.url)));
}

/** Best first: what the page declares, then masters and full files, then variants, then embeds; deduped; at most MAX_STREAMS, with room kept for an embed. */
export function rankCandidates(list: Candidate[]): Candidate[] {
  const seen = new Set<string>();
  const unique = [...list].filter(item => typeof item.url === 'string' && !tooLong(item.url, parse(item.url))).sort((a, b) => a.seq - b.seq).filter(item => {
    const key = stripHash(item.url);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const tiers = new Map(unique.map(item => [item, (isDoubtful(item.url) ? 4 : 0) + (item.declared ? 0 : 2) + (isVariantPlaylist(item.url) ? 1 : 0)])); // once each, not per comparison
  const media = unique.filter(item => item.kind === 'media').sort((a, b) => tiers.get(a)! - tiers.get(b)! || a.seq - b.seq);
  const pages = unique.filter(item => item.kind === 'page');
  const room = MAX_STREAMS - Math.min(pages.length, 1);
  return [...media.slice(0, room), ...pages].slice(0, MAX_STREAMS);
}

// ---- the rendered page's markup ---------------------------------------------------------------------------

const ENTITIES: Record<string, string> = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' };
function decodeEntities(text: string) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === '#') { const code = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1)); return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : whole; }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

// Every scan below is linear in the page size: the page is hostile and its markup arrives in the main process, so no regex
// may rescan from each of many starts (a `[^>]*` or lazy `[\s\S]*?` with no end is quadratic).
const MAX_TAG = 4096;
const MAX_JSON_LD = 1_000_000;
const MAX_TAG_VALUES = 2000;
const MAX_JSON_LD_VALUES = 2000;

function attributes(tag: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const match of tag.slice(0, MAX_TAG).matchAll(/([\w:-]{1,64})\s{0,64}=\s{0,64}(?:"([^"]{0,2048})"|'([^']{0,2048})'|([^\s"'>]{1,2048}))/g)) result[match[1].toLowerCase()] = decodeEntities(match[2] ?? match[3] ?? match[4] ?? '');
  return result;
}

/** Calls `visit` for each start tag whose name is in `names`, with the tag text and the index just after its `>`. One pass. */
function forEachTag(text: string, names: Set<string>, visit: (tag: string, name: string, after: number) => void) {
  let from = 0;
  let gt = -1;
  while (from < text.length) {
    const lt = text.indexOf('<', from);
    if (lt < 0) return;
    if (gt < lt) { gt = text.indexOf('>', lt); if (gt < 0) return; }
    from = lt + 1;
    let end = lt + 1;
    while (end < text.length && end - lt <= 12 && /[a-z0-9]/i.test(text[end])) end++;
    const name = text.slice(lt + 1, end).toLowerCase();
    if (!names.has(name) || gt - lt > MAX_TAG) continue;
    visit(text.slice(lt, gt + 1), name, gt + 1);
    from = gt + 1; // a '<' inside a tag just read starts no tag of its own: each byte is read by attributes() once at most
  }
}

/** A page-given address resolved against `base`: http(s), public and no ad. Nothing longer than MAX_URL is parsed or matched: not the
 *  value, not the base for a relative value, not the result. */
function resolveTarget(value: unknown, base: string): URL | null {
  if (typeof value !== 'string' || value.length > MAX_URL) return null;
  const raw = value.trim();
  if (!raw) return null;
  let parsed = parse(raw);
  if (!parsed && typeof base === 'string' && base.length <= MAX_URL) { try { parsed = new URL(raw, base); } catch { parsed = null; } }
  if (!parsed || parsed.href.length > MAX_URL || !/^https?:$/.test(parsed.protocol) || isPrivateHost(parsed.hostname) || (isAdUrl(parsed.href) && !isDoubtful(parsed.href))) return null;
  return parsed;
}

export interface Found { url: string; kind: CandidateKind; declared?: boolean }

const OG_MEDIA = new Set(['og:video', 'og:video:url', 'og:video:secure_url', 'og:audio', 'og:audio:url', 'og:audio:secure_url', 'twitter:player:stream']);

function walkJsonLd(node: unknown, add: (value: unknown, declared: boolean) => void, depth = 0, budget = { left: 2000 }) {
  if (!node || typeof node !== 'object' || depth > 8 || budget.left-- <= 0) return;
  if (Array.isArray(node)) { for (const item of node) walkJsonLd(item, add, depth + 1, budget); return; }
  const record = node as Record<string, unknown>;
  const type = ([] as unknown[]).concat(record['@type'] ?? []).map(String);
  if (type.includes('VideoObject') || type.includes('AudioObject')) {
    for (const value of ([] as unknown[]).concat(record.contentUrl ?? [])) add(value, true);
    for (const value of ([] as unknown[]).concat(record.embedUrl ?? [])) add(value, false);
  }
  for (const value of Object.values(record)) if (value && typeof value === 'object') walkJsonLd(value, add, depth + 1, budget);
}

/** What a rendered page declares about its video: JSON-LD VideoObject, og:video, twitter:player:stream, video and source
 *  elements, known player iframes and a Brightcove embed written into a script. Relative URLs are resolved against `base`. */
export function extractFromHtml(html: string, base: string): Found[] {
  const found: Found[] = [];
  const byUrl = new Map<string, Found>();
  // Past MAX_FINDS only what the page declares and one embed still get in, up to MAX_FINDS_HARD.
  let pastCapEmbed = false;
  const full = () => found.length >= MAX_FINDS;
  const push = (url: string, kind: CandidateKind, declared = false) => {
    const existing = byUrl.get(url);
    if (existing) { if (declared) existing.declared = true; return; }
    if (found.length >= MAX_FINDS_HARD) return;
    if (full() && !declared) { if (kind !== 'page' || pastCapEmbed) return; pastCapEmbed = true; }
    const item: Found = declared ? { url, kind, declared: true } : { url, kind };
    byUrl.set(url, item);
    found.push(item);
  };
  // A work budget: a hostile page can list hundreds of thousands of addresses, and each costs URL parses and regexes in the main
  // process. A raw value already read in the same role costs a set lookup only; at most MAX_TAG_VALUES markup values and
  // MAX_JSON_LD_VALUES JSON-LD values are resolved per page.
  let tagLeft = MAX_TAG_VALUES, ldLeft = MAX_JSON_LD_VALUES;
  const seenRaw = new Set<string>();
  const resolve = (value: unknown, role: string, fromLd = false): URL | null => {
    if (typeof value !== 'string' || value.length > MAX_URL) return null;
    const key = `${role}|${value}`;
    if (seenRaw.has(key) || (fromLd ? ldLeft : tagLeft) <= 0) return null;
    if (fromLd) ldLeft--; else tagLeft--;
    seenRaw.add(key);
    return resolveTarget(value, base);
  };
  const embedFrom = (resolved: URL | null) => { const page = resolved && embedPage(resolved.href); if (page) push(page.url, 'page'); };
  const embedsDone = () => full() && pastCapEmbed;
  const text = String(html || '');
  const closeScript = /<\/script/gi;
  // The next '</script' after the last JSON-LD start, searched again only once past it; after one unclosed script none is read.
  // Tags inside a JSON-LD body already read are not read again, so every byte is searched and parsed once.
  let close = -1, readUntil = -1, unclosed = false;
  forEachTag(text, new Set(['meta', 'script', 'iframe', 'embed', 'video', 'audio', 'source']), (tag, name, after) => {
    if (name === 'meta') {
      if (tagLeft <= 0) return;
      const attrs = attributes(tag);
      const key = (attrs.property || attrs.name || '').toLowerCase();
      if (OG_MEDIA.has(key)) {
        const resolved = resolve(attrs.content, 'og');
        if (resolved && ANY_MEDIA_EXT.test(resolved.pathname)) push(resolved.href, 'media', true);
        else embedFrom(resolved);
      } else if (key === 'twitter:player' && !embedsDone()) embedFrom(resolve(attrs.content, 'embed'));
    } else if (name === 'script') {
      if (unclosed || after <= readUntil || ldLeft <= 0 || !/^application\/ld\+json$/i.test((attributes(tag).type || '').trim())) return;
      if (close < after) {
        closeScript.lastIndex = after;
        const found = closeScript.exec(text);
        if (!found) { unclosed = true; return; }
        close = found.index;
      }
      readUntil = close;
      if (close - after > MAX_JSON_LD) return;
      let data: unknown;
      try { data = JSON.parse(text.slice(after, close)); } catch { return; }
      walkJsonLd(data, (value, declared) => {
        if (!declared && embedsDone()) return;
        const resolved = resolve(value, declared ? 'ld-declared' : 'ld', true);
        if (!resolved) return;
        if (declared || ANY_MEDIA_EXT.test(resolved.pathname)) push(resolved.href, 'media', declared); else embedFrom(resolved);
      });
    } else if (name === 'iframe' || name === 'embed') { if (tagLeft > 0 && !embedsDone()) embedFrom(resolve(attributes(tag).src, 'embed')); }
    else if (tagLeft > 0 && !full()) {
      const resolved = resolve(attributes(tag).src, 'media');
      if (resolved && ANY_MEDIA_EXT.test(resolved.pathname)) push(resolved.href, 'media');
    }
  });
  for (const match of text.matchAll(/https?:(?:\\?\/){2}players\.brightcove\.net[^"'\s<>]{0,2048}/gi)) {
    if (tagLeft <= 0 || embedsDone()) break;
    embedFrom(resolve(decodeEntities(match[0].replace(/\\\//g, '/')), 'embed'));
  }
  return found;
}

// ---- the window's identity --------------------------------------------------------------------------------

/** A current desktop Chrome user agent: the browser part of the app is Chrome. */
export function chromeUserAgent(platform: string, chromeVersion: string): string {
  const major = String(chromeVersion || '134').split('.')[0];
  const system = platform === 'darwin' ? 'Macintosh; Intel Mac OS X 10_15_7' : platform === 'win32' ? 'Windows NT 10.0; Win64; x64' : 'X11; Linux x86_64';
  return `Mozilla/5.0 (${system}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}
