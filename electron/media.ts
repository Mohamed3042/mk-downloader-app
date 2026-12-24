import path from 'node:path';
import { text, ENGINE_TEXT, ENGINE_TEXT_AR } from './engine-text';
import { isPrivateHost } from './sniff-rules';
import type { BridgeCode, Media, Format, Job } from '../src/types';

/** An error whose code the browser bridge reports as is. */
export class CodedError extends Error { constructor(readonly code: BridgeCode, message: string) { super(message); } }

export function validateUrl(input: unknown): string {
  if (typeof input !== 'string' || input.length > 8192) throw new Error(text('link-invalid'));
  let url: URL;
  try { url = new URL(input.trim()); } catch { throw new Error(text('link-invalid')); }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error(text('link-login-details'));
  return url.href;
}

/** A thumbnail is shown by the window, so it must be a public http(s) link of sane length. Anything else is dropped. */
export function safeThumbnail(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 2048) return undefined;
  try { const url = validateUrl(value); return url.length <= 2048 && !isPrivateTarget(url) ? url : undefined; } catch { return undefined; }
}

/** A codec is known only when it is present and not "none": a format with vcodec "none" and no acodec has still to be probed. */
export function hasKnownCodec(formats: any[]): boolean {
  const known = (c: unknown) => typeof c === 'string' && c !== '' && c !== 'none';
  return formats.some(f => known(f?.acodec) || known(f?.vcodec));
}

/** Streaming services that protect everything with DRM. When yt-dlp cannot read a link on one of them, the answer is DRM, not "no video found". */
const DRM_HOSTS = ['anghami.com', 'shahid.mbc.net', 'netflix.com', 'disneyplus.com', 'primevideo.com', 'music.apple.com', 'tv.apple.com', 'tidal.com', 'osnplus.com', 'starzplay.com', 'watchit.com', 'max.com', 'hulu.com'];
export function isDrmHost(input: string): boolean {
  let host: string;
  try { host = (input.includes('://') ? new URL(input).hostname : input).toLowerCase().replace(/\.$/, ''); } catch { return false; }
  return DRM_HOSTS.some(site => host === site || host.endsWith('.' + site));
}
/** A failed read or check of a DRM service's link, said as DRM. Anything yt-dlp could read never gets here. */
export function drmFailure(error: unknown, url: string): unknown {
  if (!isDrmHost(url) || (error instanceof CodedError && error.code === 'protected')) return error;
  const text0 = String(error);
  if (/cancel|app is closing|checks are busy/i.test(text0)) return error;
  return Object.assign(new CodedError('protected', text('error-drm')), { detail: (error as { detail?: string })?.detail ?? errorDetail(error) });
}

const GENERIC_KEY = /^generic$|html5/i;
export interface Picked { entry: any; /** 1-based place in the playlist, or 1. */ index: number; /** The link this item downloads from. */ url: string; /** True when the download must select the item with --playlist-items. */ indexed: boolean; }
const PAGE_LIST_LIMIT = 20;
const SOCIAL = /twitter|instagram|reddit|facebook/i;

/** Decides the playlist question before anything is probed: which entries are kept and what each one downloads from. Throws for a real playlist. */
export function pickEntries(raw: any, url: string): Picked[] {
  if (raw.live_status === 'is_upcoming') throw new Error(text('stream-not-started'));
  const own = (entry: any, fallback: string) => entry.webpage_url || fallback;
  // The number --playlist-items selects: yt-dlp's own playlist_index, else the place in the list before missing entries are dropped.
  const positioned = (list: any[]) => list.map((entry, i) => ({ entry, index: Number.isInteger(entry?.playlist_index) && entry.playlist_index > 0 ? entry.playlist_index as number : i + 1 })).filter(p => p.entry);
  if (raw._type !== 'playlist') {
    if (!raw.entries) return [{ entry: raw, index: 1, url: validateUrl(own(raw, url)), indexed: false }];
    return positioned(raw.entries).map(({ entry, index }) => ({ entry, index, url: validateUrl(url), indexed: true }));
  }
  const all = positioned(raw.entries || []);
  const entries: any[] = all.map(p => p.entry);
  const key = String(raw.extractor_key || raw.extractor || '');
  if (GENERIC_KEY.test(key)) {
    const pageUrl = String(raw.webpage_url || url);
    const seen = new Set<string>();
    const picked: Picked[] = [];
    entries.forEach((entry, i) => {
      if (picked.length >= PAGE_LIST_LIMIT) return;
      const formats: any[] = entry.formats || [];
      const media = String(entry.url || formats.find(f => f?.url)?.url || '');
      const page = typeof entry.webpage_url === 'string' && entry.webpage_url !== pageUrl && entry.webpage_url !== url ? entry.webpage_url : '';
      const keys = [media, page, entry.id === undefined ? '' : `id:${entry.id}`].filter(Boolean);
      if (keys.some(k => seen.has(k))) return;
      let target: string, indexed = false;
      try {
        if (page && !GENERIC_KEY.test(String(entry.extractor_key || ''))) target = validateUrl(page);
        else if (entry._type === 'url' && /^https?:/i.test(media)) target = validateUrl(media);
        else { target = validateUrl(url); indexed = true; }
        if (isPrivateTarget(target) && !isPrivateTarget(url)) return;
        if (media && /^https?:/i.test(media) && isPrivateTarget(media) && !isPrivateTarget(url)) return;
      } catch { return; }
      keys.forEach(k => seen.add(k));
      picked.push({ entry, index: all[i].index, url: target, indexed });
    });
    if (!picked.length) throw new CodedError('failed', text('media-not-found'));
    return picked;
  }
  if (!SOCIAL.test(String(raw.extractor || '')) && !SOCIAL.test(key) && entries.length !== 1) throw Object.assign(new CodedError('unsupported', text('playlist-not-included')), { playlist: true });
  if (!entries.length) throw new CodedError('failed', text('media-not-found'));
  return all.map(({ entry, index }) => ({ entry, index, url: validateUrl(url), indexed: true }));
}

