import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PAGE, frame, wait, whole } from './extension-rig';

const song = (id: number, extra: any = {}) => ({ t: 'loose', id, tag: 'audio', src: `https://cdn.test/${id}.mp3`, duration: 200, loop: false, muted: false, inPage: false, paused: false, ended: false, at: 1, ...extra });
const names = (players: any[]) => players.map(({ src, playing }) => `${src.split('/').pop()}${playing ? ' plays' : ''}`);

test('of players outside the page the one that started last comes first, and one that came to its end is forgotten when the next one plays', async () => {
  const one = await frame();
  one.ear(song(1));
  one.ear(song(1, { paused: true, at: 90 }));
  assert.deepEqual(names(await one.players()), ['1.mp3']);
  one.ear(song(2));
  assert.deepEqual(names(await one.players()), ['2.mp3 plays', '1.mp3']);
  assert.ok(one.said.some(message => message.type === 'swap' && message.renewed), 'what was read of the last track is not what plays now');
  one.ear(song(1, { at: 90 }));
  assert.deepEqual(names(await one.players()), ['1.mp3 plays', '2.mp3 plays'], 'started again');
  one.ear(song(2, { paused: true }));
  one.ear(song(1, { paused: true, ended: true, at: 200 }));
  assert.deepEqual(names(await one.players()), ['1.mp3', '2.mp3'], 'the film that has just ended can still be saved');
  one.ear(song(3));
  assert.deepEqual(names(await one.players()), ['3.mp3 plays', '2.mp3']);
  one.ear(song(3, { gone: true }));
  assert.deepEqual(names(await one.players()), ['2.mp3'], 'emptied by the page');
  one.stop();
});

test('after any number of players outside the page the newest is still heard', async () => {
  const one = await frame();
  for (let id = 1; id <= 70; id += 1) { one.ear(song(id)); one.ear(song(id, { paused: true })); }
  const players = names(await one.players());
  assert.deepEqual([players[0], players.length], ['70.mp3', 20]);
  one.ear(song(70, { at: 9 }));
  assert.equal(names(await one.players())[0], '70.mp3 plays');
  one.stop();
});

test('a page that only changed its address loses the players outside it that rest, not the one that has just begun', async () => {
  const one = await frame();
  one.ear(song(1)); one.ear(song(1, { paused: true }));
  one.ear(song(2));
  one.tell({ type: 'mk:reset', view: null });
  assert.deepEqual(names(await one.players()), ['2.mp3 plays'], 'nothing would tell of it again: a site often starts the next track first');
  one.ear(song(2, { paused: true }));
  one.tell({ type: 'mk:reset', view: null });
  assert.deepEqual(await one.players(), []);
  one.stop();
});

test('a frame that an advert\'s frame wrote itself is an advert too; one that the opened page wrote is not, whatever that page is called', async () => {
  const advert = 'https://ads.doubleclick.net/gampad/frame';
  const inside = async (options: any) => { const one = await frame(options); one.ear(song(1, { duration: 30 })); const count = (await one.players()).length; one.stop(); return count; };
  assert.equal(await inside({ url: 'https://player.test/embed' }), 1);
  for (const url of [advert, 'about:blank', 'about:srcdoc']) assert.equal(await inside({ url, base: advert }), 0, url);
  assert.equal(await inside({ url: 'about:srcdoc', base: advert, opened: PAGE }), 0);
  assert.equal(await inside({ url: 'about:srcdoc', base: 'https://page.test/ads/watch', opened: 'https://page.test/ads/watch' }), 1);
});

test('two players outside the page that sound together are no change of the film', async () => {
  const one = await frame(), swaps = () => one.said.filter(message => message.type === 'swap').length;
  one.ear(song(1, { duration: NaN }));
  one.ear(song(1));
  one.ear(song(2, { duration: NaN }));
  assert.equal(swaps(), 0, 'nothing is known of its length yet');
  one.ear(song(2));
  assert.equal(swaps(), 1);
  for (let at = 1; at < 6; at += 1) { one.ear(song(1, { at })); one.ear(song(2, { at })); }
  assert.equal(swaps(), 1, 'both simply play on');
  one.ear(song(2, { src: 'https://cdn.test/3.mp3' }));
  assert.equal(swaps(), 2, 'the same player with the next track');
  one.stop();
});

