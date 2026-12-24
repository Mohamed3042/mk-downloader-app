/* What the extension costs while nothing is asked of it: processor time of the browser on resting pages and on a page
   that never stops loading, without the extension and with one or more copies of it.
   Usage: node bench/idle.mjs <extension folder> [<extension folder> ...] [--seconds 12] [--rounds 3] */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { prepareMedia } from './media.mjs';

const args = process.argv.slice(2);
const option = (name, fallback) => { const at = args.indexOf(`--${name}`); return at < 0 ? fallback : Number(args.splice(at, 2)[1]); };
const seconds = option('seconds', 12), rounds = option('rounds', 3);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const dir = prepareMedia();
const PAGES = {
  text: `<title>Text</title>${'<div><p>Words <span>and</span> more words</p></div>'.repeat(3000)}`,
  video: '<title>Video</title><video src="/film.mp4" width="640" height="360" muted controls></video>',
  busy: `<title>Busy</title><div id="a"></div><script>
    let n = 0; const list = [];
    setInterval(async () => { for (let i = 0; i < 10; i += 1) { list.push((await (await fetch('/data?' + (n += 1))).json()).n); const x = new XMLHttpRequest(); x.open('GET', '/data?' + n); x.send(); }
      a.innerHTML = '<div><b>' + n + '</b></div>'.repeat(200); }, 250);</script>`,
};
const server = http.createServer((request, response) => {
  const name = request.url.slice(1).split('?')[0];
  if (name === 'film.mp4') { response.writeHead(200, { 'content-type': 'video/mp4' }); fs.createReadStream(path.join(dir, 'main-720.mp4')).pipe(response); return; }
  if (name === 'data') { response.writeHead(200, { 'content-type': 'application/json' }); response.end(JSON.stringify({ n: 1, rows: Array(400).fill('some words of data') })); return; }
  response.writeHead(200, { 'content-type': 'text/html' }); response.end(PAGES[name] || '');
}).listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const site = `http://127.0.0.1:${server.address().port}`;

/* Processor seconds of every process that runs from this profile folder. */
function spent(profile) {
  let ticks = 0, memory = 0;
  for (const pid of fs.readdirSync('/proc').filter((name) => /^\d+$/.test(name))) {
    try {
      if (!fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes(profile)) continue;
      const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' ');
      ticks += Number(stat[11]) + Number(stat[12]);
      memory += Number(/Pss:\s+(\d+)/.exec(fs.readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8'))?.[1] ?? 0);
    } catch { /* The process has ended. */ }
  }
  return { cpu: ticks / 100, mb: memory / 1024 };
}

async function measure(extension) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'mk-bench-idle-'));
  const extra = extension ? [`--disable-extensions-except=${path.resolve(extension)}`, `--load-extension=${path.resolve(extension)}`] : [];
  const context = await chromium.launchPersistentContext(profile, { channel: 'chromium', headless: true, args: [`--mk-idle=${profile}`, ...extra] });
  const row = {};
  try {
    for (const name of Object.keys(PAGES)) {
      const page = await context.newPage();
      await page.goto(`${site}/${name}`);
      await sleep(4000);
      const before = spent(profile);
      await sleep(seconds * 1000);
      const after = spent(profile);
      row[name] = { share: (after.cpu - before.cpu) / seconds * 100, mb: after.mb };
      await page.close();
    }
  } finally { await context.close(); fs.rmSync(profile, { recursive: true, force: true }); }
  return row;
}

const middle = (values) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
const names = ['no extension', ...args], all = names.map(() => []);
for (let round = 0; round < rounds; round += 1) for (const [index, name] of names.entries()) all[index].push(await measure(index ? name : ''));
console.log(`processor use in % of one core (middle of ${rounds} runs of ${seconds} s), memory of the whole browser in MB`);
for (const [index, name] of names.entries()) console.log(name.padEnd(40), Object.keys(PAGES).map((page) => `${page} ${middle(all[index].map((row) => row[page].share)).toFixed(1)}% ${middle(all[index].map((row) => row[page].mb)).toFixed(0)} MB`).join('   '));
server.close();
process.exit(0);
