/* MK Downloader detection core. Pure functions shared by the service worker, the content
   script and the node tests. No chrome.* and no DOM in this file. */
(function (root) {
  'use strict';

  const MIN_FILE_BYTES = 1024 * 1024;
  const SMALL_FILE_BYTES = 64 * 1024;
  const MIN_ELEMENT_WIDTH = 200;
  const MIN_VIDEO_HEIGHT = 100;
  const MIN_DURATION_SECONDS = 3;

  /* Hosts with their own player. They qualify only through pageRule, because their
     pages are full of preview videos that are not what the person came to save. */
  const MANAGED = [
    ['youtube.com', 'YouTube'], ['youtube-nocookie.com', 'YouTube'], ['youtu.be', 'YouTube'],
    ['twitch.tv', 'Twitch'], ['tiktok.com', 'TikTok'], ['x.com', 'X'], ['twitter.com', 'X'],
    ['instagram.com', 'Instagram'], ['facebook.com', 'Facebook'], ['fb.watch', 'Facebook'],
    ['reddit.com', 'Reddit'], ['redd.it', 'Reddit'], ['vimeo.com', 'Vimeo'],
    ['dailymotion.com', 'Dailymotion'], ['dai.ly', 'Dailymotion']
  ];

  const PATH_IDENTITY = new Set(['Twitch', 'TikTok', 'X', 'Instagram', 'Reddit', 'Vimeo', 'Dailymotion']);

  const TWITCH_RESERVED = new Set([
    'directory', 'downloads', 'drops', 'friends', 'inventory', 'jobs', 'login', 'messages', 'moderator',
    'p', 'popout', 'prime', 'privacy', 'search', 'settings', 'signup', 'store', 'subscriptions', 'turbo',
    'u', 'videos', 'wallet', 'clips', 'following', 'broadcast', 'embed'
  ]);

  const AD_HOSTS = [
    'doubleclick.net', 'gvt1.com', '2mdn.net', 'googlesyndication.com', 'googleadservices.com', 'imasdk.googleapis.com',
    'adservice.google.com', 'amazon-adsystem.com', 'moatads.com', 'adnxs.com', 'fwmrm.net',
    'springserve.com', 'spotxchange.com', 'spotx.tv', 'teads.tv', 'taboola.com', 'outbrain.com',
    'pubmatic.com', 'rubiconproject.com', 'criteo.com', 'adsrvr.org', 'innovid.com', 'serving-sys.com',
    'flashtalking.com', 'adform.net', 'smartadserver.com', 'tremorhub.com', 'advertising.com', 'yieldmo.com'
  ];
  const AD_MEDIA_PATH = /(?:^|\/)ads\/|(?:dclk|web)_video_ads|(?:^|[/_.-])(?:preroll|midroll|postroll|vpaid|ima3)(?:[/_.-]|$)/i;
  const AD_PATH = /(?:^|[/_.-])(?:ads?|adserver|adunit|preroll|midroll|postroll|vast|vpaid|ima3|(?:dclk|web)_video_ads)(?:[/_.-]|$)/i;

  /* A folder of its own for adverts, against a word inside a longer name (vast-desert, ad-hoc-lecture). */
  const AD_FOLDER = /(?:^|\/)(?:ads?|adserver|adunit|vast)\//i;
  /* Adverts are short. A longer film under an advert's address is the page's own (car and house listings live under /ads/). */
  const LONGEST_AD_SECONDS = 60;
  const MIN_LOOSE_AUDIO_SECONDS = 15;

  /* One list of what counts as a media URL: the classifier, the sniffer's request filter and the
     right-click menu's link filter all read these two arrays. */
  const MANIFEST_EXTENSIONS = ['m3u8', 'mpd'];
  const MEDIA_EXTENSIONS = ['mp4', 'm4v', 'webm', 'mov', 'mkv', 'ogv', 'mp3', 'm4a', 'ogg', 'oga', 'opus', 'flac', 'wav', 'aac'];
  const FILE_EXT = new RegExp(`\\.(${MEDIA_EXTENSIONS.join('|')})$`, 'i');
  const SNIFF_URL = new RegExp(`\\.(?:${[...MANIFEST_EXTENSIONS, ...MEDIA_EXTENSIONS].join('|')})`, 'i');
  const SNIFF_QUIET_TYPES = new Set(['xmlhttprequest', 'object', 'other']);
  const SEGMENT_EXT = /\.(ts|m4s|m4f|cmfv|cmfa|mp2t)$/i;
  const SEGMENT_NAME = /(?:^|[/_-])(?:seg|segment|frag|fragment|chunk|init)[-_.]?\d*[^/]*\.(?:mp4|m4a|m4v|webm)$/i;
  const SEGMENT_MIME = /^(?:video\/mp2t|video\/iso\.segment|audio\/iso\.segment)$/;
  const HLS_MIME = /^(?:application\/(?:vnd\.apple\.mpegurl|x-mpegurl)|audio\/(?:x-)?mpegurl)$/;
  const DASH_MIME = /^application\/dash\+xml$/;
  const NOT_MEDIA_MIME = /^(?:text\/html|text\/css|image\/|font\/|application\/json|application\/javascript|text\/javascript)/;
  const TYPES_TO_SKIP = new Set(['image', 'font', 'stylesheet', 'script', 'ping', 'beacon', 'csp_report', 'websocket']);

  function parse(url) {
    try { return new URL(url); } catch { return null; }
  }

  function hostIs(host, domain) {
    return host === domain || host.endsWith('.' + domain);
  }

  function managedSite(url) {
    const parsed = parse(url);
    if (!parsed) return null;
    const host = parsed.hostname.toLowerCase();
    const hit = MANAGED.find(([domain]) => hostIs(host, domain));
    return hit ? hit[1] : null;
  }

  function isAdUrl(url) {
    const parsed = parse(url);
    if (!parsed || !/^https?:$/.test(parsed.protocol)) return false;
    const host = parsed.hostname.toLowerCase();
    return AD_HOSTS.some((domain) => hostIs(host, domain)) || AD_PATH.test(parsed.pathname);
  }

  function isAdHost(url) {
    const parsed = parse(url);
    return Boolean(parsed) && AD_HOSTS.some((domain) => hostIs(parsed.hostname.toLowerCase(), domain));
  }

  /* For a page's own <video>/<audio> src: ad hosts and unmistakable delivery markers only, never the bare
     words "ad" or "vast", which are also real file names (ad-hoc-lecture-trailer.mp4, vast-desert.mp4). */
  function isAdMedia(src) {
    const parsed = parse(src);
    if (!parsed || !/^https?:$/.test(parsed.protocol)) return false;
    const host = parsed.hostname.toLowerCase();
    return AD_HOSTS.some((domain) => hostIs(host, domain)) || AD_MEDIA_PATH.test(parsed.pathname);
  }

  /* An address that only sounds like an advert. It is kept, but any other find on the page comes before it. */
  function isDoubtful(url) {
    return isAdUrl(url) && !isAdMedia(url) && !AD_FOLDER.test(parse(url).pathname);
  }

  function bareMime(mime) {
    return String(mime || '').split(';')[0].trim().toLowerCase();
  }

  /* Returns 'hls', 'dash', 'file' or null. `bytes` is the full size of the file. */
  function classifyRequest({ url, type, mime, bytes } = {}) {
    const parsed = parse(url);
    if (!parsed || !/^https?:$/.test(parsed.protocol)) return null;
    if (type && TYPES_TO_SKIP.has(type)) return null;
    if (isAdUrl(url) && !isDoubtful(url)) return null;
    const cleanMime = bareMime(mime);
    const path = parsed.pathname.toLowerCase();
    if (SEGMENT_MIME.test(cleanMime) || SEGMENT_EXT.test(path) || path.includes('videoplayback')) return null;
    if (NOT_MEDIA_MIME.test(cleanMime)) return null;
    if (HLS_MIME.test(cleanMime) || path.endsWith('.m3u8')) return 'hls';
    if (DASH_MIME.test(cleanMime) || path.endsWith('.mpd')) return 'dash';
    if (SEGMENT_NAME.test(path)) return null;
    if (!/^(?:video|audio)\//.test(cleanMime) && !FILE_EXT.test(path)) return null;
    if (typeof bytes === 'number' && Number.isFinite(bytes)) return bytes >= MIN_FILE_BYTES ? 'file' : null;
    return type === 'media' ? 'file' : null;
  }

  /* From a page's own request: its referer, its Origin, and the pass it added itself (an Authorization or X- header). */
  const PASS_HEADER = /^(?:authorization|x-(?!client-data$|chrome-|requested-with$|forwarded|real-ip)[\w-]{1,40})$/i;
  function requestHeaders(headers) {
    const about = {};
    for (const { name, value } of headers || []) {
      const key = String(name).toLowerCase();
      if (typeof value !== 'string' || !value || value.length > 4096) continue;
      if (key === 'referer') about.referer = value;
      else if (key === 'sec-fetch-site' && value !== 'cross-site') about.near = true;
      else if (key === 'origin' && /^https?:/.test(value)) about.origin = value;
      else if (PASS_HEADER.test(key) && Object.keys(about.sent || {}).length < 8) about.sent = { ...about.sent, [key]: value };
    }
    return Object.keys(about).length ? about : null;
  }

  /* The Referer that a browser sends by its own rule from a page for an address: all of the page's (but its #) to its own server, no more than the
     server's name to another, nothing from https to http. A list that the page made has no server: its parts may be anywhere. */
  function refererFor(page, url) {
    const from = parse(page), to = parse(url);
    if (!from || !/^https?:$/.test(from.protocol)) return '';
    if (from.protocol === 'https:' && to?.protocol === 'http:') return '';
    return /^https?:$/.test(to?.protocol || '') && to.origin === from.origin ? from.href.split('#')[0] : `${from.origin}/`;
  }

  /* What the app may say for a stream: what the browser was seen to send, also when that was nothing; else by the browser's rule, from the frame
     that knows of the stream or the page. Nothing for a page that asks not to be named (`bare`). '' stands for none. */
  function refererOf(stream, page) {
    if (stream.refererSeen) return stream.referer || '';
    return stream.bare ? '' : refererFor(stream.referer || page, stream.url);
  }

  /* Are two pages surely of one owner: the same host, or one below the other? */
  function sameHouse(a, b) {
    const [one, other] = [a, b].map((url) => (parse(url)?.hostname || '').replace(/^www\./, ''));
    return Boolean(one && other) && (one === other || one.endsWith(`.${other}`) || other.endsWith(`.${one}`));
  }

  /* A small answer with no telling type or name: it may be a list, and only its words can say so. */
  function isUnnamedText({ url, mime, bytes } = {}) {
    const parsed = parse(url);
    if (!parsed || isAdUrl(url) || (bytes !== undefined && bytes > 2 * MIN_FILE_BYTES)) return false;
    if (/\.(?:js|mjs|css|json|wasm|png|jpe?g|webp|gif|svg|woff2?|vtt|srt|ts|m4s|mp4|m4a|key|bin)$/i.test(parsed.pathname)) return false;
    return /^(?:|text\/plain|text\/xml|application\/xml|application\/octet-stream|binary\/octet-stream)$/.test(bareMime(mime));
  }

  /* A small file by its name or type: a short clip, or one part of a stream. On its own it raises no button; the app looks at it
     only when a player on the page has nothing better, and takes it only when it is as long as what that player plays. */
  function isSmallFile({ url, type, mime, bytes } = {}) {
    return bytes >= SMALL_FILE_BYTES && bytes < MIN_FILE_BYTES && classifyRequest({ url, type, mime, bytes: MIN_FILE_BYTES }) === 'file';
  }

  /* Does this list play longer than an advert? Null when only the lists it names can tell. */
  function outlastsAdverts(kind, text) {
    if (kind === 'dash') {
      const time = /mediaPresentationDuration\s*=\s*["']PT(?:([\d.]+)H)?(?:([\d.]+)M)?(?:([\d.]+)S)?["']/.exec(text);
      return time ? Number(time[1] || 0) * 3600 + Number(time[2] || 0) * 60 + Number(time[3] || 0) > LONGEST_AD_SECONDS : /<(?:\w+:)?MPD\b[^>]*\btype\s*=\s*["']dynamic["']/.test(text);
    }
    if (/^#EXT-X-STREAM-INF/m.test(text)) return null;
    let seconds = 0;
    for (const match of text.matchAll(/^#EXTINF:\s*([\d.]+)/gm)) seconds += Number(match[1]) || 0;
    return seconds > LONGEST_AD_SECONDS || (seconds > 0 && !/^#EXT-X-ENDLIST/m.test(text) && !/^#EXT-X-PLAYLIST-TYPE:\s*VOD/m.test(text));
  }

  /* A stream the page ear told of, taken apart and checked: it is the page's word. */
  function heardStream(stream) {
    if (!stream || typeof stream !== 'object') return null;
    const { url, was, kind, list, referer, bare, bytes, track, fed, film } = stream;
    if (typeof url !== 'string' || url.length > 8192 || !['hls', 'dash', 'file'].includes(kind)) return null;
    if (!/^https?:/.test(url) && !(list && /^(?:blob:|mk-list:)/.test(url))) return null;
    /* An advert server also serves whole films with the adverts put into them: such a list plays longer than any advert. */
    if (/^https?:/.test(url) && isAdUrl(url) && !isDoubtful(url) && !(list && film === true)) return null;
    const text = (value, most) => (typeof value === 'string' && value.length <= most ? value : undefined);
    return {
      url, kind, was: text(was, 8192), list: text(list, 80), referer: /^https?:/.test(referer || '') ? text(referer, 8192) : undefined,
      bytes: Number.isFinite(bytes) ? bytes : undefined, track: text(track, 200), fed: fed === true || undefined, ...(bare === true ? { bare } : {}), ...(isDoubtful(url) ? { doubt: true } : {})
    };
  }

  /* webRequest match patterns for XHR, fetch and plugin requests: only URLs that name media or a
     manifest wake the worker. `media` requests are registered separately and need no pattern. */
  function sniffPatterns() {
    return [...MANIFEST_EXTENSIONS, ...MEDIA_EXTENSIONS].map((ext) => `*://*/*.${ext}*`);
  }

  /* The same rule in code, for tests and for double-checking a request the filter let through. */
  function isSniffCandidate(url, type) {
    if (type === 'media') return true;
    if (!SNIFF_QUIET_TYPES.has(type)) return false;
    const parsed = parse(url);
    return Boolean(parsed) && /^https?:$/.test(parsed.protocol) && SNIFF_URL.test(parsed.pathname + parsed.search);
  }

  /* Links worth a right-click item: media files, manifests and pages of the sites with their own player. */
  function linkMenuPatterns() {
    return [...sniffPatterns(), ...MANAGED.map(([domain]) => `*://*.${domain}/*`)];
  }

  /* Which cookies may be read, for the one request that came back needs-session. A private
     window uses a different cookie store than the one this worker reads, so it gets none. */
  function cookieScope({ incognito, pageUrl, targetUrl } = {}) {
    if (incognito) return { refuse: true, urls: [] };
    const urls = [];
    for (const url of [pageUrl, targetUrl]) {
      const parsed = parse(url);
      if (parsed && /^https?:$/.test(parsed.protocol) && !urls.includes(parsed.href)) urls.push(parsed.href);
    }
    return { refuse: false, urls };
  }

  /* Full size of a response: the Content-Range total wins over Content-Length, because
     players fetch big files in small ranges. */
  function responseBytes(headers) {
    let length = null;
    let total = null;
    for (const header of headers || []) {
      const name = String(header.name || '').toLowerCase();
      if (name === 'content-length') {
        const value = Number(header.value);
        if (Number.isFinite(value)) length = value;
      } else if (name === 'content-range') {
        const match = /\/(\d+)\s*$/.exec(String(header.value || ''));
        if (match) total = Number(match[1]);
      }
    }
    return total ?? length;
  }

  function responseMime(headers) {
    const hit = (headers || []).find((header) => String(header.name || '').toLowerCase() === 'content-type');
    return hit ? bareMime(hit.value) : '';
  }

  function segments(parsed) {
    return parsed.pathname.split('/').filter(Boolean);
  }

  function youtubeRule(parsed, host) {
    const parts = segments(parsed);
    const id = (value) => /^[\w-]{6,}$/.test(value || '') ? value : null;
    const watch = (value, kind) => ({
      site: 'YouTube', kind, canonical: `https://www.youtube.com/watch?v=${value}`,
      thumbnail: `https://i.ytimg.com/vi/${value}/hqdefault.jpg`
    });
    if (host === 'youtu.be') return id(parts[0]) ? watch(parts[0], 'watch') : null;
    if (parts[0] === 'watch') return id(parsed.searchParams.get('v')) ? watch(parsed.searchParams.get('v'), 'watch') : null;
    if (parts[0] === 'shorts' && id(parts[1])) {
      return { ...watch(parts[1], 'short'), canonical: `https://www.youtube.com/shorts/${parts[1]}` };
    }
    if (parts[0] === 'live' && id(parts[1])) return watch(parts[1], 'live');
    if ((parts[0] === 'embed' || parts[0] === 'v') && id(parts[1]) && parts[1] !== 'videoseries') {
      const query = parsed.searchParams;
      const background = query.get('controls') === '0' && query.get('loop') === '1' && query.get('mute') === '1';
      return background ? null : watch(parts[1], 'embed');
    }
    if (parts[parts.length - 1] === 'live' && (parts[0]?.startsWith('@') || parts[0] === 'channel' || parts[0] === 'c')) {
      return { site: 'YouTube', kind: 'channel', needsMedia: true };
    }
    return null;
  }

  function twitchRule(parsed, host) {
    const parts = segments(parsed);
    const query = parsed.searchParams;
    if (host === 'clips.twitch.tv') {
      if (parts[0] === 'embed') return query.get('clip') ? { site: 'Twitch', kind: 'embed' } : null;
      return parts[0] ? { site: 'Twitch', kind: 'clip' } : null;
    }
    if (host === 'player.twitch.tv') {
      return query.get('video') || query.get('channel') || query.get('clip') ? { site: 'Twitch', kind: 'embed', needsMedia: true } : null;
    }
    if (parts[0] === 'videos' && /^\d+$/.test(parts[1] || '')) return { site: 'Twitch', kind: 'vod' };
    if (parts.length >= 2 && parts[1] === 'video' && /^\d+$/.test(parts[2] || '')) return { site: 'Twitch', kind: 'vod' };
    if (parts.length === 3 && parts[1] === 'clip') return { site: 'Twitch', kind: 'clip' };
    if (parts.length === 1 && !TWITCH_RESERVED.has(parts[0].toLowerCase())) {
      return { site: 'Twitch', kind: 'channel', needsMedia: true };
    }
    return null;
  }

  function tiktokRule(parsed, host) {
    const parts = segments(parsed);
    if (host === 'vm.tiktok.com' || host === 'vt.tiktok.com') return parts[0] ? { site: 'TikTok', kind: 'short' } : null;
    if (parts[0]?.startsWith('@') && parts[1] === 'video' && /^\d+$/.test(parts[2] || '')) return { site: 'TikTok', kind: 'watch' };
    if (parts[0] === 't' && parts[1]) return { site: 'TikTok', kind: 'short' };
    if ((parts[0] === 'embed' || parts[0] === 'player') && /^\d+$/.test(parts[parts.length - 1] || '')) return { site: 'TikTok', kind: 'embed' };
    return null;
  }

  function xRule(parsed, host) {
    const parts = segments(parsed);
    if (host === 'platform.twitter.com') return parts[0]?.startsWith('embed') ? { site: 'X', kind: 'embed', needsMedia: true } : null;
    if (parts[0] === 'i' && parts[1] === 'broadcasts' && parts[2]) return { site: 'X', kind: 'live' };
    if (parts[1] === 'status' && /^\d+$/.test(parts[2] || '')) return { site: 'X', kind: 'post', needsMedia: true };
    if (parts[0] === 'i' && parts[1] === 'status' && /^\d+$/.test(parts[2] || '')) return { site: 'X', kind: 'post', needsMedia: true };
    return null;
  }

  function instagramRule(parsed) {
    const parts = segments(parsed);
    if (parts[0] === 'stories') return parts[1] && parts[2] ? { site: 'Instagram', kind: 'post', needsMedia: true } : null;
    const at = ['reel', 'reels', 'tv', 'p'].includes(parts[0]) ? 0 : 1;
    const kind = parts[at];
    if (!parts[at + 1]) return null;
    if (parts[at + 2] === 'embed') return { site: 'Instagram', kind: 'embed', needsMedia: true };
    if (kind === 'reel' || kind === 'reels' || kind === 'tv') return { site: 'Instagram', kind: 'short' };
    return kind === 'p' ? { site: 'Instagram', kind: 'post', needsMedia: true } : null;
  }

  function facebookRule(parsed, host) {
    const parts = segments(parsed);
    const query = parsed.searchParams;
    if (host === 'fb.watch') return parts[0] ? { site: 'Facebook', kind: 'short' } : null;
    if (parts[0] === 'watch' && parts[1] === 'live' && query.get('v')) return { site: 'Facebook', kind: 'live' };
    if (parts[0] === 'watch' && query.get('v')) return { site: 'Facebook', kind: 'watch' };
    if (parts[0] === 'reel' && parts[1]) return { site: 'Facebook', kind: 'short' };
    if (parts[0] === 'share' && (parts[1] === 'v' || parts[1] === 'r') && parts[2]) return { site: 'Facebook', kind: 'watch' };
    if (parts[0] === 'videos' && parts[1]) return { site: 'Facebook', kind: 'watch' };
    if (parts[1] === 'videos' && parts[2]) return { site: 'Facebook', kind: 'watch' };
    if (parts[0] === 'plugins' && parts[1] === 'video.php' && query.get('href')) return { site: 'Facebook', kind: 'embed' };
    if (parts[1] === 'posts' && parts[2]) return { site: 'Facebook', kind: 'post', needsMedia: true };
    if (parts[0] === 'share' && parts[1] === 'p' && parts[2]) return { site: 'Facebook', kind: 'post', needsMedia: true };
    if (parts[0] === 'permalink.php' || parts[0] === 'story.php') return { site: 'Facebook', kind: 'post', needsMedia: true };
    return null;
  }

  function redditRule(parsed, host) {
    const parts = segments(parsed);
    if (host === 'v.redd.it') return parts[0] ? { site: 'Reddit', kind: 'watch' } : null;
    if ((parts[0] === 'r' || parts[0] === 'user' || parts[0] === 'u') && parts[2] === 'comments' && parts[3]) {
      return { site: 'Reddit', kind: 'post', needsMedia: true };
    }
    if (parts[0] === 'r' && parts[2] === 's' && parts[3]) return { site: 'Reddit', kind: 'post', needsMedia: true };
    if (parts[0] === 'comments' && parts[1]) return { site: 'Reddit', kind: 'post', needsMedia: true };
    return null;
  }

  function vimeoRule(parsed, host) {
    const parts = segments(parsed);
    const number = (value) => /^\d+$/.test(value || '');
    if (host === 'player.vimeo.com') {
      if (parsed.searchParams.get('background') === '1') return null;
      return parts[0] === 'video' && number(parts[1]) ? { site: 'Vimeo', kind: 'embed' } : null;
    }
    if (number(parts[0])) return { site: 'Vimeo', kind: 'watch' };
    if (parts[0] === 'channels' && number(parts[2])) return { site: 'Vimeo', kind: 'watch' };
    if (parts[0] === 'groups' && parts[2] === 'videos' && number(parts[3])) return { site: 'Vimeo', kind: 'watch' };
    if ((parts[0] === 'album' || parts[0] === 'showcase') && parts[2] === 'video' && number(parts[3])) return { site: 'Vimeo', kind: 'watch' };
    return null;
  }

  /* The URL shapes that mean "one piece of media". Returns {site, kind, needsMedia?, canonical?,
     thumbnail?} or null. needsMedia: the URL alone proves nothing (a tweet may be text, a Twitch
     channel may be offline), so the page must also show a player. */
  function dailymotionRule(parsed, host) {
    const path = parsed.pathname;
    if (host === 'dai.ly') return /^\/\w+/.test(path) ? { site: 'Dailymotion', kind: 'watch' } : null;
    if (/^\/embed\/video\/\w+/.test(path)) return { site: 'Dailymotion', kind: 'embed' };
    if (/^\/video\/\w+/.test(path)) return { site: 'Dailymotion', kind: 'watch' };
    return null;
  }

  function pageRule(url) {
    const parsed = parse(url);
    if (!parsed || !/^https?:$/.test(parsed.protocol)) return null;
    const host = parsed.hostname.toLowerCase().replace(/^(www|m|mobile|web)\./, '');
    switch (managedSite(url)) {
      case 'YouTube': return youtubeRule(parsed, host);
      case 'Twitch': return twitchRule(parsed, host);
      case 'TikTok': return tiktokRule(parsed, host);
      case 'X': return xRule(parsed, host);
      case 'Instagram': return instagramRule(parsed);
      case 'Facebook': return facebookRule(parsed, host);
      case 'Reddit': return redditRule(parsed, host);
      case 'Vimeo': return vimeoRule(parsed, host);
      case 'Dailymotion': return dailymotionRule(parsed, host);
      default: return null;
    }
  }

  /* A landing-page background loop: silent, repeating, and with nothing to press. */
  function isDecorative(media) {
    return media.tag === 'video' && (media.muted || media.volume === 0) && media.loop && !media.controls;
  }

  /* Big enough, on screen and holding a source. Says nothing about whether it is worth saving. */
  function isLargeMedia(media) {
    if (!media.visible || !media.hasSource || media.width < MIN_ELEMENT_WIDTH) return false;
    return media.tag === 'audio' || media.height >= MIN_VIDEO_HEIGHT;
  }

  function hasRealContent(media) {
    if (media.readyState < 1) return true;
    if (media.tag === 'video' && !media.videoWidth) return false;
    return !(Number.isFinite(media.duration) && media.duration < MIN_DURATION_SECONDS);
  }

  /* Longer than any advert, and not from an advert server. */
  function outlastsAds(url, seconds) {
    return seconds > LONGEST_AD_SECONDS && !isAdHost(url);
  }

  /* An element's own source: an advert by its address, unless it plays longer than an advert does. */
  function isAdElement(media) {
    return isAdMedia(media.src) && !outlastsAds(media.src, media.duration);
  }

  function qualifiesElement(media) {
    return isLargeMedia(media) && !isDecorative(media) && hasRealContent(media) && !isAdElement(media);
  }

  /* A player that is not in the page at all: sound or film with a length of its own, never a click or a loop. */
  function qualifiesLoose(media) {
    if (media.loop || media.muted || isAdElement(media) || !(media.duration > 0)) return false;
    return media.duration >= (media.tag === 'audio' ? MIN_LOOSE_AUDIO_SECONDS : MIN_DURATION_SECONDS);
  }

  /* Where a player stands on the page, in round numbers, so that a report changes only when something did. */
  function standing(media, view) {
    const box = media.box;
    const live = media.duration === Infinity;
    return {
      w: Math.round((media.width || 0) / 20) * 20, h: Math.round((media.height || 0) / 20) * 20,
      len: Number.isFinite(media.duration) && media.duration > 0 ? Math.round(media.duration * 10) / 10 : 0, live,
      playing: !media.paused && !media.ended, started: !(media.at === 0), quiet: Boolean(media.muted || media.volume === 0), chosen: Boolean(media.chosen),
      seen: Boolean(box && view && box.bottom > 0 && box.right > 0 && box.top < view.height && box.left < view.width)
    };
  }

  /* An advert often plays in a player of its own, laid over the film that waits behind it: short, running, and in the
     place of a longer one that rests. `front` marks it, whatever server it comes from. The places are not reported. */
  function markFront(list) {
    const over = (a, b) => {
      const wide = Math.min(a.right, b.right) - Math.max(a.left, b.left), high = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      return wide > 0 && high > 0 && wide * high > 0.8 * Math.max((a.right - a.left) * (a.bottom - a.top), (b.right - b.left) * (b.bottom - b.top));
    };
    const under = (film, media) => film.box && film.large && !film.playing && over(film.box, media.box);
    return list.map(({ box, ...media }) => {
      if (!box || !media.large || !media.playing || media.live || !(media.len > 0 && media.len <= LONGEST_AD_SECONDS)) return media;
      const films = list.filter((other) => under(other, { ...media, box }));
      if (films.some((film) => film.live || film.len > 2 * media.len)) return { ...media, front: true };
      /* The film below has not said how long it is: the app reads it and decides. */
      return films.some((film) => !film.len && film.src) ? { ...media, over: true } : media;
    });
  }

  /* The page's players, the one the person is watching first: playing before resting, on screen before off it,
     with sound before silent, then the larger one; an advert laid over the film comes last. The app puts the matching film on top. */
  function rankMedia(elements) {
    const weight = (media) => (media.playing ? 8 : media.started ? 3 : 1) * (media.chosen ? 6 : 1) * (media.seen ? 2 : 1) * (media.quiet ? 0.6 : 1) * (media.front ? 0.001 : 1) * Math.max(1, (media.w || 0) * (media.h || 0));
    return (elements || []).filter((media) => !media.decorative && (media.large || media.qualifies))
      .map((media, index) => ({ media, index, weight: weight(media) })).sort((a, b) => b.weight - a.weight || a.index - b.index).map(({ media }) => media);
  }

  function rankPlayers(elements) {
    return rankMedia(elements).slice(0, 8).map((media) => ({ src: /^https?:/.test(media.src || '') ? media.src : '', duration: media.len || undefined, live: Boolean(media.live), frame: media.frame, ...(media.over ? { over: true } : {}) }));
  }

  function sameMedia(a, b) {
    return String(a || '').split('#')[0] === String(b || '').split('#')[0];
  }

  /* Streams worth raising the bubble for. A stream that feeds a decorative loop is not one,
     and when a page's only players are decorative, a manifest behind a blob: is theirs too. */
  function usefulStreams(streams, elements) {
    const list = streams || [];
    const all = elements || [];
    const decorative = all.filter((media) => media.decorative);
    if (!decorative.length) return list;
    const onlyDecorative = decorative.length === all.length && decorative.some((media) => String(media.src || '').startsWith('blob:'));
    return list.filter((stream) => {
      if (decorative.some((media) => sameMedia(media.src, stream.url))) return false;
      return !(onlyDecorative && (stream.kind === 'hls' || stream.kind === 'dash'));
    });
  }

  /* Should the bubble show for this tab, and how many things are on the page? */
  function decide({ url, streams, elements, embeds } = {}) {
    const media = elements || [];
    const frames = embeds || [];
    const good = media.filter((item) => item.qualifies);
    const useful = usefulStreams(streams, media);
    /* Only the lock of the film the person is watching counts: an advert's own says nothing about it. */
    const watched = rankMedia(media)[0];
    const lockedMedia = Boolean(watched && watched.protected && watched.large);
    if (managedSite(url)) {
      const rule = pageRule(url);
      if (!rule) return { show: false, count: 0, reason: 'managed page without a media URL', protected: false };
      const present = media.some((item) => item.large) || useful.length > 0;
      if (rule.needsMedia && !present) return { show: false, count: 0, reason: 'waiting for a player', protected: false };
      return { show: true, count: 1, reason: `rule:${rule.kind}`, protected: lockedMedia };
    }
    const manifests = !frames.length && useful.some((stream) => stream.kind !== 'file') ? 1 : 0;
    const sure = useful.filter((stream) => stream.kind === 'file' && !stream.doubt);
    /* A picture file and its sound file are one film. */
    const sounds = sure.filter((stream) => /^audio/.test(stream.track || '')).length;
    const files = sure.length ? Math.max(sure.length - sounds, 1) : useful.some((stream) => stream.kind === 'file') ? 1 : 0;
    const count = Math.max(good.length + frames.length, manifests + files + frames.length);
    if (lockedMedia) return { show: true, count: Math.max(count, 1), reason: 'protected', protected: true };
    if (!count) return { show: false, count: 0, reason: media.length ? 'no qualifying media' : 'nothing found', protected: false };
    return { show: true, count, reason: useful.length ? 'stream' : frames.length ? 'embed' : 'element', protected: false };
  }

  /* Identity of a page. Hash changes and tracking parameters are the same page; a hash route isn't. */
  function pageKey(url) {
    const parsed = parse(url);
    if (!parsed) return String(url || '');
    /* On these sites the path is the identity and the query is noise (Twitch adds ?range=7d after load). YouTube and Facebook keep their id in the query. */
    if (PATH_IDENTITY.has(managedSite(url))) parsed.search = '';
    for (const name of [...parsed.searchParams.keys()]) {
      if (/^(?:t|start|si|pp|feature|ab_channel|fbclid|gclid|utm_\w+)$/i.test(name)) parsed.searchParams.delete(name);
    }
    if (!/^#[/!]/.test(parsed.hash)) parsed.hash = '';
    return parsed.href;
  }

  function streamRank(stream) {
    return stream.kind === 'hls' ? 0 : stream.kind === 'dash' ? 1 : 2;
  }

  /* Manifests first in the order they were seen, because the master comes before its variants. */
  function rankStreams(streams) {
    return (streams || []).map((stream, index) => ({ stream, index })).sort((a, b) => {
      return Number(Boolean(a.stream.doubt)) - Number(Boolean(b.stream.doubt)) || streamRank(a.stream) - streamRank(b.stream) || (b.stream.bytes || 0) - (a.stream.bytes || 0) || a.index - b.index;
    }).map((entry) => entry.stream);
  }

  /* The name of a list among the lists a frame has read. A live list is one entry however often it is read again, and under
     whatever address; a finished one is known by its address, or by its words when the page made the address up. */
  function listKey(url, text) {
    const plain = String(text || '').replace(/[?][^\s"<]*/g, '');
    const made = !/^https?:/.test(url);
    const master = /#EXT-X-STREAM-INF/.test(plain);
    const moving = !master && (/#EXTM3U/.test(plain.slice(0, 40)) ? !/#EXT-X-ENDLIST/.test(plain) : /<MPD[^>]*type="dynamic"/.test(plain.slice(0, 4000)));
    if (moving) return `live ${steadyPath(url)}`;
    if (!master && !made) return url;
    let hash = plain.length;
    for (let index = 0; index < plain.length && index < 20000; index += 1) hash = (Math.imul(hash, 31) + plain.charCodeAt(index)) | 0;
    /* Words that only point beside the list are the same for every film of a site: then the whole path counts. */
    return `${made ? 'made' : steadyPath(url, /https?:\/\//.test(plain))} ${hash}`;
  }

  /* Does a value in an address tell one film from another, or does it say who asks, until when or for which bytes? The app has
     the same rule and the reasons for it (page-lists.ts, telling). `loosely`: whatever may be a pass counts as one; only for
     addresses of which something else says that they belong together. */
  const PASS_WORD = /^(?:tokens?|sig|sign|signature|signed|expir(?:es?|ed|y|ation)|exp|hmac|auth\w*|policy|nonce|credentials?|digest|hdn\w*|acl|cmcd|ip|ua|cache\w*|nocache|rand|random|rnd|cb|range|byte(?:start|end|range)|rn|rbuf|wmsauthsign)$/;
  const MAYBE_PASS = /^(?:hash|session\w*|sess|request|visitor|client|device|user\w*|play|e|ts|t|st|sid|uid|start|end|time|md5)$/;
  const NAMING = /(?:^|[_-]|[a-z])id$|^(?:v|f|m|n|q|p|file|src|url|name|path|slug|key|title)$/i;
  const MADE_UP = /^\d{10}(?:\d{3})?$|^0?\.\d{6,}$|^(?=.*\d)(?=.*[a-z])[\w.~%+/=-]{16,}$/i;
  function telling(name, value, loosely = false) {
    const words = name.replace(/([a-z\d])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z\d]+/).filter(Boolean);
    if (!words.length || /^x-(?:amz|goog)-|^_hls_|key-?pair/i.test(name) || words.some((word) => PASS_WORD.test(word))) return false;
    if (words.some((word) => MAYBE_PASS.test(word))) return !loosely && !MADE_UP.test(value);
    return !loosely || NAMING.test(name) || !MADE_UP.test(value);
  }

  /* The same live channel under another address: nothing but values that look made up differ, and the two readings have a part in common. */
  function sameChannel(a, b) {
    if (steadyPath(a.url, true, true) !== steadyPath(b.url, true, true)) return false;
    const parts = ({ text }) => (/^\s*#EXTM3U/.test(text) ? text.split(/\r?\n/).filter((line) => line && !line.startsWith('#')).map((line) => line.split('?')[0].split('/').pop())
      : /availabilityStartTime="[^"]*"/.exec(text) || []);
    const known = new Set(parts(a));
    return parts(b).some((part) => known.has(part));
  }

  /* An address without its changing parts: what in its query names no film, and long tokens in the path. A number of a film
     in plain hex, with or without dashes, is no token. */
  function steadyPath(url, tokens = true, loosely = false) {
    const parsed = parse(url);
    if (!parsed) return String(url);
    const path = parsed.pathname.split('/').map((part) => (tokens && /^[\w=~-]{24,}$/.test(part) && /\d/.test(part) && !/^[\da-f-]+$/i.test(part) ? '#' : part)).join('/');
    const named = [...parsed.searchParams].filter(([name, value]) => telling(name, value, loosely)).map(String).sort().join('&');
    return parsed.origin + path + (named && `?${named}`);
  }

  /* Can no single address stand for what the page plays? Its player takes the picture and the sound from an address each, or was given a list
     that has none. Then the app has to read the page before anything is saved, or the film would be silent, or another one. Two plain files may
     be such halves too, or two films: after a check that failed (`checked`) they no longer stand in the way. */
  function needsCheck({ pageUrl, streams, elements, checked } = {}) {
    if (pageRule(pageUrl)) return false;
    const list = usefulStreams(streams, elements);
    return list.some((stream) => stream.fed || !/^https?:/.test(stream.url)) || (!checked && list.filter((stream) => stream.kind === 'file').length > 1);
  }

  /* The item of a new check that is the film chosen in the last one; the first when nothing was listed then; none when that cannot be told.
     A list that the page made has the page for its address, and every film of a page may have its name: those count only with the same length. */
  function sameItem(items, wanted, pageUrl) {
    const list = items || [];
    if (!wanted) return list[0] || null;
    const lengths = (item) => Boolean(item.duration && wanted.duration), alike = (item) => Math.abs(item.duration - wanted.duration) < 1.5;
    const only = (test) => { const found = list.filter((item) => (!lengths(item) || alike(item)) && test(item)); return found.length === 1 ? found[0] : null; };
    const place = (url) => steadyPath(url, true), page = pageUrl && place(pageUrl);
    return only((item) => item.key === wanted.key) || only((item) => place(item.url) === place(wanted.url) && (lengths(item) || place(item.url) !== page))
      || only((item) => item.title === wanted.title && lengths(item));
  }

  /* What Download sends when inspect hasn't answered yet. */
  function downloadTarget({ pageUrl, streams, elements, embeds } = {}) {
    const rule = pageRule(pageUrl);
    if (rule) return { url: rule.canonical || pageUrl };
    const best = rankStreams(usefulStreams(streams, elements)).find((stream) => /^https?:/.test(stream.url));
    if (best) return { url: best.url };
    const embed = (embeds || [])[0];
    if (embed) return { url: embed.canonical || embed.url };
    return { url: pageUrl };
  }

  /* The offered height nearest to the person's last choice without going over it. */
  function pickHeight(wanted, heights) {
    const list = [...(heights || [])].sort((a, b) => b - a);
    if (!list.length) return wanted;
    return list.find((height) => height <= wanted) ?? list[list.length - 1];
  }

  function compareVersions(a, b) {
    const left = String(a || '0').split('.').map(Number);
    const right = String(b || '0').split('.').map(Number);
    for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
      const delta = (left[index] || 0) - (right[index] || 0);
      if (delta) return delta > 0 ? 1 : -1;
    }
    return 0;
  }

  /* Netscape cookie file text: the format the app's lease files already use. */
  function netscapeCookies(cookies) {
    const lines = ['# Netscape HTTP Cookie File'];
    for (const cookie of cookies || []) {
      if (/[\t\r\n]/.test(`${cookie.name}${cookie.value}${cookie.domain}${cookie.path}`)) continue;
      const domain = cookie.hostOnly || cookie.domain.startsWith('.') ? cookie.domain : `.${cookie.domain}`;
      lines.push([
        domain, cookie.hostOnly ? 'FALSE' : 'TRUE', cookie.path || '/', cookie.secure ? 'TRUE' : 'FALSE',
        Math.round(cookie.expirationDate || 0), cookie.name, cookie.value
      ].join('\t'));
    }
    return `${lines.join('\n')}\n`;
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let value = bytes;
    let unit = 0;
    while (value >= 1000 && unit < units.length - 1) { value /= 1000; unit += 1; }
    const digits = unit >= 3 || value < 10 ? 1 : 0;
    return `${value.toFixed(unit === 0 ? 0 : digits)} ${units[unit]}`;
  }

  /* Speed and time left from the app's numbers (speedBps, etaSeconds). Empty when the number is missing,
     so the caller falls back to the app's own text. Arabic words come from Intl with Western digits. */
  function formatSpeed(bytesPerSecond) {
    const size = formatBytes(bytesPerSecond);
    return size ? `${size}/s` : '';
  }

  function formatEta(seconds, lang) {
    if (!Number.isFinite(seconds) || seconds < 0) return '';
    const [unit, value] = seconds < 60 ? ['second', Math.max(1, Math.ceil(seconds))] : seconds < 3600 ? ['minute', Math.ceil(seconds / 60)] : ['hour', Math.ceil(seconds / 3600)];
    const locale = lang === 'ar' ? 'ar-u-nu-latn' : 'en';
    return new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay: lang === 'ar' ? 'long' : 'short' }).format(value);
  }

  function formatClock(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
    const whole = Math.floor(seconds);
    const hours = Math.floor(whole / 3600);
    const minutes = Math.floor((whole % 3600) / 60);
    const rest = String(whole % 60).padStart(2, '0');
    return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`;
  }

  /* Tab titles carry an unread count and the site's name, neither of which belongs in a file name. */
  function cleanTitle(title, site) {
    let text = String(title || '').replace(/^\(\d+\+?\)\s*/, '').trim();
    if (site) text = text.replace(new RegExp(`\\s*[-|·•–—]\\s*${site.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'), '').trim();
    return text;
  }

  function siteName(url) {
    const managed = managedSite(url);
    if (managed) return managed;
    const parsed = parse(url);
    return parsed ? parsed.hostname.replace(/^www\./, '') : '';
  }

  /* The app could not stop the tool of this job: its own sentence is in job.error. Only this key shows it, never any other error. */
  function stopFailed(job) {
    return Boolean(job && job.code === 'stop-failed');
  }

  const api = {
    stopFailed,
    AD_HOSTS, classifyRequest, responseBytes, responseMime, pageRule, managedSite, isAdUrl, isAdMedia, isAdHost, isAdElement, outlastsAds, isDoubtful, isDecorative, isLargeMedia,
    qualifiesLoose, refererFor, refererOf, needsCheck, sameItem, standing, markFront, rankPlayers, listKey, steadyPath, sameChannel, telling, sameHouse,
    qualifiesElement, usefulStreams, decide, pageKey, rankStreams, downloadTarget, pickHeight, compareVersions,
    netscapeCookies, formatBytes, formatSpeed, formatEta, formatClock, cleanTitle, siteName,
    requestHeaders, isUnnamedText, isSmallFile, outlastsAdverts, heardStream, sniffPatterns, isSniffCandidate, linkMenuPatterns, cookieScope
  };
  root.MKDetect = api;
  if (typeof module === 'object' && module && module.exports) module.exports = api;
})(globalThis);
