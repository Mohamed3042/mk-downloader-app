import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveBounds, minimumFor, roundBounds, debounce, DEFAULT_SIZE, MIN_SIZE } from '../electron/window-bounds';

const main = { x: 0, y: 0, width: 1920, height: 1040 };
const second = { x: 1920, y: 0, width: 1280, height: 984 };

test('the default is 1040 x 720, centred on the main screen', () => {
  assert.deepEqual(DEFAULT_SIZE, { width: 1040, height: 720 });
  assert.deepEqual(MIN_SIZE, { width: 640, height: 520 });
  assert.deepEqual(resolveBounds(undefined, [main], main), { x: 440, y: 160, width: 1040, height: 720 });
});

test('a remembered window comes back where it was', () => {
  const saved = { x: 100, y: 80, width: 900, height: 600 };
  assert.deepEqual(resolveBounds(saved, [main, second], main), saved);
  const onSecond = { x: 2000, y: 40, width: 800, height: 600 };
  assert.deepEqual(resolveBounds(onSecond, [main, second], main), onSecond);
});

test('a window whose screen was unplugged opens centred on the main screen at its remembered size', () => {
  const gone = { x: 2000, y: 40, width: 800, height: 600 };
  assert.deepEqual(resolveBounds(gone, [main], main), { x: 560, y: 220, width: 800, height: 600 });
});

test('a window that only just touches a screen counts as gone', () => {
  const edge = { x: 1900, y: 100, width: 800, height: 600 };
  assert.deepEqual(resolveBounds(edge, [main], main), { x: 560, y: 220, width: 800, height: 600 });
});

test('size is clamped to the minimum and to the work area', () => {
  const tiny = resolveBounds({ x: 10, y: 10, width: 100, height: 100 }, [main], main);
  assert.deepEqual([tiny.width, tiny.height], [640, 520]);
  const huge = resolveBounds({ x: 0, y: 0, width: 5000, height: 4000 }, [main], main);
  assert.deepEqual(huge, { x: 0, y: 0, width: 1920, height: 1040 });
});

test('a window hanging off the screen is pulled back inside', () => {
  const off = resolveBounds({ x: 1500, y: 900, width: 1000, height: 700 }, [main], main);
  assert.deepEqual(off, { x: 920, y: 340, width: 1000, height: 700 });
  const negative = resolveBounds({ x: -400, y: -50, width: 900, height: 600 }, [main], main);
  assert.deepEqual(negative, { x: 0, y: 0, width: 900, height: 600 });
});

test('a small screen shrinks the window and the minimum with it', () => {
  const small = { x: 0, y: 0, width: 600, height: 480 };
  assert.deepEqual(resolveBounds(undefined, [small], small), { x: 0, y: 0, width: 600, height: 480 });
  assert.deepEqual(minimumFor(small), { width: 600, height: 480 });
  assert.deepEqual(minimumFor(main), { width: 640, height: 520 });
});

test('a work area with an offset (taskbar on top, menu bar) keeps the window below it', () => {
  const bar = { x: 0, y: 25, width: 1440, height: 875 };
  assert.deepEqual(resolveBounds({ x: 50, y: 0, width: 1000, height: 700 }, [bar], bar), { x: 50, y: 25, width: 1000, height: 700 });
});

test('roundBounds gives whole numbers', () => {
  assert.deepEqual(roundBounds({ x: 10.4, y: 20.6, width: 800.5, height: 600.2 }), { x: 10, y: 21, width: 801, height: 600 });
});

test('debounce runs once after the last call; flush runs now; cancel drops', async () => {
  let runs = 0;
  const saver = debounce(() => { runs++; }, 20);
  saver.call(); saver.call(); saver.call();
  assert.equal(runs, 0);
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(runs, 1);
  saver.call(); saver.flush();
  assert.equal(runs, 2);
  saver.flush();
  assert.equal(runs, 2);
  saver.call(); saver.cancel();
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(runs, 2);
});
