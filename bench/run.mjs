/* The bench. Opens every page the way a person would, with the shipped extension, the real bridge, the real engine and yt-dlp:
   waits for the button, presses it, reads what the panel offers, downloads the first item and checks the saved file.
   It runs in Node (no Electron window), on ports of its own, in throw-away profiles, and never signs in anywhere.
   npx tsx bench/run.mjs [--pages list.json: pages of your own] [--root <checkout>] [--jobs 3] [--only id,id] [--shard 1/3] [--out file.json] [--shots dir] */
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { chromium } from 'playwright';
import { inShadow, inspectUi, press, sleep } from '../scripts/extension-harness.mjs';
import { prepareLibs, prepareMedia } from './media.mjs';
import { PAGES, startSite } from './site.mjs';
import { cacheDir, prepareTools, repo } from './tools.mjs';

const exec = promisify(execFile);
const ORIGIN = 'chrome-extension://cbkiopdhgcpjaaelbefdnejkghmblpli';
const option = (name, fallback) => { const at = process.argv.indexOf(`--${name}`); return at > 0 ? process.argv[at + 1] : fallback; };
const pages = option('pages', ''), set = pages ? 'pages' : 'local';
const root = path.resolve(option('root', repo));
const jobs = Number(option('jobs', 3));
const only = option('only', '')?.split(',').filter(Boolean);
const out = path.resolve(option('out', path.join(cacheDir, `${set}.json`)));
const shots = option('shots', '');
const [shard, shards] = option('shard', '1/1').split('/').map(Number);
const local = set === 'local';
const LIMIT = local ? { bubble: 9000, inspect: 45000, save: 60000 } : { bubble: 20000, inspect: 100000, save: 300000 };

const tools = prepareTools();
const mediaDir = local ? prepareMedia() : null;
const { Engine } = await import(pathToFileURL(path.join(root, 'electron', 'engine.ts')).href);
const { createBridge } = await import(pathToFileURL(path.join(root, 'electron', 'bridge.ts')).href);

/** One browser with the extension and one app behind it. */
async function station(index) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mk-bench-'));
  const port = 22713 + index + Number(option('ports', 0));
  const key = randomBytes(32);
  const extension = path.join(dir, 'extension');
  fs.cpSync(path.join(root, 'extension'), extension, { recursive: true });
  const worker = path.join(extension, 'background.js');
  const source = fs.readFileSync(worker, 'utf8');
  const patched = source.replace(/const PORTS = \[[^\]]*\];/, `const PORTS = [${port}];`);
  if (patched === source) throw new Error('Port list not found in background.js');
  fs.writeFileSync(worker, patched);
  fs.writeFileSync(path.join(extension, 'pairing.json'), JSON.stringify({ v: 1, key: key.toString('hex') }));
  const downloads = path.join(dir, 'downloads');
  fs.mkdirSync(downloads);
  const engine = new Engine({ tools, data: path.join(dir, 'data'), downloads, retryDelayMs: 1500, allowPrivateTargets: local });
  if (process.env.BENCH_TALK) {
    const { inspectPage, coded } = engine;
    engine.inspectPage = function (request, options) { console.log('ASKED', JSON.stringify({ ...request, streams: request.streams?.map((stream) => ({ ...stream, text: stream.text?.length })) }).slice(0, 3000)); return inspectPage.call(this, request, options); };
    engine.coded = function (error, id) { console.log('SAID', String(error).trim().slice(0, 500)); return coded.call(this, error, id); };
  }
  const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
  const bridge = createBridge({ engine, version, extensionVersion: version, origin: ORIGIN, pairingKey: () => key, platform: 'win', lang: () => 'en', toolsReady: () => true, onHello() {}, show() {}, reveal() {}, play() {} }, [port]);
  await bridge.start();
  const open = async () => {
    const profile = path.join(dir, `profile-${Date.now()}`);
    const context = await chromium.launchPersistentContext(profile, {
      channel: 'chromium', headless: true, viewport: { width: 1280, height: 760 }, acceptDownloads: false,
      args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, '--autoplay-policy=no-user-gesture-required', '--mute-audio']
    });
    if (!context.serviceWorkers().length) await context.waitForEvent('serviceworker', { timeout: 15000 });
    await sleep(1200);
    return context;
  };
  let context = await open();
  return {
    engine, downloads, get context() { return context; },
    async restart() { await context.close().catch(() => {}); context = await open(); },
    async close() { await context.close().catch(() => {}); await engine.close(); await bridge.stop(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); }
  };
}

const waitFor = async (check, ms, step = 120) => { const end = Date.now() + ms; for (;;) { const value = await check().catch(() => null); if (value) return value; if (Date.now() > end) return null; await sleep(step); } };