export function normalizeMedia(raw: any, url: string): Media[] {
  const upcoming = text('stream-not-started');
  const picks = pickEntries(raw, url);
  if (!picks.length) throw new CodedError('failed', text('media-not-found'));
  const items: Media[] = [];
  const errors: unknown[] = [];
  for (const { entry, index, url: target, indexed } of picks) {
    try {
      if (entry.live_status === 'is_upcoming') throw new Error(upcoming);
      if (entry.mkError) throw entry.mkError;
      const isLive = Boolean(entry.is_live || entry.live_status === 'is_live');
      const all: any[] = entry.formats || [entry];
      // An entry the site flags as DRM as a whole (Vimeo's own player on its marketing page) is left out; its siblings stay.
      const drmEntry = entry._has_drm === true;
      const formats = drmEntry ? [] : all.filter((f: any) => !f.has_drm);
      const heights: number[] = [...new Set<number>(formats.filter((f: any) => f.vcodec !== 'none' && Number(f.height) > 0).map(shortSide))].sort((a, b) => b - a);
      // Some sites name the codec of one format only (Internet Archive: the mp3): a format with a height has a picture.
      const hasVideo = formats.some((f: any) => f.vcodec ? f.vcodec !== 'none' : Number(f.height) > 0);
      // The sound of a list often comes without its codec's name; that it has no picture is said.
      const hasAudio = formats.some((f: any) => f.acodec ? f.acodec !== 'none' : f.vcodec === 'none' && /^m3u8/.test(String(f.protocol)));
      // A live HLS playlist often lists no codecs, and an entry the read did not get to probe has none either. Both are shown as unknown.
      const unknown = formats.length > 0 && !hasVideo && !hasAudio && (isLive || entry.mkUnprobed === true);
      if (!hasVideo && !hasAudio && !unknown) {
        if (drmEntry || all.some((f: any) => f.has_drm)) throw new CodedError('protected', text('error-drm'));
        throw new CodedError('failed', text('media-not-found'));
      }
      items.push({ id: String(entry.id), url: target, title: String(entry.title || 'Untitled media'), thumbnail: safeThumbnail(entry.thumbnail), duration: Number(entry.duration) || undefined, site: String(entry.extractor_key || raw.extractor_key || new URL(url).hostname), heights, sizes: mediaSizes(formats), hasAudio: hasAudio || unknown, hasVideo: hasVideo || unknown, isLive, ...(hasOddMergePart(formats) ? { unsafeExt: true } : {}), ...(indexed ? { playlistIndex: index } : {}) });
    } catch (error) { errors.push(error); }
  }
  // DRM is the answer only when every item is DRM: otherwise the first real reason a readable item failed.
  if (!items.length) throw errors.find(e => !(e instanceof CodedError && e.code === 'protected')) ?? errors[0];
  return items;
}

