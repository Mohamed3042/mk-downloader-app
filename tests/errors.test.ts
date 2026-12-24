import { test } from 'node:test';
import assert from 'node:assert/strict';
import { friendlyError, classifyError, isOutdatedError } from '../electron/media';

const DRM = 'This is protected with DRM, so it cannot be saved.';
const SESSION = 'This site needs you to be signed in. Sign in to it in your browser and use the bubble, or add a sign-in in Settings.';
const OUTDATED = 'This site changed and the download engine needs an update. MK Downloader checks for one by itself. Try again in a minute.';
const BLOCKED_TOOL = 'A download tool could not start. Your antivirus may have blocked or removed it. Allow MK Downloader in your antivirus, then check again or reinstall.';
const OFFLINE = 'MK Downloader cannot reach the site. Check your internet connection, then retry.';
const UNSUPPORTED = 'This link is not supported. Try the direct link to the public video or audio.';
const UNREADABLE = 'The downloaded file could not be read or converted. Retry, or try another link.';

const cases: [string, string | RegExp][] = [
  ['ERROR: This format is DRM protected; Try selecting another format with --format', DRM],
  ['ERROR: [TikTok] 674: Your IP address is blocked from accessing this post', /blocking your connection/],
  ['ERROR: [site] abc: Something odd happened', 'The download failed. Retry or try another public link.'],
  // Wrong cases.
  ['ffmpeg exited with code 4294967274', UNREADABLE],
  ['ERROR: [youtube] a403bcdefgh: Requested format is not available. Use --list-formats for a list of available formats', 'The site did not offer this quality. Try another quality.'],
  ['ERROR: Unsupported URL: https://site.com/login/video', UNSUPPORTED],
  ['Error: spawn C:\\Program Files\\MK Downloader\\resources\\tools\\yt-dlp.exe EPERM', BLOCKED_TOOL],
  ['Error: spawn /Applications/MK Downloader.app/Contents/Resources/tools/yt-dlp EACCES', BLOCKED_TOOL],
  ['Error: spawn C:\\tools\\ffmpeg.exe ENOENT', BLOCKED_TOOL],
  ['ERROR: Unable to download webpage: <urlopen error [Errno 11001] getaddrinfo failed> (caused by URLError(gaierror(11001, \'getaddrinfo failed\')))', OFFLINE],
  ['ERROR: [generic] Unable to download webpage: <urlopen error [Errno -3] Temporary failure in name resolution>', OFFLINE],
  ['Error: getaddrinfo ENOTFOUND example.com', OFFLINE],
  ['ERROR: unable to download video data: <urlopen error [WinError 10060] A connection attempt failed>', /connection/i],
  // Other real messages.
  ['ERROR: [youtube] xyz: Sign in to confirm you’re not a bot. Use --cookies-from-browser or --cookies for the authentication.', SESSION],
  ['ERROR: [vimeo] 123: This video is private', SESSION],
  ['ERROR: [youtube] abc: Video unavailable. This video is not available', 'This media is unavailable, removed, or restricted in your region.'],
  ['ERROR: unable to download video data: HTTP Error 403: Forbidden', 'The site blocked this request. Try again later or use another public link.'],
  ['ERROR: unable to download video data: HTTP Error 429: Too Many Requests', 'The site is limiting requests. Wait a few minutes, then retry.'],
  ['ERROR: unable to download video data: HTTP Error 404: Not Found', 'This page was not found. Check the link.'],
  ['ERROR: unable to download video data: HTTP Error 503: Service Unavailable', 'The source server is temporarily unavailable. Try again later or use another public link.'],
  ['OSError: [Errno 28] No space left on device', 'Your disk is full. Free some space or choose another folder, then retry.'],
  ['Error: ENOSPC: no space left on device, copyfile', 'Your disk is full. Free some space or choose another folder, then retry.'],
  ['Error: EACCES: permission denied, open \'D:\\Videos\\a.mp4\'', 'This folder is not writable. Choose another download folder and retry.'],
  ['ERROR: [youtube] abc: nsig extraction failed: Some formats may be missing', OUTDATED],
  ['ERROR: [youtube] abc: Signature extraction failed: Some formats may be missing', OUTDATED],
  ['ERROR: [youtube] abc: Failed to extract any player response; please report this issue on https://github.com/yt-dlp/yt-dlp/issues?q=', OUTDATED],
  ['ERROR: [site] 1: Unable to extract video data; please report this issue on https://github.com/yt-dlp/yt-dlp/issues', OUTDATED],
  ['[hls @ 0000] Invalid data found when processing input', UNREADABLE],
  ['Conversion failed!', UNREADABLE],
  ['Connection timed out. Retry this link.', 'The connection failed. Check your internet connection and retry.'],
  ['Error: The site returned no complete media file. Try another link.', 'The site returned no complete media file. Try another link.'],
  ['[0;31mERROR:[0m [site] abc: Odd', 'The download failed. Retry or try another public link.'],
  // Words inside words or inside a URL must not trigger a rule.
  ['ERROR: [site] id: Plugin crashed for https://x.test/private/403/bot', 'The download failed. Retry or try another public link.'],
  ['ERROR: Something about a robot and a bottle', 'The download failed. Retry or try another public link.'],
];

