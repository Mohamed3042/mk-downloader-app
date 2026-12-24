import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { unzipSync } from 'fflate';
import { execFileSync } from 'node:child_process';
import { treeDigest } from './tree-digest.mjs';
const sha = data => createHash('sha256').update(data).digest('hex');
const target = process.argv[2] || `${process.platform === 'win32' ? 'win' : 'mac'}-${process.arch}`;
const lock = JSON.parse(fs.readFileSync('tools-lock.json','utf8'));
const universal = target === 'mac-universal';
if (universal && process.platform !== 'darwin') {
  console.error('The mac-universal target joins binaries with lipo and signs them with codesign, so it must run on a Mac. Run "npm run tools:mac" there.');
  process.exit(1);
}
if (!universal && !lock.targets[target]) throw new Error(`Unsupported target ${target}`);
fs.mkdirSync('.cache',{recursive:true});
const names = ['ffmpeg','ffprobe','deno'];
const adhoc = file => execFileSync('codesign',['--force','--sign','-','--preserve-metadata=entitlements,requirements,flags,runtime',file],{stdio:'pipe'});
function copyLicenses(folder) {
  // Cleared first, so a notice for a tool that no longer ships never stays behind.
  fs.rmSync(path.join(folder,'licenses'),{recursive:true,force:true});
  fs.mkdirSync(path.join(folder,'licenses'),{recursive:true});
  for (const packageName of ['ffmpeg-static']) {
    for (const name of fs.readdirSync(`node_modules/${packageName}`).filter(n=>/LICENSE|README/i.test(n))) {
      const file = `node_modules/${packageName}/${name}`;
      if (fs.statSync(file).isFile()) fs.copyFileSync(file,path.join(folder,'licenses',`${packageName}-${name}`));
    }
  }
}
async function get(entry) {
  const cache = `.cache/${sha(Buffer.from(entry.url))}`;
  let bytes;
  if (fs.existsSync(cache)) bytes = fs.readFileSync(cache);
  else {
    console.log(`Downloading ${entry.url.split('/').at(-1)}`);
    execFileSync(process.platform === 'win32' ? 'curl.exe' : 'curl', ['--fail','--location','--silent','--show-error','--retry','2','--connect-timeout','30','--max-time','600','--output',`${cache}.part`,entry.url], {stdio:'inherit'});
    bytes = fs.readFileSync(`${cache}.part`);
    if (sha(bytes) !== entry.sha256) throw new Error(`Checksum mismatch: ${entry.url}`);
    fs.renameSync(`${cache}.part`,cache);
  }
  if (sha(bytes) !== entry.sha256) throw new Error(`Checksum mismatch: ${entry.url}`);
  return {bytes,cache};
}
// yt-dlp ships as the official one-folder build: the one-file build unpacks itself on every call (2.2 s on Windows, 22 s on macOS).
async function unpackYtdlp(entry, folder, mac) {
  const dir = path.join(folder,'yt-dlp');
  fs.rmSync(dir,{recursive:true,force:true});
  fs.rmSync(path.join(folder,'yt-dlp.exe'),{force:true});
  const zip = (await get(entry)).cache;
  if (mac) execFileSync('/usr/bin/ditto',['-x','-k',zip,dir],{stdio:'pipe'});
  else {
    for (const [name,bytes] of Object.entries(unzipSync(fs.readFileSync(zip)))) {
      const file = path.join(dir,name);
      if (name.endsWith('/')) fs.mkdirSync(file,{recursive:true});
      else { fs.mkdirSync(path.dirname(file),{recursive:true}); fs.writeFileSync(file,bytes); }
    }
  }
  const exe = fs.readdirSync(dir,{withFileTypes:true}).find(e => e.isFile() && /^yt-dlp/.test(e.name))?.name;
  if (!exe) throw new Error('The yt-dlp archive has no yt-dlp executable at its top level');
  fs.chmodSync(path.join(dir,exe),0o755);
  return exe;
}
async function prepare(target) {
  const [os,arch] = target.split('-');
  const ext = os === 'win' ? '.exe' : '';
  const folder = path.resolve('vendor',target);
  fs.mkdirSync(folder,{recursive:true});
  const tools = lock.targets[target];
  const ytdlpExe = await unpackYtdlp(tools.ytdlp,folder,os === 'mac' && process.platform === 'darwin');
  fs.writeFileSync(path.join(folder,`ffmpeg${ext}`),gunzipSync((await get(tools.ffmpeg)).bytes));
  fs.writeFileSync(path.join(folder,`ffprobe${ext}`),gunzipSync((await get(tools.ffprobe)).bytes));
  const archive = unzipSync((await get(tools.deno)).bytes);
  const deno = archive[`deno${ext}`];
  if (!deno) throw new Error('The Deno archive is missing its executable');
  fs.writeFileSync(path.join(folder,`deno${ext}`),deno);
  const files = {};
  for (const tool of names) {
    const name = tool+ext;
    fs.chmodSync(path.join(folder,name),0o755);
    if (process.platform === 'darwin' && os === 'mac') adhoc(path.join(folder,name));
    files[name] = sha(fs.readFileSync(path.join(folder,name)));
  }
  copyLicenses(folder);
  const trees = {'yt-dlp':{exe:ytdlpExe,digest:treeDigest(path.join(folder,'yt-dlp'))}};
  fs.writeFileSync(path.join(folder,'manifest.json'),JSON.stringify({target,pins:lock.pins,files,trees},null,2));
  console.log(`Verified and prepared ${target}`);
}
// One folder for both architecture passes of the universal build, so they carry byte-identical tools.
async function prepareUniversal() {
  await prepare('mac-arm64');
  await prepare('mac-x64');
  const arm = path.resolve('vendor','mac-arm64');
  const intel = path.resolve('vendor','mac-x64');
  const folder = path.resolve('vendor','mac-universal');
  fs.rmSync(folder,{recursive:true,force:true});
  fs.mkdirSync(folder,{recursive:true});
  const archs = file => execFileSync('lipo',['-archs',file],{encoding:'utf8'}).trim().split(/\s+/).sort().join(' ');
  for (const name of ['ffmpeg','ffprobe','deno']) {
    const out = path.join(folder,name);
    execFileSync('lipo',['-create',path.join(arm,name),path.join(intel,name),'-output',out],{stdio:'pipe'});
    if (archs(out) !== 'arm64 x86_64') throw new Error(`${name} is not universal after lipo: ${archs(out)}`);
  }
  // yt-dlp's one-folder build: its executable and every .so/.dylib must already be universal.
  const armTree = path.join(arm,'yt-dlp');
  const exe = JSON.parse(fs.readFileSync(path.join(arm,'manifest.json'),'utf8')).trees['yt-dlp'].exe;
  const treeDir = path.join(folder,'yt-dlp');
  execFileSync('/usr/bin/ditto',[armTree,treeDir],{stdio:'pipe'});
  const machos = [];
  const walk = dir => { for (const e of fs.readdirSync(dir,{withFileTypes:true})) { const f = path.join(dir,e.name); if (e.isSymbolicLink()) continue; if (e.isDirectory()) walk(f); else if (e.isFile() && ((dir === treeDir && e.name === exe) || /\.(so|dylib)$/.test(e.name))) machos.push(f); } };
  walk(treeDir);
  for (const file of machos) {
    if (archs(file) !== 'arm64 x86_64') throw new Error(`yt-dlp is expected to ship universal, but ${path.relative(treeDir,file)} is: ${execFileSync('lipo',['-info',file],{encoding:'utf8'}).trim()}`);
    // The upstream signature stays unless it no longer verifies.
    try { execFileSync('codesign',['-v',file],{stdio:'pipe'}); } catch { adhoc(file); }
  }
  const files = {};
  for (const name of names) {
    const file = path.join(folder,name);
    fs.chmodSync(file,0o755);
    adhoc(file);
    files[name] = sha(fs.readFileSync(file));
  }
  copyLicenses(folder);
  fs.writeFileSync(path.join(folder,'manifest.json'),JSON.stringify({target:'mac-universal',pins:lock.pins,files,trees:{'yt-dlp':{exe,digest:treeDigest(treeDir)}}},null,2));
  console.log('Verified and prepared mac-universal');
}
if (universal) await prepareUniversal();
else await prepare(target);