async function act(page, action) {
  if (action.do === 'wait') { await sleep(action.ms); return; }
  /* The person looks into the panel and closes it again. */
  if (action.do === 'panel') { await waitFor(async () => (await inspectUi(page))?.bubble, 9000); await press(page, 'bubble'); await sleep(5000); await press(page, 'bubble').catch(() => {}); return; }
  const scope = action.frame ? await waitFor(async () => page.frames().find((frame) => frame.url().includes(action.frame)), 10000) : page;
  if (!scope && action.optional) return;
  if (!scope) throw new Error(`No frame ${action.frame}`);
  if (action.do === 'scroll') {
    /* A page that is still building itself swaps the element while one scrolls to it: look again, as a person would. */
    const go = () => scope.locator(action.selector).first().scrollIntoViewIfNeeded({ timeout: 8000 });
    if (action.selector) await go().catch(async (error) => { if (!/not attached/.test(error.message)) throw error; await sleep(500); await go(); });
    else await page.mouse.wheel(0, 900);
    return;
  }
  try { await scope.locator(action.selector).first().click({ timeout: action.optional ? 6000 : 10000 }); } catch (error) {
    /* A question about cookies that this visitor is not asked. */
    if (action.optional) return;
    /* A play button that is gone because the film already plays needs no press. */
    if (!(await players(page)).some((player) => player.playing)) throw error;
  }
  /* A person who presses a film that stays still presses it once more (the page was not ready yet). */
  if (/^video/.test(action.selector)) {
    await sleep(1500);
    if (await scope.locator(action.selector).first().evaluate((film) => film.localName === 'video' && film.paused && film.currentTime === 0).catch(() => false)) await scope.locator(action.selector).first().click({ timeout: 4000 }).catch(() => {});
  }
}

/** What the page's own players say, for the notes of a public page. */
async function players(page) {
  const found = [];
  for (const frame of page.frames()) {
    const list = await Promise.race([frame.evaluate(() => [...document.querySelectorAll('video,audio')].map((v) => ({ tag: v.localName, duration: Number.isFinite(v.duration) ? Math.round(v.duration * 10) / 10 : String(v.duration), height: v.videoHeight || 0, wide: Math.round(v.getBoundingClientRect().width), playing: !v.paused, at: Math.round(v.currentTime) }))).catch(() => []), sleep(1500).then(() => [])]);
    found.push(...list);
  }
  return found.sort((a, b) => b.wide - a.wide).slice(0, 6);
}

const tabOf = (context, pageUrl) => context.serviceWorkers().filter((worker) => worker.url().startsWith('chrome-extension:')).at(-1)?.evaluate(async (url) => {
  const all = await chrome.tabs.query({});
  const tab = all.find((item) => item.url === url) || all.find((item) => item.active && /^http/.test(item.url));
  return tab ? (await chrome.storage.session.get(`tab:${tab.id}`))[`tab:${tab.id}`] : null;
}, pageUrl);