/** yt-dlp 2026.12.06's own list (_UnsafeExtensionError.ALLOWED_EXTENSIONS in yt_dlp/utils/_utils.py, MEDIA_EXTENSIONS expanded). Only a name off this list trips its guard. */
const YTDLP_ALLOWED_EXT: ReadonlySet<string> = new Set([
  'description', 'json', 'meta', 'orig', 'part', 'temp', 'uncut', 'unknown_video', 'ytdl',
  '3g2', '3gp', 'f4v', 'mk3d', 'divx', 'mpg', 'ogv', 'm4v', 'wmv', 'avi', 'flv', 'mkv', 'mov', 'mp4', 'webm',
  'asx', 'ismv', 'm2t', 'm2ts', 'm2v', 'm4s', 'mng', 'mp2v', 'mp4v', 'mpe', 'mpeg', 'mpeg1', 'mpeg2', 'mpeg4', 'mxf', 'ogm', 'qt', 'rm', 'swf', 'ts', 'vid', 'vob', 'vp9',
  'aac', 'ape', 'asf', 'f4a', 'f4b', 'm4b', 'm4r', 'oga', 'ogx', 'spx', 'vorbis', 'wma', 'weba', 'aiff', 'alac', 'flac', 'm4a', 'mka', 'mp3', 'ogg', 'opus', 'wav',
  '3ga', 'ac3', 'adts', 'aif', 'au', 'dts', 'isma', 'it', 'mid', 'mod', 'mpga', 'mp1', 'mp2', 'mp4a', 'mpa', 'ra', 'shn', 'xm',
  'jpg', 'png', 'webp', 'avif', 'bmp', 'gif', 'heic', 'ico', 'image', 'jfif', 'jng', 'jpe', 'jpeg', 'jxl', 'svg', 'tif', 'tiff', 'wbmp',
  'srt', 'vtt', 'ass', 'lrc', 'dfxp', 'fs', 'ismt', 'json3', 'sami', 'scc', 'srv1', 'srv2', 'srv3', 'ssa', 'tt', 'ttml', 'xml',
  'f4f', 'f4m', 'm3u8', 'smil', 'mpd', 'mhtml', 'ism', 'm3u', 'sbv',
]);
/** The same test yt-dlp's sanitize_extension makes: no path separator, and the last dotted part ("bin" reads as unknown_video) is on its list. */
export function ytdlpRefusesExt(ext: string): boolean {
  if (/[\\/]/.test(ext)) return true;
  const last = ext.slice(ext.lastIndexOf('.') + 1);
  return last !== 'bin' && !YTDLP_ALLOWED_EXT.has(last.toLowerCase());
}
/**
 * A plain http(s) format that carries only video or only sound can be a merge part (bv*+ba). yt-dlp names a part with prepend_extension,
 * which its unusual-extension guard never checks (only the final merged name is), so a page-chosen extension (.exe, .lnk) would be written
 * as is. Such an item goes the safe way (safeInfo) from the start. A format with both codecs is a final name the guard does check.
 */
function hasOddMergePart(formats: any[]): boolean {
  const plain = (f: any) => f.protocol === undefined || f.protocol === 'http' || f.protocol === 'https';
  return formats.some(f => f && typeof f.url === 'string' && plain(f) && (f.vcodec === 'none') !== (f.acodec === 'none') && typeof f.ext === 'string' && f.ext !== '' && ytdlpRefusesExt(f.ext));
}
const HEADER_NAME = /^[A-Za-z][A-Za-z0-9-]{0,39}$/;
const FORBIDDEN_HEADERS = /^(?:cookie2?|authorization|proxy-authorization|host|content-length)$/i;
const KEPT_FORMAT_KEYS = ['format_id', 'vcodec', 'acodec', 'width', 'height', 'fps', 'tbr', 'vbr', 'abr', 'asr', 'filesize', 'filesize_approx', 'dynamic_range', 'resolution'];
function cleanHeaders(value: any, allowCookies: boolean): Record<string, string> {
  const headers: Record<string, string> = {};
  if (!value || typeof value !== 'object') return headers;
  for (const [name, v] of Object.entries(value)) {
    if (!HEADER_NAME.test(name) || typeof v !== 'string' || v.length > 2000 || /[\r\n\u0000]/.test(v)) continue;
    if (/^cookie$/i.test(name) ? !allowCookies : FORBIDDEN_HEADERS.test(name)) continue;
    headers[name] = v;
  }
  return headers;
}
/**
 * The info for a download whose extension yt-dlp refuses, rebuilt from a whitelist: every extension is one our code picks (mp4 for video,
 * m4a for sound only), every address must be a public http(s) one, and nothing else the page said (file names, post steps) is carried over.
 * yt-dlp's own extension guard stays on; it only ever sees names we wrote.
 * Known limit (engine-wide, same on normal downloads): only each address's host is checked, not redirect hops nor the hosts of HLS/DASH segments, so a public address that redirects (or a playlist that points) to a LAN device is still fetched.
 */
