/* The bench's own films. Every film has its own length, so a saved file tells which video it is: the page's film is 24 s, the second
   31 s, the third 17 s, an advert 7 s, a preview 5 s. All have sound (a tone) unless the name says otherwise. */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { cacheDir } from './tools.mjs';

export const LENGTH = { main: 24, second: 31, third: 17, ad: 7, preview: 5, small: 9, long: 75, clip: 15 };
const VERSION = 11;
const ladder = [[1920, 1080, '2600k'], [1280, 720, '1400k'], [640, 360, '500k']];

export function prepareMedia() {
  const dir = path.join(cacheDir, 'media');
  const mark = path.join(dir, 'version');
  if (fs.existsSync(mark) && fs.readFileSync(mark, 'utf8') === String(VERSION)) return dir;
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const run = (...args) => execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...args], { cwd: dir, stdio: ['ignore', 'inherit', 'inherit'] });
  const picture = (seconds, w, h, tint) => ['-f', 'lavfi', '-i', `testsrc2=s=${w}x${h}:r=25:d=${seconds},hue=h=${tint}`];
  const tone = (seconds, hz) => ['-f', 'lavfi', '-i', `sine=f=${hz}:r=48000:d=${seconds}`];
  const h264 = (rate) => ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '50', '-keyint_min', '50', '-sc_threshold', '0', '-b:v', rate, '-maxrate', rate, '-bufsize', rate, '-profile:v', 'main'];
  const aac = ['-c:a', 'aac', '-b:a', '128k', '-ac', '2'];

  for (const [name, tint, hz] of [['main', 0, 440], ['second', 90, 550], ['third', 180, 660], ['ad', 270, 880]]) {
    const seconds = LENGTH[name];
    const sizes = name === 'main' ? ladder : ladder.slice(1);
    for (const [w, h, rate] of sizes) run(...picture(seconds, w, h, tint), ...tone(seconds, hz), ...h264(rate), ...aac, '-shortest', '-movflags', '+faststart', `${name}-${h}.mp4`);
    /* HLS, sound and picture together, MPEG-TS parts. */
    fs.mkdirSync(path.join(dir, `${name}-hls`));
    for (const [, h] of sizes) run('-i', `${name}-${h}.mp4`, '-c', 'copy', '-f', 'hls', '-hls_time', '4', '-hls_playlist_type', 'vod', '-hls_segment_filename', `${name}-hls/${h}_%03d.ts`, `${name}-hls/${h}.m3u8`);
    fs.writeFileSync(path.join(dir, `${name}-hls`, 'master.m3u8'), `#EXTM3U\n#EXT-X-VERSION:3\n${sizes.map(([w, h, rate]) => `#EXT-X-STREAM-INF:BANDWIDTH=${parseInt(rate, 10) * 1000 + 128000},RESOLUTION=${w}x${h},CODECS="avc1.4d4028,mp4a.40.2"\n${h}.m3u8\n`).join('')}`);
  }
  run(...picture(LENGTH.preview, 640, 360, 45), ...h264('2400k'), '-an', '-movflags', '+faststart', 'preview.mp4');
  run(...picture(LENGTH.long, 1280, 720, 200), ...tone(LENGTH.long, 495), ...h264('500k'), ...aac, '-shortest', '-movflags', '+faststart', 'long.mp4');
  run(...picture(LENGTH.small, 320, 180, 120), ...tone(LENGTH.small, 330), ...h264('200k'), ...aac, '-shortest', '-movflags', '+faststart', 'small.mp4');
  run('-i', 'main-720.mp4', '-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-b:v', '1200k', '-c:a', 'libopus', 'main.webm');
  run('-i', 'main-720.mp4', '-vn', '-c:a', 'libmp3lame', '-b:a', '320k', 'sound.mp3');

  /* Fragmented MP4: one file with both, and picture and sound as two files. */
  const frag = ['-movflags', '+frag_keyframe+empty_moov+default_base_moof'];
  run('-i', 'main-720.mp4', '-c', 'copy', ...frag, 'frag.mp4');
  for (const h of [1080, 720, 360]) run('-i', `main-${h}.mp4`, '-an', '-c', 'copy', ...frag, `picture-${h}.mp4`);
  run('-i', 'main-720.mp4', '-vn', '-c', 'copy', ...frag, 'sound.mp4');

  /* Two clips of one length, picture and sound as two files; the second one's picture is smaller and its sound far lower. */
  for (const [name, w, h, extra] of [['clip-1', 1280, 720, []], ['clip-2', 640, 360, ['-af', 'volume=0.1']]]) {
    run(...picture(LENGTH.clip, w, h, 30), ...h264('900k'), '-an', ...frag, `${name}-picture.mp4`);
    run(...tone(LENGTH.clip, 440), ...extra, ...aac, ...frag, `${name}-sound.mp4`);
  }

  /* HLS with fMP4 parts and the sound in its own playlist. */
  fs.mkdirSync(path.join(dir, 'split-hls'));
  const cmaf = (input, extra, out) => run('-i', input, ...extra, '-c', 'copy', '-f', 'hls', '-hls_time', '4', '-hls_playlist_type', 'vod', '-hls_segment_type', 'fmp4', '-hls_fmp4_init_filename', `${out}_init.mp4`, '-hls_segment_filename', `split-hls/${out}_%03d.m4s`, `split-hls/${out}.m3u8`);
  for (const [, h] of ladder) cmaf(`main-${h}.mp4`, ['-an'], `v${h}`);
  cmaf('main-720.mp4', ['-vn'], 'sound');
  fs.writeFileSync(path.join(dir, 'split-hls', 'master.m3u8'), `#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="English",LANGUAGE="en",DEFAULT=YES,AUTOSELECT=YES,CHANNELS="2",URI="sound.m3u8"\n${ladder.map(([w, h, rate]) => `#EXT-X-STREAM-INF:BANDWIDTH=${parseInt(rate, 10) * 1000 + 128000},RESOLUTION=${w}x${h},CODECS="avc1.4d4028,mp4a.40.2",AUDIO="a"\nv${h}.m3u8\n`).join('')}`);

  /* HLS: ordinary AES-128 (an open key, not DRM), and one file cut by byte ranges. */
  fs.mkdirSync(path.join(dir, 'aes-hls'));
  fs.writeFileSync(path.join(dir, 'aes-hls', 'film.key'), crypto.createHash('md5').update('mk bench').digest());
  fs.writeFileSync(path.join(dir, 'keyinfo'), `film.key\n${path.join(dir, 'aes-hls', 'film.key')}\n`);
  run('-i', 'main-720.mp4', '-c', 'copy', '-f', 'hls', '-hls_time', '4', '-hls_playlist_type', 'vod', '-hls_key_info_file', 'keyinfo', '-hls_segment_filename', 'aes-hls/720_%03d.ts', 'aes-hls/index.m3u8');
  fs.mkdirSync(path.join(dir, 'range-hls'));
  run('-i', 'main-720.mp4', '-c', 'copy', '-f', 'hls', '-hls_time', '4', '-hls_playlist_type', 'vod', '-hls_flags', 'single_file', 'range-hls/index.m3u8');

  /* Streams with an advert put into them by the server: another encoder, so other track numbers (TS) or another header (fMP4). */
  const stitch = (folder, tracks) => {
    fs.mkdirSync(path.join(dir, folder));
    for (const [track, only] of tracks) {
      const lists = [];
      for (const [name, input, options] of [['advert', 'ad-360.mp4', ['-hls_segment_options', 'mpegts_start_pid=0x201:mpegts_pmt_start_pid=0x1100']], ['film', 'main-720.mp4', []]]) {
        const parts = folder.endsWith('ts') ? ['-hls_segment_filename', `${folder}/${name}-${track}_%03d.ts`, ...options] : ['-hls_segment_type', 'fmp4', '-hls_fmp4_init_filename', `${name}-${track}_init.mp4`, '-hls_segment_filename', `${folder}/${name}-${track}_%03d.m4s`];
        run('-i', input, ...only, '-c', 'copy', '-f', 'hls', '-hls_time', '4', '-hls_playlist_type', 'vod', ...parts, `${folder}/one.m3u8`);
        lists.push(fs.readFileSync(path.join(dir, folder, 'one.m3u8'), 'utf8').split('\n').filter((line) => line && !/^#EXT(?:M3U|-X-(?!MAP))/.test(line)).join('\n'));
      }
      fs.writeFileSync(path.join(dir, folder, `${track}.m3u8`), `#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-TARGETDURATION:5\n#EXT-X-PLAYLIST-TYPE:VOD\n${lists.join('\n#EXT-X-DISCONTINUITY\n')}\n#EXT-X-ENDLIST\n`);
    }
  };
  stitch('stitched-ts', [['all', []]]);
  stitch('stitched-split', [['picture', ['-an']], ['sound', ['-vn']]]);
  fs.writeFileSync(path.join(dir, 'stitched-split', 'master.m3u8'), '#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="English",LANGUAGE="en",DEFAULT=YES,AUTOSELECT=YES,CHANNELS="2",URI="sound.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=1528000,RESOLUTION=1280x720,CODECS="avc1.4d401f,mp4a.40.2",AUDIO="a"\npicture.m3u8\n');

  /* DASH: numbered parts, and whole files read by ranges (the "on demand" profile). */
  fs.mkdirSync(path.join(dir, 'dash'));
  const inputs = ladder.flatMap(([, h]) => ['-i', `main-${h}.mp4`]);
  const maps = [...ladder.flatMap((_, i) => ['-map', `${i}:v`]), '-map', '0:a'];
  run(...inputs, ...maps, '-c', 'copy', '-f', 'dash', '-seg_duration', '4', '-use_template', '1', '-use_timeline', '1', '-adaptation_sets', 'id=0,streams=v id=1,streams=a', 'dash/manifest.mpd');
  fs.mkdirSync(path.join(dir, 'dash-files'));
  run(...inputs, ...maps, '-c', 'copy', '-f', 'dash', '-seg_duration', '4', '-single_file', '1', '-single_file_name', 'part$RepresentationID$.mp4', '-adaptation_sets', 'id=0,streams=v id=1,streams=a', 'dash-files/manifest.mpd');
  /* DASH, one quality: an advert and a film, for a list that joins them as two periods. */
  for (const name of ['ad', 'main']) {
    fs.mkdirSync(path.join(dir, `dash-${name}`));
    run('-i', `${name}-720.mp4`, '-c', 'copy', '-f', 'dash', '-seg_duration', '4', '-use_template', '1', '-use_timeline', '1', '-adaptation_sets', 'id=0,streams=v id=1,streams=a', `dash-${name}/manifest.mpd`);
  }
  fs.writeFileSync(mark, String(VERSION));
  return dir;
}

/* Player libraries for the local pages, pinned, straight from the npm registry. Not shipped, not a dependency. */
const LIBS = {
  'hls.js': ['hls.js', '1.7.5', 'dist/hls.min.js'],
  'dash.js': ['dashjs', '5.3.0', 'dist/modern/umd/dash.all.min.js'],
  'shaka.js': ['shaka-player', '5.4.0', 'dist/shaka-player.compiled.js']
};
export function prepareLibs() {
  const dir = path.join(cacheDir, 'libs');
  fs.mkdirSync(dir, { recursive: true });
  for (const [file, [name, version, inside]] of Object.entries(LIBS)) {
    const target = path.join(dir, file);
    if (fs.existsSync(target)) continue;
    const tar = path.join(dir, `${name}.tgz`);
    execFileSync('curl', ['--fail', '-sSL', '--retry', '2', '-o', tar, `https://registry.npmjs.org/${name}/-/${name}-${version}.tgz`], { stdio: 'inherit' });
    fs.writeFileSync(target, execFileSync('tar', ['-xzOf', tar, `package/${inside}`], { maxBuffer: 64 * 1024 * 1024 }));
    fs.rmSync(tar);
  }
  return dir;
}

if (process.argv[1]?.endsWith('media.mjs')) { console.log(prepareMedia()); console.log(prepareLibs()); }