test('a page that asks not to be named is told of as such', async () => {
  for (const [policy, bare] of [['no-referrer', true], ['origin', undefined], ['', undefined]] as const) {
    const one = await frame({ policy });
    one.ear({ t: 'list', kind: 'hls', url: 'https://cdn.test/list', text: '#EXTM3U\n#EXTINF:4,\nhttps://cdn.test/a.ts\n' });
    one.ear(song(1));
    await one.players();
    assert.deepEqual([one.said.find(message => message.type === 'heard')?.stream.bare, one.said.filter(message => message.type === 'report').at(-1).bare], [bare, bare], policy);
    one.stop();
  }
  // A frame that such a page wrote itself keeps to the page's wish; a player of another site has its own.
  for (const [url, bare] of [['about:srcdoc', true], ['about:blank', true], ['https://page.test/embed', undefined]] as const) {
    const one = await frame({ url, base: url.startsWith('about') ? PAGE : url, opened: PAGE, openedPolicy: 'no-referrer' });
    one.ear(song(1));
    await one.players();
    assert.equal(one.said.filter(message => message.type === 'report').at(-1).bare, bare, url);
    one.stop();
  }
});

/** The panel over a worker that asks for a check first, as it does when an address alone may be half a film or when the app was started again. */
async function panel(items: any[], after: any[], refused = 1) {
  const asked: any[] = [];
  const view = (extra: any = {}) => ({ url: PAGE, show: true, count: 1, protected: false, items: items.length ? items : null, inspecting: false, inspectError: null, job: null, offline: false, connection: 'ok', stale: false, restorePending: false, lang: 'en', platform: 'win32', folder: 'Videos', ...extra });
  let polls = 0, left = refused;
  const one = await frame({ answer: message => {
    if (message.type === 'boot') return view();
    if (message.type === 'inspect') return items.length && !asked.length ? { ok: true, done: true, items } : { ok: true, done: false };
    if (message.type === 'inspect-poll') return (polls += 1) < 2 ? { ok: true, done: false } : { ok: true, done: true, items: after };
    if (message.type !== 'download') return null;
    asked.push(message.request);
    return left-- > 0 ? { ok: false, code: 'check-again', error: 'Check this link again before downloading.' } : { ok: true, jobId: 'j' };
  } });
  one.tell({ type: 'mk:toggle' });
  await wait(30);
  one.click('download');
  await wait(2400);
  one.stop();
  return { asked, one, polls };
}
const item = (id: string, extra: any = {}) => ({ key: `https://cdn.test/${id}|${id}`, ref: `ref-${id}`, url: `https://cdn.test/${id}`, title: `Film ${id}`, duration: 100, heights: [720], sizes: {}, hasVideo: true, hasAudio: true, isLive: false, ...extra });

test('Download pressed before the check has ended waits for it, and then saves what the check found', async () => {
  const { asked, polls } = await panel([], [item('a'), item('b')]);
  assert.deepEqual(asked.map(({ url, ref, quality }) => [url, ref, quality]), [[undefined, undefined, 1080], ['https://cdn.test/a', 'ref-a', 720]]);
  assert.ok(polls >= 2);
});

test('a check that the app no longer knows is made again, and the same film is saved; when it is not there any more, the person chooses', async () => {
  const old = item('b', { ref: 'old' });
  const same = await panel([old], [item('a'), item('b')]);
  assert.deepEqual(same.asked.map(({ ref }) => ref), ['old', 'ref-b']);
  const other = await panel([old], [item('a'), item('c')]);
  assert.deepEqual(other.asked.map(({ ref }) => ref), ['old']);
  assert.match(other.one.shown('choose') ?? '', /Choose/);
  assert.ok(other.one.shown('download'), 'Download is there to be pressed');
  const never = await panel([old], [item('b')], 9);
  assert.equal(never.asked.length, 2, 'not again and again');
  assert.match(never.one.shown('failed-reason') ?? '', /Check this link again/);
});

/* The panel, the worker and an app together: the panel's own clock and the waiting Download both ask how the check stands. */
const PICTURE = { url: 'https://cdn.test/a', kind: 'file', track: 'video/mp4', fed: true }, SOUND = { url: 'https://cdn.test/s', kind: 'file', track: 'audio/mp4', fed: true };
const started = (body: any) => ({ ok: true, jobs: body.ids ? [{ jobId: 'j', status: 'downloading', progress: 0 }] : [] });