export function safeInfo(raw: any, options: { allowPrivate: boolean; allowCookies: boolean }): any {
  const entry = Array.isArray(raw?.entries) ? raw.entries.find(Boolean) : raw;
  const source: any[] = Array.isArray(entry?.formats) && entry.formats.length ? entry.formats : entry ? [entry] : [];
  const formats: any[] = [];
  let refused = false;
  for (const f of source) {
    if (!f || typeof f.url !== 'string' || f.has_drm) continue;
    if (f.protocol !== undefined && f.protocol !== 'http' && f.protocol !== 'https') continue;
    let url: string;
    try { url = validateUrl(f.url); } catch { continue; }
    if (!/^https?:/i.test(url)) continue;
    if (!options.allowPrivate && isPrivateTarget(url)) { refused = true; continue; }
    const audioOnly = f.vcodec === 'none';
    const out: any = { url, ext: audioOnly ? 'm4a' : 'mp4', protocol: new URL(url).protocol === 'http:' ? 'http' : 'https', http_headers: cleanHeaders(f.http_headers, options.allowCookies) };
    for (const key of KEPT_FORMAT_KEYS) if (typeof f[key] === 'string' || typeof f[key] === 'number') out[key] = f[key];
    out.format_id = String(out.format_id ?? formats.length).replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 40) || String(formats.length);
    formats.push(out);
  }
  if (!formats.length) throw new CodedError('failed', refused ? text('private-not-downloaded') : text('error-odd-file'));
  const hasVideo = formats.some(f => f.vcodec !== 'none');
  const duration = Number(entry.duration);
  return {
    _type: 'video', id: String(entry.id ?? 'media').slice(0, 200), title: String(entry.title || 'Untitled media').slice(0, 300),
    // No webpage_url or original_url: when a download from this file fails, yt-dlp would re-read the page, trip its extension guard and hide the real cause.
    extractor: 'generic', extractor_key: 'Generic',
    ext: hasVideo ? 'mp4' : 'm4a', formats, http_headers: cleanHeaders(entry.http_headers, options.allowCookies),
    ...(duration > 0 ? { duration } : {}), ...(safeThumbnail(entry.thumbnail) ? { thumbnail: safeThumbnail(entry.thumbnail) } : {}),
  };
}

/**
 * FFmpeg 6.1's single-picture demuxers (ffprobe -formats): every "*_pipe" picture reader (bmp, dds, dpx, exr, j2k, jpeg, jpegls, pam, pbm,
 * pcx, pgm, pgmyuv, pictor, png, ppm, psd, qdraw, sgi, sunrast, svg, tiff, webp, xpm, ...) plus these. A file one of them reads is a picture.
 */
const IMAGE_FORMATS = new Set(['image2', 'image2pipe', 'apng', 'gif', 'ico', 'alias_pix', 'brender_pix']);
const isPictureFormat = (name: string) => name.endsWith('_pipe') || IMAGE_FORMATS.has(name);
/** Text read as a picture: FFmpeg's tty demuxer takes any .txt, .nfo or .asc file as "video" (codec ansi); bin, xbin, adf and idf are its text-art kin. */
const TEXT_FORMATS = new Set(['tty', 'bin', 'xbin', 'adf', 'idf']);
const TEXT_CODECS = new Set(['ansi', 'bintext', 'xbin', 'idf']);
/** Reads an ffprobe answer for a link yt-dlp gave no codecs for. A picture, a file with no usable duration or no streams is not media: the coded not-media error. */
/** Picture formats that can move: an animated GIF, APNG or WebP is a video, a still of the same format is not. */
const MOVING_PICTURES = new Set(['gif', 'apng', 'webp_pipe']);
const frameCount = (streams: any[]) => Math.max(0, ...streams.filter(s => s.codec_type === 'video').map(s => Math.max(Number(s.nb_frames) || 0, Number(s.nb_read_frames) || 0)));
const probeDuration = (probe: any, streams: any[]) => Math.max(0, ...[Number(probe?.format?.duration), ...streams.map(s => Number(s.duration))].filter(d => d > 0));
/** True when a moving-picture format gave neither a frame count nor a real duration, so a second read that counts frames is needed to tell a still from an animation. */
export function needsFrameCount(probe: any): boolean {
  const streams: any[] = Array.isArray(probe?.streams) ? probe.streams : [];
  const names = String(probe?.format?.format_name || '').split(',').map(s => s.trim());
  return names.some(n => MOVING_PICTURES.has(n)) && frameCount(streams) <= 1 && probeDuration(probe, streams) < 0.5;
}
export function probeVerdict(probe: any, options: { live?: boolean; knownDuration?: number }): { video?: any; audio?: any; duration: number } {
  const notMedia = () => new CodedError('not-media', text('not-media'));
  const streams: any[] = Array.isArray(probe?.streams) ? probe.streams : [];
  const names = String(probe?.format?.format_name || '').split(',').map(s => s.trim());
  const frames = frameCount(streams);
  const found = probeDuration(probe, streams);
  if (names.some(n => TEXT_FORMATS.has(n)) || streams.some(s => TEXT_CODECS.has(s.codec_name))) throw notMedia();
  const moving = names.some(isPictureFormat);
  if (moving) {
    // A picture is media only when it really moves: more than one frame, or half a second or more.
    if (!(names.some(n => MOVING_PICTURES.has(n)) && (frames > 1 || found >= 0.5))) throw notMedia();
  }
  // A transport stream that holds nothing but its tables lists streams of size 0 and rate 0: when every stream is like that, or the probe
  // found no duration, only streams with real codec parameters count. Otherwise a known codec counts even when ffprobe's read window
  // ended before its parameters (a TS that starts mid-GOP, audio that starts late): it is still a video, or still has sound.
  const isVideo = (s: any) => s.codec_type === 'video' && !s.disposition?.attached_pic;
  const isAudio = (s: any) => s.codec_type === 'audio';
  const real = (s: any) => isVideo(s) ? Number(s.width) > 0 && Number(s.height) > 0 : isAudio(s) && Number(s.sample_rate) > 0;
  const strict = !(found > 0) || !streams.some(s => (isVideo(s) || isAudio(s)) && real(s));
  const counts = (s: any) => real(s) || (!strict && typeof s.codec_name === 'string' && s.codec_name !== '' && s.codec_name !== 'none' && s.codec_name !== 'unknown');
  let video = streams.find(s => isVideo(s) && counts(s));
  const audio = streams.find(s => isAudio(s) && counts(s));
  const known = Number(options.knownDuration) >= 0.5;
  // With no duration, a video stream that reports a single frame is one picture, not a video.
  if (video && !(found > 0) && !known && video.nb_frames !== undefined && Number.isFinite(Number(video.nb_frames)) && Number(video.nb_frames) <= 1) video = undefined;
  if (!video && !audio) throw notMedia();
  const duration = found;
  // No duration and no size is common for real finite files: ffprobe (4.0.2 and 6.1.1) gives neither for WAV, Ogg, MediaRecorder WebM, TS
  // or MP3 a server sends chunked. Those are kept as unknown length. Refused only with a positive sign of an endless stream: icy-* tags
  // (ffprobe copies an Icecast server's headers there) or a camera's mpjpeg feed. Known gap: MP3/AAC radio is never probed (yt-dlp names
  // its codec from the content type), so it never reaches this check.
  const endless = Object.keys(probe?.format?.tags ?? {}).some(key => /^icy-/i.test(key)) || names.includes('mpjpeg');
  if (!(duration > 0) && !known && !moving && !options.live && !(Number(probe?.format?.size) > 0) && endless) throw notMedia();
  const usable = duration >= 0.5 ? duration : known ? Number(options.knownDuration) : moving ? Math.max(0.5, frames * 0.1) : duration;
  return { video, audio, duration: usable };
}

