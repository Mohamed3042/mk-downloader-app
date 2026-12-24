import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { createShutdown, createReadyQueue, handleSignals } from '../electron/lifecycle';

test('shutdown runs the cleanup once, however often it is asked, then exits with the code', async () => {
  const calls: string[] = [];
  const shutdown = createShutdown({ cleanup: async () => { calls.push('cleanup'); await new Promise(resolve => setTimeout(resolve, 10)); calls.push('cleaned'); }, exit: code => calls.push('exit ' + code) });
  assert.equal(shutdown.started, false);
  const first = shutdown.run(), second = shutdown.run(3);
  assert.equal(first, second);
  await Promise.all([first, second]);
  assert.deepEqual(calls, ['cleanup', 'cleaned', 'exit 0']);
  assert.equal(shutdown.started, true);
  await shutdown.run();
  assert.equal(calls.length, 3);
});

test('a cleanup that throws still exits', async () => {
  const exits: number[] = [];
  await createShutdown({ cleanup: () => { throw new Error('boom'); }, exit: code => exits.push(code) }).run();
  assert.deepEqual(exits, [0]);
});

test('a cleanup that never ends is cut off at the limit', async () => {
  const exits: number[] = [];
  const began = Date.now();
  await createShutdown({ cleanup: () => new Promise(() => {}), exit: code => exits.push(code), limitMs: 40 }).run();
  assert.deepEqual(exits, [0]);
  assert.ok(Date.now() - began < 1000);
});

test('SIGTERM and SIGINT run the same shutdown; the listeners come off again', () => {
  const listeners = new Map<string, () => void>();
  const target = { on(name: string, fn: () => void) { listeners.set(name, fn); return this; }, off(name: string) { listeners.delete(name); return this; } };
  let runs = 0;
  const remove = handleSignals(target as never, { run: () => { runs++; } });
  assert.deepEqual([...listeners.keys()].sort(), ['SIGINT', 'SIGTERM']);
  listeners.get('SIGTERM')!(); listeners.get('SIGINT')!();
  assert.equal(runs, 2);
  remove();
  assert.equal(listeners.size, 0);
});

test('a process that only has a signal handler and open handles really exits through the shutdown', async () => {
  const child = spawn(process.execPath, ['--import', 'tsx', path.resolve('tests/fixtures/shutdown-child.ts'), '--self-signal'], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', chunk => { out += chunk; });
  const code = await new Promise<number | null>(resolve => {
    const timer = setTimeout(() => { child.kill(); resolve(-1); }, 15000);
    child.once('exit', status => { clearTimeout(timer); resolve(status); });
  });
  assert.equal(code, 0, out);
  assert.deepEqual(out.trim().split(/\r?\n/), ['ready', 'cleaned', 'exit 0']);
});

test('work queued before the app is ready runs in order after open, and later work runs at once', () => {
  const queue = createReadyQueue();
  const seen: string[] = [];
  queue.run(() => seen.push('a'));
  queue.run(() => { throw new Error('bad'); });
  queue.run(() => seen.push('c'));
  assert.equal(queue.pending, 3);
  assert.deepEqual([...seen], []);
  queue.open();
  assert.deepEqual(seen, ['a', 'c']);
  queue.run(() => seen.push('d'));
  assert.deepEqual(seen, ['a', 'c', 'd']);
  queue.open();
  assert.equal(queue.pending, 0);
});