test('a film that needs the page\'s session is saved with it, also when the app was started again after the check', async () => {
  await Promise.all([[5, 1000], [40, 1000], [150, 1000], [5, 100], [5, 960], [150, 500]].map(async ([lag, pressAt]) => {
    let known = 'first', number = 0;
    const signedIn = new Set<string>(), restart = pressAt === 1000;
    const one = await whole((path, body) => {
      if (path === '/v1/inspect') { const inspectId = `i${number += 1}`; if (body.cookies !== undefined) signedIn.add(inspectId); return { ok: true, inspectId }; }
      if (path === '/v1/inspect/result') return signedIn.has(body.inspectId) ? { ok: true, done: true, items: [item('a', { ref: known })] } : { ok: false, code: 'needs-session', error: 'Sign in on the site first.' };
      return path === '/v1/download' ? body.ref === known ? { ok: true, jobId: 'j' } : { ok: false, code: 'check-again', error: 'Check this link again.' } : started(body);
    }, { lag });
    for (const stream of [PICTURE, SOUND]) await one.hear(stream);
    one.tell({ type: 'mk:toggle' });
    await wait(restart ? 3000 : pressAt);
    if (restart) known = 'second';
    one.click('download');
    await wait(4500);
    assert.equal(one.shown('failed-reason'), undefined, `lag ${lag}, pressed at ${pressAt}`);
    assert.equal(one.asked.filter(({ path }) => path === '/v1/download').at(-1)?.body.ref, known, `lag ${lag}, pressed at ${pressAt}`);
    one.stop();
  }));
});

test('a check that ends with the lock while Download waits shows the lock, whoever hears of it first', async () => {
  await Promise.all([100, 300, 500, 700, 900].map(async pressAt => {
    const end = Date.now() + 1500;
    const one = await whole((path, body) => path === '/v1/inspect' ? { ok: true, inspectId: 'i' } : path === '/v1/inspect/result' ? Date.now() < end ? { ok: true, done: false } : { ok: false, code: 'protected', error: 'This video is protected.' } : started(body));
    for (const stream of [PICTURE, SOUND]) await one.hear(stream);
    one.tell({ type: 'mk:toggle' });
    await wait(pressAt);
    one.click('download');
    await wait(3400);
    assert.deepEqual([one.shown('failed-reason'), one.shown('protected-reason')], [undefined, 'This video is protected.'], `pressed at ${pressAt}`);
    one.stop();
  }));
});

test('when the player changes its film while Download waits, the page is checked once more and the download still comes', async () => {
  const born = new Map<string, number>();
  const one = await whole((path, body) => {
    if (path === '/v1/inspect') { born.set(`i${born.size}`, Date.now()); return { ok: true, inspectId: `i${born.size - 1}` }; }
    if (path === '/v1/inspect/result') return Date.now() - born.get(body.inspectId)! > 900 ? { ok: true, done: true, items: [item('a', { ref: body.inspectId })] } : { ok: true, done: false };
    return path === '/v1/download' ? { ok: true, jobId: 'j' } : started(body);
  });
  for (const stream of [PICTURE, SOUND]) await one.hear(stream);
  one.tell({ type: 'mk:toggle' });
  await wait(200);
  one.click('download');
  await wait(300);
  await one.tellWorker({ type: 'swap' });
  await wait(4000);
  assert.deepEqual(one.asked.filter(({ path }) => path === '/v1/download').map(({ body }) => body.ref), ['i1']);
  one.stop();
});

test('an open panel whose check was dropped by a new film in the player asks again, while the check starts and while it runs', async () => {
  await Promise.all([[60, 400], [5, 1500]].map(async ([lag, swapAt]) => {
    let number = 0, slow = lag === 60;
    const one = await whole(async (path, body) => {
      if (path === '/v1/inspect') { number += 1; const inspectId = `i${number}`; if (slow) { slow = false; await wait(900); } return { ok: true, inspectId }; }
      return path === '/v1/inspect/result' ? body.inspectId === 'i1' ? { ok: true, done: false } : { ok: true, done: true, items: [item('b')] } : started(body);
    }, { lag });
    await one.hear({ url: 'https://cdn.test/a', kind: 'file' });
    one.tell({ type: 'mk:toggle' });
    await wait(swapAt);
    await one.tellWorker({ type: 'swap' });
    await wait(3500);
    assert.equal(number, 2, `swapped at ${swapAt}`);
    assert.match(one.shown('download') ?? '', /./);
    assert.equal(one.said.filter(message => message.type === 'inspect-poll').length < 6, true, 'and is at rest then');
    one.stop();
  }));
});

