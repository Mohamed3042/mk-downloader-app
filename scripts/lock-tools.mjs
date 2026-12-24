// Maintainer-only: review upstream versions before refreshing this lock.
import fs from 'node:fs';
fs.mkdirSync('.cache', {recursive:true});
const pins = { ytdlp:'2026.12.06', deno:'v2.9.7', ffmpeg:'b6.1.1' };
const lock = { pins, targets:{} };
async function download(url, expected) { if (!expected) throw new Error('An upstream SHA-256 digest is required'); return {url,sha256:expected}; }
const ffmpeg = {'win-x64':'8883a3dffbd0a16cf4ef95206ea05283f78908dbfb118f73c83f4951dcc06d77','mac-arm64':'8923876afa8db5585022d7860ec7e589af192f441c56793971276d450ed3bbfa','mac-x64':'929b375c1182d956c51f7ac25e0b2b0411fb01f6f407aa15c9758efeb4242106'};
const ffprobe = {'win-x64':'f309e6223ad89d2fe54bccd420a7709b66fd27540674e92309578ed491a43c8d','mac-arm64':'d986a8ec7b030899fe66a8a288ed809a3543338705a3ce178cfb85869c5d80be','mac-x64':'d4da574d6e2e197bd259b47d69cf262df9e312af24ad960444f6d806d3d4c186'};
const yt ={win:'f5b1b60670e58b85079603c2c86e4a55ca71f50247061322ed7eec193dd65ea5',mac:'c3cbf6c48e3bfcee55a645b4d801b3840641ba49e1223afc2c2db42e7d91f58a'};
const deno = {'win-x64':'a0c3101b4158d1dfb7d6a78a7bf0f3de80c96bb423c152beec8beb22786f2238','mac-arm64':'5cd46d6268f6f78f5d88bdc7159d20bd44cdaa4b3303474839f87ec6fe7ae25c','mac-x64':'95daaff11c116a52ad54785e7914c8e9c9cdcaba793c5ed929c74ca2d8e6259a'};
// The test pages run on Linux too; there the system's own FFmpeg is used.
lock['bench-linux-x64'] = JSON.parse(fs.readFileSync('tools-lock.json','utf8'))['bench-linux-x64'];
for (const [os,arch,triple] of [['win','x64','x86_64-pc-windows-msvc'],['mac','arm64','aarch64-apple-darwin'],['mac','x64','x86_64-apple-darwin']]) {
  const platform = os === 'win' ? 'win32' : 'darwin';
  const target = `${os}-${arch}`;
  lock.targets[target] = {
    ytdlp: await download(`https://github.com/yt-dlp/yt-dlp/releases/download/${pins.ytdlp}/${os === 'win' ? 'yt-dlp_win.zip' : 'yt-dlp_macos.zip'}`,yt[os]),
    deno: await download(`https://github.com/denoland/deno/releases/download/${pins.deno}/deno-${triple}.zip`,deno[target]),
    ffmpeg: await download(`https://github.com/eugeneware/ffmpeg-static/releases/download/${pins.ffmpeg}/ffmpeg-${platform}-${arch}.gz`,ffmpeg[target]),
    // ffprobe comes from the same release as ffmpeg on every target (ffprobe-static shipped a 2018 FFmpeg 4.0.2 for Windows and an
    // x86_64 file as darwin/arm64).
    ffprobe: await download(`https://github.com/eugeneware/ffmpeg-static/releases/download/${pins.ffmpeg}/ffprobe-${platform}-${arch}.gz`,ffprobe[target])
  };
  console.log(`Locked ${target}`);
}
fs.writeFileSync('tools-lock.json', JSON.stringify(lock,null,2)+'\n');
