import type { WindowBounds } from '../src/types';

export const DEFAULT_SIZE = { width: 1040, height: 720 };
export const MIN_SIZE = { width: 640, height: 520 };
/** How much of a remembered window must still lie on a connected screen for its position to count. */
const MIN_VISIBLE = { width: 120, height: 40 };

const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), Math.max(low, high));
function overlap(a: WindowBounds, b: WindowBounds) {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return { width, height, area: width > 0 && height > 0 ? width * height : 0 };
}

/**
 * The size and position for a new window. A remembered window comes back where it was while it still shows on a connected screen;
 * otherwise it opens centred on the main screen. Either way it is never smaller than the minimum and never larger than the screen's work area.
 * `areas` are the work areas (screen minus taskbar or menu bar) of the connected screens.
 */
export function resolveBounds(saved: WindowBounds | undefined, areas: WindowBounds[], primary: WindowBounds): WindowBounds {
  let area = primary, placed = false;
  if (saved) {
    let best = 0;
    for (const candidate of areas) {
      const shared = overlap(saved, candidate);
      if (shared.width >= MIN_VISIBLE.width && shared.height >= MIN_VISIBLE.height && shared.area > best) { best = shared.area; area = candidate; placed = true; }
    }
  }
  const width = clamp(Math.round(saved?.width ?? DEFAULT_SIZE.width), Math.min(MIN_SIZE.width, area.width), area.width);
  const height = clamp(Math.round(saved?.height ?? DEFAULT_SIZE.height), Math.min(MIN_SIZE.height, area.height), area.height);
  if (!placed) return { x: area.x + Math.floor((area.width - width) / 2), y: area.y + Math.floor((area.height - height) / 2), width, height };
  return { x: clamp(Math.round(saved!.x), area.x, area.x + area.width - width), y: clamp(Math.round(saved!.y), area.y, area.y + area.height - height), width, height };
}

/** The minimum size to give the window, shrunk when the screen itself is smaller. */
export const minimumFor = (area: WindowBounds) => ({ width: Math.min(MIN_SIZE.width, area.width), height: Math.min(MIN_SIZE.height, area.height) });

/** Whole numbers only, so settings.json stays tidy. */
export const roundBounds = (rect: WindowBounds): WindowBounds => ({ x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) });

/** Calls `fn` once, `wait` ms after the last call. `flush()` runs a pending call now; `cancel()` drops it. */
export function debounce(fn: () => void, wait: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    call() { if (timer) clearTimeout(timer); timer = setTimeout(() => { timer = undefined; fn(); }, wait); },
    flush() { if (!timer) return; clearTimeout(timer); timer = undefined; fn(); },
    cancel() { if (timer) clearTimeout(timer); timer = undefined; }
  };
}
