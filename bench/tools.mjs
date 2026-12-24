/* The bench's media tools: the same yt-dlp version the app ships (tools-lock.json) and the same ffmpeg build family, as
   Linux files. Kept out of git in .cache/bench/tools. Every download is checked against a published SHA-256. */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { unzipSync } from 'fflate';
import { fileURLToPath } from 'node:url';

export const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const cacheDir = path.join(repo, '.cache', 'bench');
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

function download(url, expected) {
  const file = path.join(cacheDir, 'downloads', sha(Buffer.from(url)));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (!fs.existsSync(file)) {
    execFileSync('curl', ['--fail', '--location', '--silent', '--show-error', '--retry', '2', '--max-time', '300', '--output', `${file}.part`, url], { stdio: 'inherit' });
    fs.renameSync(`${file}.part`, file);
  }
  const bytes = fs.readFileSync(file);
  if (expected && sha(bytes) !== expected) { fs.rmSync(file); throw new Error(`Checksum mismatch: ${url}`); }
  return bytes;
}

export function prepareTools() {
  const dir = path.join(cacheDir, 'tools');
  const pin = JSON.parse(fs.readFileSync(path.join(repo, 'tools-lock.json'), 'utf8')).pins.ytdlp;
  const mark = path.join(dir, 'ready.json');
  if (fs.existsSync(mark) && JSON.parse(fs.readFileSync(mark, 'utf8')).wrapper === 2 && JSON.parse(fs.readFileSync(mark, 'utf8')).ytdlp === pin) return dir;
  fs.mkdirSync(dir, { recursive: true });
  const linux = JSON.parse(fs.readFileSync(path.join(repo, 'tools-lock.json'), 'utf8'))['bench-linux-x64'];
  const base = `https://github.com/yt-dlp/yt-dlp/releases/download/${pin}`;
  /* The one-folder build, like the app's: the one-file build unpacks itself on every call. */
  const sums = download(`${base}/SHA2-256SUMS`).toString('utf8');
  const wanted = sums.split('\n').find((line) => line.endsWith('  yt-dlp_linux.zip'))?.split(' ')[0];
  if (!wanted) throw new Error('No checksum for yt-dlp_linux.zip');
  const tree = path.join(dir, 'yt-dlp-files');
  for (const [name, bytes] of Object.entries(unzipSync(download(`${base}/yt-dlp_linux.zip`, wanted)))) {
    const file = path.join(tree, name);
    if (name.endsWith('/')) { fs.mkdirSync(file, { recursive: true }); continue; }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);
  }
  const exe = fs.readdirSync(tree).find((name) => /^yt-dlp/.test(name) && fs.statSync(path.join(tree, name)).isFile());
  fs.chmodSync(path.join(tree, exe), 0o755);
  fs.writeFileSync(path.join(dir, 'yt-dlp'), `#!/bin/sh\nexec "$(dirname "$0")/yt-dlp-files/${exe}" "$@"\n`, { mode: 0o755 });
  /* The static Linux builds crash on a name lookup, so the system's own ffmpeg is used (6.1.x, like the app's). FFmpeg reads its
     proxy only from http_proxy, and a proxy that tunnels https must not see plain http requests. */
  for (const name of ['ffmpeg', 'ffprobe']) {
    const real = execFileSync('which', [name], { encoding: 'utf8' }).trim();
    /* The app lets FFmpeg open only the protocols it names; the tunnel of such a proxy is one more. */
    const lines = ['#!/bin/bash', 'case "$*" in *" http://"*) exec "' + real + '" "$@" ;; esac', '[ -n "$HTTPS_PROXY" ] || exec "' + real + '" "$@"', 'export http_proxy="$HTTPS_PROXY"', `exec "${real}" "\${@/#http,https,tcp,tls,/httpproxy,http,https,tcp,tls,}"`];
    fs.writeFileSync(path.join(dir, name), `${lines.join('\n')}\n`, { mode: 0o755 });
  }
  fs.writeFileSync(path.join(dir, 'deno'), unzipSync(download(linux.deno.url, linux.deno.sha256)).deno, { mode: 0o755 });
  fs.writeFileSync(mark, JSON.stringify({ ytdlp: pin, wrapper: 2 }));
  return dir;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(prepareTools());