/** "1080p" means the shorter side, so a 1080x1920 portrait clip lists as 1080, the same way yt-dlp's res sort counts it. */
function shortSide(f: any): number {
  const height = Number(f.height), width = Number(f.width);
  return width > 0 && width < height ? width : height;
}

function mediaSizes(formats: any[]): Record<string, number> {
  const bytes = (f: any) => Number(f.filesize || f.filesize_approx) || 0;
  const audible = (f: any) => f.acodec && f.acodec !== 'none';
  const audio = Math.max(0, ...formats.filter(f => f.vcodec === 'none' && audible(f)).map(bytes));
  const sizes: Record<string, number> = {};
  for (const f of formats) {
    const height = shortSide(f);
    if (!(height > 0) || !bytes(f) || !f.vcodec || f.vcodec === 'none') continue;
    sizes[height] = Math.max(sizes[height] || 0, bytes(f) + (audible(f) ? 0 : audio));
  }
  return sizes;
}

/** By hostname only, no DNS: true for this PC, the LAN and single-label names, which a public page must not aim yt-dlp at. */
export function isPrivateTarget(input: string): boolean {
  let host: string;
  try { host = new URL(input).hostname.toLowerCase().replace(/\.$/, ''); } catch { return false; }
  if (isPrivateHost(host)) return true;
  if (host.startsWith('[')) {
    const v6 = host.slice(1, -1);
    const mapped = v6.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (mapped) { const hi = parseInt(mapped[1], 16), lo = parseInt(mapped[2], 16); return isPrivateTarget(`http://${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}/`); }
    return v6 === '::1' || v6 === '::' || /^f[cd][0-9a-f]{2}:/.test(v6) || /^fe[89ab][0-9a-f]:/.test(v6);
  }
  const ip = host.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (ip) {
    const a = Number(ip[1]), b = Number(ip[2]);
    return a === 127 || a === 10 || a === 0 || (a === 100 && b >= 64 && b <= 127) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
  }
  return !host.includes('.') || host.endsWith('.localhost') || host.endsWith('.local');
}

/** A Vimeo page is read through the public player address of the same film, with vimeo.com as the page it stands on. */
export function vimeoTarget(input: string): {url: string; referer?: string} {
  let url: URL;
  try { url = new URL(input); } catch { return { url: input }; }
  const match = /^(?:www\.)?vimeo\.com$/i.test(url.hostname) && url.pathname.match(/^\/(\d+)(?:\/([0-9a-f]+))?\/?$/i);
  if (!match) return { url: input };
  return { url: `https://player.vimeo.com/video/${match[1]}${match[2] ? `?h=${match[2]}` : ''}`, referer: 'https://vimeo.com/' };
}

/** A stitched film: of how many files each of its pieces is (a picture and a sound may stand apart). */
export interface Pieces { files: number[]; }
/** Every piece as a file of its own. The formats in the info file are called <file>-s<piece>. */
function pieceArgs(work: string, { files }: Pieces): string[] {
  return ['-f', files.map((count, piece) => Array.from({ length: count }, (_, file) => `${file}-s${piece}`).join('+')).join(','), '--output', path.join(work, 'source.%(format_id)s.%(ext)s')];
}