/* The very last frame of a stopped recording may be cut in the middle, so a live file is judged up to its last second. */
async function checkFile(file, live) {
  const { stdout } = await exec('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file]);
  const probe = JSON.parse(stdout);
  const video = probe.streams.find((stream) => stream.codec_type === 'video'), audio = probe.streams.find((stream) => stream.codec_type === 'audio');
  const seconds = Number(probe.format.duration);
  const result = { mb: +(fs.statSync(file).size / 1e6).toFixed(1), seconds: +seconds.toFixed(1), height: video ? Math.min(video.width, video.height) : 0, audio: Boolean(audio), soundSeconds: audio ? +Number(audio.duration || 0).toFixed(1) : 0, pictureSeconds: video ? +Number(video.duration || 0).toFixed(1) : 0 };
  /* Decodes the sound of the whole file (loudness proves it is no silent track) and the picture of its first and last seconds. */
  if (audio) { const { stderr } = await exec('ffmpeg', ['-hide_banner', '-nostats', '-i', file, '-vn', '-af', 'volumedetect', '-f', 'null', '-'], { maxBuffer: 8e6 }).catch((error) => ({ stderr: String(error.stderr || error) })); result.loudness = Number(/max_volume: (-?[\d.]+) dB/.exec(stderr)?.[1] ?? -91); }
  if (video) { const { stderr } = await exec('ffmpeg', ['-v', 'error', '-sseof', live ? '-5' : '-4', '-i', file, '-an', ...(live ? ['-t', '4'] : []), '-f', 'null', '-'], { maxBuffer: 8e6 }).catch((error) => ({ stderr: String(error.stderr || error) })); const faults = stderr.split('\n').filter((line) => line.trim() && !/non monotonically increasing dts/.test(line)).join('\n').trim(); if (faults) result.decode = faults.slice(0, 160); }
  return result;
}

const near = (a, b, slack = 0.03) => Math.abs(a - b) <= Math.max(1.6, b * slack);

async function trial(place, entry, url) {
  const { engine } = place;
  const expect = entry.expect || {};
  const result = { id: entry.id, kind: entry.kind, url, expect };
  const page = await place.context.newPage();
  const started = Date.now();
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch((error) => { if (!/interrupted|ERR_ABORTED/.test(String(error))) throw error; });
    let since = Date.now();
    for (const action of entry.actions || []) { await act(page, action); if (action.do !== 'wait') since = Date.now(); }
    const bubble = await waitFor(async () => (await inspectUi(page))?.bubble, LIMIT.bubble);
    result.button = Boolean(bubble);
    if (bubble) result.buttonAfter = +((Date.now() - since) / 1000).toFixed(1);
    if (!local) { await sleep(2500); result.players = await players(page); }
    if (shots) { fs.mkdirSync(shots, { recursive: true }); await page.screenshot({ path: path.join(shots, `${entry.id}-1.png`) }).catch(() => {}); }
    if (process.env.BENCH_TALK && !bubble) console.log('TAB', JSON.stringify(await tabOf(place.context, page.url())), JSON.stringify(await players(page)));
    if (!bubble) { if (expect.none) result.verdict = 'ok'; else result.why = 'no button'; return result; }
    if (expect.none) { result.why = 'button on a page with nothing to save'; return result; }
    if (/protected/.test(bubble.mode)) { result.lock = true; if (expect.drm) result.verdict = 'ok'; else result.why = 'shows the lock'; return result; }
    if (local) await sleep(700);
    const asked = Date.now();
    await press(page, 'bubble');
    let state = null;
    const panel = await waitFor(async () => {
      state = await tabOf(place.context, page.url());
      const ui = await inspectUi(page);
      if (/protected/.test(ui?.bubble?.mode || '')) return ui;
      return state && !state.inspectId && (state.items || state.inspectError) ? ui : null;
    }, LIMIT.inspect, 250);
    result.readAfter = +((Date.now() - asked) / 1000).toFixed(1);
    result.streams = (state?.streams || []).slice(0, 8).map((stream) => `${stream.kind} ${String(stream.url).slice(0, 110)}`);
    if (shots) await page.screenshot({ path: path.join(shots, `${entry.id}-2.png`) }).catch(() => {});
    if (/protected/.test(panel?.bubble?.mode || '') || state?.inspectError?.code === 'protected') { result.lock = true; if (expect.drm) result.verdict = 'ok'; else result.why = 'shows the lock'; return result; }
    if (process.env.BENCH_TALK && !state?.items) console.log('TAB', JSON.stringify(state).slice(0, 2500));
    if (!state?.items && expect.nothing && state?.inspectError) { result.verdict = 'ok'; return result; }
    if (!state?.items) { result.why = `nothing to save: ${state?.inspectError?.code || 'no answer'}`; result.said = state?.inspectError?.error; return result; }
    if (expect.drm) { result.why = 'offers a locked film'; }
    if (expect.nothing) { result.why = 'offers another film under this one\'s name'; return result; }
    result.items = state.items.map((item) => ({ title: item.title?.slice(0, 60), duration: item.duration, heights: item.heights, live: item.isLive, audio: item.hasAudio, video: item.hasVideo, site: item.site }));
    const top = state.items[0];
    result.right = expect.live ? Boolean(top.isLive) : !expect.duration || (top.duration ? near(top.duration, expect.says ?? expect.duration, 0.05) : null);
    if (expect.heights) result.qualities = expect.heights.every((height) => top.heights.includes(height));
    else if (expect.height) result.qualities = top.heights.length ? Math.max(...top.heights) >= expect.height * 0.9 : null;
    if (expect.count) result.all = state.items.length >= expect.count && !(expect.only && state.items.length > expect.count);

    const known = new Set(engine.jobs.map((job) => job.jobId));
    if (!local && !top.isLive && top.heights.length) await press(page, `quality-${Math.min(...top.heights)}`).catch(() => {});
    await sleep(150);
    const saving = Date.now();
    await press(page, 'download');
    const job = await waitFor(async () => engine.jobs.find((item) => !known.has(item.jobId)), 12000);
    if (!job) { result.why = 'the download did not start'; return result; }
    if (job.live || top.isLive) { await waitFor(async () => (engine.jobs.find((item) => item.jobId === job.jobId)?.elapsed || 0) >= 8 || ['error', 'done'].includes(job.status), 60000, 400); await sleep(500); try { engine.stop(job.jobId); } catch { /* It ended by itself. */ } }
    const done = await waitFor(async () => { const now = engine.jobs.find((item) => item.jobId === job.jobId); return now && ['done', 'error', 'cancelled', 'interrupted'].includes(now.status) ? now : null; }, LIMIT.save, 250);
    result.savedAfter = +((Date.now() - saving) / 1000).toFixed(1);
    if (!done) { const now = engine.jobs.find((item) => item.jobId === job.jobId); result.why = `still saving after ${LIMIT.save / 1000} s (${Math.round(now?.progress || 0)}%)`; result.slow = true; engine.cancel(job.jobId); return result; }
    if (done.status !== 'done') { result.why = `the download failed: ${done.error}`; result.detail = String(done.detail || '').slice(-300); return result; }
    result.file = await checkFile(done.file, Boolean(expect.live));
    fs.rmSync(done.file, { force: true });
    if (shots) { await sleep(1500); await page.screenshot({ path: path.join(shots, `${entry.id}-3.png`) }).catch(() => {}); }
    const wrong = [];
    if (expect.drm) wrong.push('saved a locked film');
    if (result.right === false || (expect.duration && !near(result.file.seconds, expect.duration))) wrong.push(`wrong video or not the full length (${result.file.seconds} s, should be ${expect.duration ?? 'live'})`);
    if (expect.live && !(result.file.seconds >= 3)) wrong.push('recording too short');
    if (expect.audio && (!result.file.audio || (result.file.loudness <= -80 && !expect.quiet))) wrong.push('silent file');
    if (expect.audio && result.file.height && !expect.live && Math.abs(result.file.soundSeconds - result.file.pictureSeconds) > Math.max(2, result.file.seconds * 0.05)) wrong.push('sound and picture have different lengths');
    if (expect.loudness && !(Math.abs(result.file.loudness - expect.loudness) < 5)) wrong.push('the sound of another film');
    if (!expect.audioOnly && !result.file.height) wrong.push('no picture');
    if (result.file.decode) wrong.push(`damaged: ${result.file.decode}`);
    if (result.qualities === false) wrong.push(`qualities missing (${top.heights.join(', ') || 'none'})`);
    if (result.all === false) wrong.push(`${state.items.length} of ${expect.count} videos listed`);
    if (wrong.length) result.why = wrong.join('; '); else result.verdict = 'ok';
    return result;
  } catch (error) {
    result.why = `bench: ${String(error).slice(0, 200)}`;
    result.crash = true;
    return result;
  } finally {
    if (expect.impossible && !result.verdict) result.impossible = true;
    result.verdict ||= 'fail';
    result.seconds = Math.round((Date.now() - started) / 1000);
    await Promise.race([page.close().catch(() => {}), sleep(4000)]);
  }
}