for (const [input, expected] of cases) {
  test(`friendlyError: ${input.slice(0, 70).replace(/\x1b/g, '')}`, () => {
    const got = friendlyError(input);
    if (typeof expected === 'string') assert.equal(got, expected); else assert.match(got, expected);
    assert.ok(!/install a newer MK Downloader/.test(got));
    assert.ok(!/^Error:/.test(got));
  });
}

test('isOutdatedError matches yt-dlp extractor breakage and nothing else', () => {
  for (const yes of ['nsig extraction failed: Some formats may be missing', 'Signature extraction failed: Some formats may be missing', 'Failed to extract any player response', 'Unable to extract uploader id', 'Cannot parse data', 'something; please report this issue on x']) assert.equal(isOutdatedError(yes), true, yes);
  for (const no of ['HTTP Error 403: Forbidden', 'getaddrinfo failed', 'Sign in to confirm you are not a bot', 'Requested format is not available', 'ffmpeg exited with code 1', 'This video is private', '']) assert.equal(isOutdatedError(no), false, no);
});

test('classifyError uses word boundaries and strips links', () => {
  assert.equal(classifyError('ERROR: Unsupported URL: https://site.com/login/video').code, 'unsupported');
  assert.equal(classifyError('Error: Plugin failed while reading https://a.test/private').code, 'failed');
  assert.equal(classifyError('ERROR: Sign in to confirm you are not a bot').code, 'needs-session');
  assert.equal(classifyError('ffmpeg exited with code 4294967274').code, 'failed');
});

test('friendlyError: ffprobe HTTP failures and ffmpeg encoder text never reach the person raw', () => {
  const BLOCKED = 'The site blocked this request. Try again later or use another public link.';
  const UNAVAILABLE = 'The source server is temporarily unavailable. Try again later or use another public link.';
  const PLAIN = 'The download failed. Retry or try another public link.';
  assert.equal(friendlyError('Server returned 401 Unauthorized (authorization failed)'), BLOCKED);
  assert.equal(friendlyError('Server returned 400 Bad Request'), BLOCKED);
  assert.equal(friendlyError('Server returned 5XX Server Error reply'), UNAVAILABLE);
  assert.equal(friendlyError('Server returned 4XX Client Error, but not one of 40{0,1,3,4}', { notTyped: true }), PLAIN);
  assert.equal(friendlyError('Server returned 4XX Client Error, but not one of 40{0,1,3,4}'), PLAIN);
  assert.equal(friendlyError('[vost#0:0/libx264 @ 000001c5] Error while opening encoder for output stream #0:0'), PLAIN);
  assert.equal(friendlyError('Error while opening encoder'), PLAIN);
  assert.equal(friendlyError('Something the app never wrote'), PLAIN);
});
