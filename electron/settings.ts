import fs from 'node:fs';
import path from 'node:path';
import type { Settings, WindowBounds } from '../src/types';

const isBounds = (value: unknown): value is WindowBounds => {
  if (!value || typeof value !== 'object') return false;
  const {x, y, width, height} = value as Record<string, unknown>;
  return [x, y, width, height].every(n => typeof n === 'number' && Number.isFinite(n)) && (width as number) > 0 && (height as number) > 0;
};
/** Keeps only known keys with the right type. Anything else is dropped. */
function clean(input: unknown): Partial<Settings> {
  const out: Partial<Settings> = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return out;
  const value = input as Record<string, unknown>;
  if (value.language === 'en' || value.language === 'ar') out.language = value.language;
  if (value.afterPaste === 'ask' || value.afterPaste === 'auto') out.afterPaste = value.afterPaste;
  for (const key of ['engineAutoUpdate', 'setupDismissed', 'closeHintShown'] as const) if (typeof value[key] === 'boolean') out[key] = value[key] as boolean;
  if (isBounds(value.windowBounds)) { const {x, y, width, height} = value.windowBounds; out.windowBounds = {x, y, width, height}; }
  return out;
}

/** `settings.json` in the user-data folder: a small, validated store with change notification. */
export class SettingsStore {
  private file: string;
  private state: Settings;
  private listeners = new Set<(settings: Settings) => void>();
  /** `locale` is the OS locale string (for example `ar`); only the first start uses it. */
  constructor(directory: string, locale: string) {
    this.file = path.join(directory, 'settings.json');
    const defaults: Settings = {language: /^ar/i.test(locale) ? 'ar' : 'en', afterPaste: 'ask', engineAutoUpdate: true, setupDismissed: false, closeHintShown: false};
    let saved: unknown, readable = false;
    try { saved = JSON.parse(fs.readFileSync(this.file, 'utf8')); readable = Boolean(saved) && typeof saved === 'object' && !Array.isArray(saved); } catch { /* Missing or corrupt. */ }
    this.state = {...defaults, ...clean(saved)};
    if (!readable) this.save();
  }
  private save() {
    const temp = `${this.file}.${process.pid}.tmp`;
    try { fs.writeFileSync(temp, JSON.stringify(this.state)); fs.renameSync(temp, this.file); }
    catch { try { fs.unlinkSync(temp); } catch { /* Nothing to clean. */ } /* The setting still holds for this run. */ }
  }
  get(): Settings { return {...this.state}; }
  /** Applies the valid keys of `change`, saves, tells the listeners when something changed, and returns the new settings. */
  patch(change: unknown): Settings {
    const accepted = clean(change);
    const clearBounds = Boolean(change) && typeof change === 'object' && 'windowBounds' in (change as object) && (change as {windowBounds?: unknown}).windowBounds === undefined;
    const next: Settings = {...this.state, ...accepted};
    if (clearBounds) delete next.windowBounds;
    if (JSON.stringify(next) === JSON.stringify(this.state)) return this.get();
    this.state = next;
    this.save();
    for (const listener of this.listeners) listener(this.get());
    return this.get();
  }
  onChange(listener: (settings: Settings) => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
}

/** Test instances (marked by MK_TEST_DATA) may check links on this machine, so local fixtures work. A normal start never does. */
export const allowPrivateTargetsFor = (env: Record<string, string | undefined>) => Boolean(env.MK_TEST_DATA);