export function safeName(title: string): string {
  let value = title.normalize('NFC').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/g, '');
  value = Array.from(value).slice(0, 100).join('').trim();
  if (!value || /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(\.|$)/i.test(value)) value = `Media_${value || 'download'}`;
  return value;
}

/** The cap goes in the sort, not a height filter: a filter would downgrade or fail 1080x1920 portrait video. */
export function qualityArgs(format: Format, quality: number): string[] {
  if (format === 'mp3') return ['-f', 'bestaudio/best'];
  return ['-S', `${quality > 0 ? `res:${quality}` : 'res'},fps,vcodec:h264,acodec:aac`, '-f', 'bv*+ba/b'];
}

/** Scale along the shorter side of the frame, the same side `res` sorts on. Empty when no resize is needed. */
export function resizeFilter(quality: number, width: number, height: number): string {
  if (!(quality > 0) || Math.min(width, height) <= quality) return '';
  return width >= height ? `scale=-2:${quality}` : `scale=${quality}:-2`;
}

export const META_PRINT = 'before_dl:META:%(.{title,thumbnail,duration,is_live,extractor_key,manifest_url})j';
/** The public Vimeo player asks which page it stands on. */
export function playerReferer(url: string): string | undefined {
  try { return /^player\.vimeo\.com$/i.test(new URL(url).hostname) ? 'https://vimeo.com/' : undefined; } catch { return undefined; }
}
export interface DownloadContext { referer?: string; userAgent?: string; impersonate?: boolean; /** The Origin the page's own request carried. */ origin?: string; }
export function downloadArgs(base: string[], job: Job, work: string, context?: DownloadContext, infoFile?: string, pieces?: Pieces): string[] {
  const referer = context?.referer || playerReferer(job.url);
  const impersonate = Boolean(job.impersonate || context?.impersonate);
  // yt-dlp's extension guard stays on (never --compat-options allow-unsafe-ext): a page picks the format names, and with the guard off a name with a path separator escapes the work folder. The output name is fixed.
  return [...base, ...(job.playlistIndex && !infoFile ? ['--playlist-items', String(job.playlistIndex)] : []), ...headerArgs({referer, userAgent: context?.userAgent, origin: context?.origin}), ...(impersonate ? ['--impersonate', 'chrome'] : []), ...((job as any).chunked ? ['--http-chunk-size', '10M'] : []), '--continue', '--part', '--no-overwrites', '--concurrent-fragments', '4', '--abort-on-unavailable-fragments', '--newline', '--progress', '--progress-template', 'download:MK:%(progress)j', '--print', META_PRINT, '--print', 'after_move:FILE:%(filepath)s', '--no-simulate', ...(pieces ? pieceArgs(work, pieces) : [...qualityArgs(job.format, job.quality), '--output', path.join(work, 'source.%(ext)s')]), ...(infoFile ? ['--load-info-json', infoFile] : ['--', job.url])];
}
export function headerArgs(context?: {referer?: string; userAgent?: string; origin?: string}): string[] {
  return [...(context?.referer ? ['--referer', context.referer] : []), ...(context?.userAgent ? ['--user-agent', context.userAgent] : []), ...(context?.origin ? ['--add-headers', `Origin:${context.origin}`] : [])];
}

/** The read that feeds safeInfo: the same request as the download, but it only prints the info and writes no media. */
export function infoArgs(base: string[], job: Job, context?: DownloadContext): string[] {
  const referer = context?.referer || playerReferer(job.url);
  return [...base, ...(job.playlistIndex ? ['--playlist-items', String(job.playlistIndex)] : []), ...headerArgs({referer, userAgent: context?.userAgent, origin: context?.origin}), ...(job.impersonate || context?.impersonate ? ['--impersonate', 'chrome'] : []), '--skip-download', '--dump-single-json', '--', job.url];
}