test('an app that is too busy to start the check ends the wait, and is asked again only when somebody presses', async () => {
  let starts = 0;
  const one = await whole((path, body) => path === '/v1/inspect' ? (starts += 1) <= 2 ? { ok: false, code: 'busy' } : { ok: true, inspectId: 'i' } : path === '/v1/inspect/result' ? { ok: true, done: true, items: [item('a', { ref: 'r' })] } : path === '/v1/download' ? { ok: true, jobId: 'j' } : started(body));
  for (const stream of [PICTURE, SOUND]) await one.hear(stream);
  one.tell({ type: 'mk:toggle' });
  await wait(200);
  one.click('download');
  await wait(2300);
  assert.match(one.shown('failed-reason') ?? '', /./, 'no wait without an end');
  one.click('retry');
  await wait(1500);
  assert.deepEqual([starts, one.asked.filter(({ path }) => path === '/v1/download').at(-1)?.body.ref], [3, 'r']);
  one.stop();
});

test('Retry after a failed download from the menu saves what the menu was opened on, not the film of the page', async () => {
  const one = await whole((path, body) => path === '/v1/inspect' ? { ok: true, inspectId: 'i' } : path === '/v1/inspect/result' ? { ok: true, done: true, items: [item('a', { ref: 'r' })] } : path === '/v1/download' ? { ok: true, jobId: 'j' } : started(body));
  await one.hear({ url: 'https://cdn.test/a', kind: 'file' });
  one.tell({ type: 'mk:started', result: { ok: false, code: 'failed', error: 'Not now.' }, request: { url: 'https://cdn.test/linked', title: 'Linked', format: 'mp4', quality: 720 } });
  one.tell({ type: 'mk:toggle' });
  await wait(1500);
  assert.equal(one.shown('failed-reason'), 'Not now.');
  one.click('retry');
  await wait(300);
  assert.deepEqual(one.asked.filter(({ path }) => path === '/v1/download').map(({ body }) => body.url), ['https://cdn.test/linked']);
  one.stop();
});

test('after an advert that could not be read the film behind it is read, with the panel open', async () => {
  let number = 0;
  const one = await whole((path, body) => path === '/v1/inspect' ? { ok: true, inspectId: `i${number += 1}` } : path === '/v1/inspect/result' ? body.inspectId === 'i1' ? { ok: false, code: 'failed', error: 'Not readable.' } : { ok: true, done: true, items: [item('a')] } : started(body));
  await one.hear({ url: 'https://cdn.test/a', kind: 'file' });
  one.tell({ type: 'mk:toggle' });
  await wait(1500);
  assert.equal(number, 1);
  await one.tellWorker({ type: 'swap' });
  await wait(1500);
  assert.equal(number, 2);
  one.stop();
});

test('one lost check is made again once, not twice at the same time; Retry goes with what the page shows now', async () => {
  let known = 'first', number = 0, full = false;
  const one = await whole((path, body) => {
    if (path === '/v1/inspect') return { ok: true, inspectId: `i${number += 1}` };
    if (path === '/v1/inspect/result') return { ok: true, done: true, items: [item('a', { ref: known })] };
    if (path !== '/v1/download') return started(body);
    return body.ref !== known ? { ok: false, code: 'check-again', error: 'Check this link again.' } : full ? { ok: false, code: 'failed', error: 'Too many downloads.' } : { ok: true, jobId: 'j' };
  }, { ping: 15 });
  await one.hear({ url: 'https://cdn.test/a', kind: 'file' });
  one.tell({ type: 'mk:toggle' });
  await wait(1600);
  known = 'second'; full = true;
  one.click('download');
  await wait(2200);
  assert.equal(number, 2, 'one new check');
  assert.match(one.shown('failed-reason') ?? '', /Too many/);
  known = 'third'; full = false;
  one.click('retry');
  await wait(2200);
  assert.deepEqual([number, one.shown('failed-reason'), one.asked.filter(({ path }) => path === '/v1/download').at(-1)?.body.ref], [3, undefined, 'third']);
  one.stop();
});