const site = local ? await startSite({ mediaDir, libDir: prepareLibs(), port: 21100 + 10 * Number(option('ports', 0)) }) : null;
let entries = local ? PAGES : JSON.parse(fs.readFileSync(pages, 'utf8'));
if (only.length) entries = entries.filter((entry) => only.includes(entry.id));
entries = entries.filter((_, index) => index % shards === shard - 1);
/* The slow pages first, so the last browser is not left alone with them. */
const waits = (entry) => (entry.actions || []).reduce((sum, action) => sum + (action.ms || 0), 0);
const queue = [...entries].sort((a, b) => waits(b) - waits(a));
const results = [];
const began = Date.now();
const save = () => { fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, JSON.stringify(results, null, 1)); };
await Promise.all(Array.from({ length: Math.min(jobs, queue.length) }, async (_, index) => {
  const place = await station(index);
  try {
    let count = 0;
    while (queue.length) {
      const entry = queue.shift();
      if (count && count % 12 === 0) await place.restart();
      count += 1;
      const result = await trial(place, entry, site ? site.url(entry.id) : entry.url);
      results.push(result);
      save();
      console.log(`${result.verdict === 'ok' ? 'ok  ' : 'FAIL'} ${entry.id.padEnd(24)} ${String(result.buttonAfter ?? '-').padStart(5)}s  ${result.why || ''}`.slice(0, 220));
      if (result.crash) await place.restart().catch(() => {});
    }
  } finally { await Promise.race([place.close(), sleep(8000)]); }
}));
await Promise.race([site?.close(), sleep(1000)]);
results.sort((a, b) => entries.findIndex((entry) => entry.id === a.id) - entries.findIndex((entry) => entry.id === b.id));
save();
console.log(`${results.filter((item) => item.verdict === 'ok').length} of ${results.length} ok in ${Math.round((Date.now() - began) / 1000)} s -> ${path.relative(process.cwd(), out)}`);
process.exit(0);