/** Applies a yt-dlp META line to a job. True only when this line turned the job into a live one. */
export function applyMeta(job: Job, line: string): boolean {
  let meta: any;
  try { meta = JSON.parse(line); } catch { return false; }
  if (!meta || typeof meta !== 'object') return false;
  const generic = /^generic$/i.test(String(meta.extractor_key));
  const title = typeof meta.title === 'string' ? meta.title.trim() : '';
  // A film found on a page keeps the name the panel showed, not the one of its address.
  if (title && !(generic && (job.ref || /^(master|index|playlist|manifest)$/i.test(title)))) job.title = title.slice(0, 300);
  const thumbnail = safeThumbnail(meta.thumbnail);
  if (thumbnail) job.thumbnail = thumbnail;
  if (Number(meta.duration) > 0) job.duration = Number(meta.duration);
  // The link is the list itself, so this length is the stream's own word and not a page's.
  if (generic && Number(meta.duration) > 0 && (meta.manifest_url === job.url || /^[^?#]*\.(?:m3u8|mpd)(?:$|[?#])/i.test(job.url))) job.streamSeconds ??= Number(meta.duration);
  if (typeof meta.extractor_key === 'string' && !generic) job.site = meta.extractor_key;
  if (meta.is_live === false) job.live = false;
  if (meta.is_live !== true || job.live) return false;
  job.live = true;
  return true;
}

/** The site says that it checks for robots. That is its answer: nothing asks a second time or another way. An address, or the name that the tool makes of it, may have such a word in it. */
export function namesRobotCheck(raw: unknown): boolean {
  return /anti-?bot|\bcloudflare\b|\bdatadome\b|\bcaptcha\b/i.test(String(raw).replace(/\bhttps?:\/\/\S+/gi, '').replace(/(\[[\w:+.-]+\]) (?:\S+: |.*?: (?=Unable to download |HTTP Error ))/g, '$1 '));
}
/** A read worth one more try with browser impersonation: HTTP 403 or 406, or a 401 "Forbidden", from a site that names no robot check. */
export function needsImpersonation(raw: unknown): boolean {
  return /\bHTTP Error (?:401|403|406)\b|\b(?:403|406) (?:Forbidden|Not Acceptable)\b/i.test(String(raw)) && !namesRobotCheck(raw);
}

/** The server answered the download itself with 403. */
export function refusedWith403(raw: unknown): boolean { return /\bHTTP Error 403\b|\b403 Forbidden\b/i.test(String(raw)); }

const NO_VIDEO = /No video formats found|There is no video in this post|No video found/i;
/** Facebook and Instagram say "no video" for a reel or post they only show to signed-in people. */
const SIGNIN_NO_VIDEO = /\[(?:facebook|instagram)[^\]]*\][^\n]*(?:No video formats found|No video found)/i;
/** A named site's extractor that found nothing and asks for a report: the site changed, it is not a photo post. */
const BROKEN_EXTRACTOR = /\[(?!generic\b|reddit\b|facebook|instagram)[^\]]+\][^\n]*(?:No video formats found|There is no video in this post|No video found)[^\n]*please report this issue/i;
const REDDIT_SESSION = /\[Reddit\][^\n]*(?:authentication is required|sign.?in|log.?in|cookies)/i;

/** Sorts a raw yt-dlp failure into a bridge code before friendlyError flattens it. URLs go first: a link can contain the word "login". */
export function classifyError(raw: unknown): {code: BridgeCode; error: string} {
  if (raw instanceof CodedError) return {code: raw.code, error: raw.message};
  const impersonated = Boolean((raw as {impersonated?: boolean})?.impersonated);
  const plain = String(raw).replace(/^(Error: )+/, '').replace(/\bhttps?:\/\/\S+/gi, 'the link');
  if (/\bDRM\b/i.test(plain)) return {code: 'protected', error: text('error-drm')};
  if (/No suitable extractor|Unsupported URL|Paste individual video links/i.test(plain)) return {code: 'unsupported', error: text('error-page-unreadable')};
  if (SIGNIN_NO_VIDEO.test(plain)) return {code: 'needs-session', error: text('error-needs-signin')};
  if (BROKEN_EXTRACTOR.test(plain)) return {code: 'failed', error: text('error-site-unreadable')};
  if (NO_VIDEO.test(plain)) return {code: 'not-media', error: text('error-no-video')};
  if (REDDIT_SESSION.test(plain)) return {code: 'needs-session', error: text('error-reddit-signin')};
  if (/\b(?:sign|log) ?in\b|\bcookies\b|\bprivate\b|\bage.?restrict|\bauthentication\b|\bmembers.only\b|\bsubscribers?\b/i.test(plain)) return {code: 'needs-session', error: text('error-needs-signin')};
  return {code: 'failed', error: friendlyError(plain, {impersonated})};
}

/** yt-dlp's own signs that a site changed and the extractor is out of date. Conservative: network, sign-in and format errors are not on it. */
export function isOutdatedError(text: string): boolean {
  return /\bUnable to extract\b|\bnsig extraction failed\b|\bSignature extraction failed\b|\bFailed to extract any player response\b|\bCould not find JS function\b|\bCannot parse data\b|\bplease report this issue\b/i.test(String(text));
}
/** The signs that name the extractor as out of date. "please report this issue" alone proves nothing about the engine. */
const STRONG_OUTDATED = /\bUnable to extract\b|\bnsig extraction failed\b|\bSignature extraction failed\b|\bFailed to extract any player response\b|\bCould not find JS function\b|\bCannot parse data\b/i;

/** Strips colour codes, the Error: prefixes and every link (a link can contain "login", "private" or "403"). */
function plainText(message: string): string {
  return String(message).replace(/\x1b\[[0-9;]*m/g, '').replace(/^\s*(?:Error: )+/, '').replace(/\bhttps?:\/\/\S+/gi, 'the link').trim();
}

/** The app's own sentences, English and Arabic (Engine.guard may already have translated one): the only free text friendlyError lets through. */
const APP_SENTENCES: ReadonlySet<string> = new Set([...Object.values(ENGINE_TEXT), ...Object.values(ENGINE_TEXT_AR)]);

export interface FriendlyOptions {
  /** The failing read or download was already retried the way a browser asks. */
  impersonated?: boolean;
  /** The updater has no newer engine to offer, so no update may be promised. */
  noUpdate?: boolean;
  /** The failing address came from a page or the page reader, never from the person: a missing file there is not "check the link". */
  notTyped?: boolean;
}
export function friendlyError(message: string, options: FriendlyOptions = {}): string {
  const cleaned = plainText(message);
  // The matching text has yt-dlp's "ERROR: [extractor] id:" lead removed, so an id like a403bcdefgh cannot trigger a rule.
  const body = cleaned.replace(/^(?:ERROR:\s*)(?:\[[^\]]+\]\s*)?(?:[\w-]+:\s*)?/, '');
  const has = (re: RegExp) => re.test(body);
  if (has(/\bDRM\b/i)) return text('error-drm');
  if (has(/extracted extension \(.*?\) is unusual and will be skipped/i)) return text('error-odd-file');
  if (has(/\bENOSPC\b|No space left|not enough space/i)) return text('error-disk-full');
  if (has(/\bspawn\b.*\b(?:EPERM|EACCES|ENOENT)\b/i)) return text('error-tool-blocked');
  if (has(/\b(?:EACCES|EPERM)\b|Permission denied|Access is denied/i)) return text('error-folder-not-writable');
  if (has(/getaddrinfo|name resolution|Name or service not known|\bENOTFOUND\b|\bEAI_AGAIN\b|No address associated|Network is unreachable|\bENETUNREACH\b/i)) return text('error-offline');
  if (has(/unsupported URL|No suitable extractor/i)) return text('error-link-unsupported');
  if (SIGNIN_NO_VIDEO.test(cleaned)) return text('error-needs-signin-help');
  if (BROKEN_EXTRACTOR.test(cleaned)) return text('error-site-unreadable');
  if (has(NO_VIDEO)) return text('error-no-video');
  if (REDDIT_SESSION.test(cleaned)) return text('error-reddit-signin');
  if (has(/\b(?:sign|log) ?in\b|\bcookies\b|\bprivate\b|\bage.restricted\b|\bauthentication\b|\bmembers.only\b/i)) return text('error-needs-signin-help');
  if (has(/IP address is blocked|geo.?restrict|not available (?:in|from) your (?:country|location)/i)) return text('error-blocked-region');
  if (has(/\bHTTP Error 429\b|\b429 Too Many\b|\brate.?limit|\btoo many requests\b/i)) return text('error-rate-limited');
  if (has(/\bHTTP Error 50[0234]\b|\bServer returned (?:50[0234]|5XX)\b/i)) return text('error-server-unavailable');
  if (has(/\bHTTP Error (?:401|403|406)\b|\bServer returned 40[01]\b|\b403 Forbidden\b|\b406 Not Acceptable\b|\bForbidden\b|\bnot a bot\b/i) || namesRobotCheck(body)) return options.impersonated ? text('error-site-refused') : text('error-site-blocked');
  if (has(/\bHTTP Error (?:404|410)\b|\b404 Not Found\b/i)) return options.notTyped ? text('error-download-failed') : text('error-not-found');
  if (has(STRONG_OUTDATED)) return options.noUpdate ? text('error-site-unreadable') : text('error-engine-outdated');
  if (isOutdatedError(body)) return text('error-site-unreadable');
  if (has(/Requested format is not available/i)) return text('error-format-unavailable');
  if (has(/\bremoved\b|\bnot available\b|\bunavailable\b|\bdoes not exist\b/i)) return text('error-media-unavailable');
  if (has(/\b(?:timed out|timeout|network|connection)\b|\bECONN\w*\b|IncompleteRead|RemoteDisconnected|bytes read/i)) return text('error-connection-failed');
  if (has(/^(?:ffmpeg|ffprobe) exited with code|Invalid data found when processing input|Conversion failed!|moov atom not found/i)) return text('error-file-unreadable');
  // Raw yt-dlp or ffmpeg text is never shown: the plain sentence is, and the raw text stays in .detail. Only one of the app's own sentences passes through.
  return APP_SENTENCES.has(body) ? body : text('error-download-failed');
}

/** The raw tool message for a row's "Details": no links' query strings, no cookie, referer or user-agent values, 2000 characters at most. */
export function errorDetail(raw: unknown): string {
  return String(raw).replace(/\x1b\[[0-9;]*m/g, '').replace(/^\s*(?:Error: )+/, '')
    .replace(/\bhttps?:\/\/[^\s"'<>]+/gi, url => url.replace(/[?#].*$/, ''))
    .replace(/(--(?:cookies|referer|user-agent)(?:=|\s+))\S+/gi, '$1[hidden]')
    .replace(/\b(Cookie|Referer|User-Agent|Set-Cookie)\b\s*[:=]\s*[^\r\n]*/gi, '$1: [hidden]')
    .trim().slice(-2000);
}
