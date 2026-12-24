import { currentLang, type Lang, type T } from './strings';
import type { Job } from './types';

/** Numbers, sizes, speeds and times as the window shows them. Western digits in every language. */
const KB = 1024, MB = 1048576, GB = 1073741824;

export const percent = (value: number) => Number.isFinite(value) ? Math.max(0, Math.min(100, Math.floor(value))) : 0;

/** A Latin run (a size, a speed) put inside an Arabic sentence: isolated left-to-right, so "412 MB" never turns into "MB 412". */
export const ltr = (text: string, lang: Lang = currentLang()) => lang === 'ar' ? `\u2066${text}\u2069` : text;

export function speedText(t: T, bytesPerSecond: number): string {
  return bytesPerSecond < MB ? t('speed-kb', { n: Math.round(bytesPerSecond / KB) }) : t('speed-mb', { n: (bytesPerSecond / MB).toFixed(1) });
}

/** "30 s", "2 min", "1 h" in English; Arabic words with the right plural ("دقيقتان", "5 دقائق") from Intl, Western digits. */
export function unitText(n: number, unit: 'second' | 'minute' | 'hour', lang: Lang = currentLang()): string {
  if (lang === 'ar') return new Intl.NumberFormat('ar-u-nu-latn', { style: 'unit', unit, unitDisplay: 'long' }).format(n);
  return `${n} ${unit === 'second' ? 's' : unit === 'minute' ? 'min' : 'h'}`;
}

export function timeLeft(t: T, seconds: number, lang: Lang = currentLang()): string {
  if (seconds < 60) return t('left-under-minute');
  if (seconds < 3600) return t('left', { time: unitText(Math.ceil(seconds / 60), 'minute', lang) });
  /* Whole minutes first, then split, so 7199 s is "2 h" and never "1 h 60 min". */
  const total = Math.ceil(seconds / 60), h = Math.floor(total / 60), m = total % 60;
  const time = !m ? unitText(h, 'hour', lang) : lang === 'ar' ? `${unitText(h, 'hour', lang)} و${unitText(m, 'minute', lang)}` : `${unitText(h, 'hour', lang)} ${unitText(m, 'minute', lang)}`;
  return t('left', { time });
}

export function sizeText(t: T, bytes: number): string {
  if (bytes < MB) return t('size-kb', { n: Math.max(1, Math.round(bytes / KB)) });
  if (bytes < GB) { const mb = bytes / MB; return t('size-mb', { n: mb < 10 ? mb.toFixed(1) : Math.round(mb) }); }
  return t('size-gb', { n: (bytes / GB).toFixed(1) });
}

/** "43% · 850 KB/s · 2 min left", with only the parts the engine sent as numbers. */
export function progressParts(t: T, job: Pick<Job, 'progress' | 'speedBps' | 'etaSeconds'>): string[] {
  const parts = [t('percent', { percent: percent(job.progress) })];
  if (job.speedBps && job.speedBps > 0) parts.push(speedText(t, job.speedBps));
  if (job.etaSeconds !== undefined && job.etaSeconds >= 0) parts.push(timeLeft(t, job.etaSeconds));
  return parts;
}
export const progressLine = (t: T, job: Pick<Job, 'progress' | 'speedBps' | 'etaSeconds'>) => progressParts(t, job).join(' · ');

export function clock(seconds = 0): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), rest = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${rest}` : `${m}:${rest}`;
}
export const duration = (seconds?: number) => seconds && seconds > 0 ? clock(seconds) : undefined;

/** "3 Nov" in English; "3 نوفمبر" in Arabic (month in full, Western digits). */
export function shortDate(iso: string, lang: Lang): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return lang === 'ar'
    ? new Intl.DateTimeFormat('ar-u-nu-latn', { day: 'numeric', month: 'long' }).format(date)
    : new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' }).format(date);
}

/** Seconds until the next try, for "Trying again in 30 s". */
export const retrySeconds = (retryAt: number | undefined, now: number) => retryAt === undefined ? undefined : Math.max(0, Math.ceil((retryAt - now) / 1000));

/** Every http(s) link in pasted text, once each, at most 100. */
export function linksIn(text: string): string[] {
  const found = text.match(/https?:\/\/[^\s<>"']+/gi) || [];
  const clean = found.map(link => link.replace(/[),.;!?]+$/, '')).filter(link => { try { return Boolean(new URL(link).host); } catch { return false; } });
  return [...new Set(clean)].slice(0, 100);
}

/** The nearest height at or below the wanted one (0 = best); the smallest when all are higher; 0 when none are known. */
export function pickQuality(heights: number[], wanted: number): number {
  if (!heights.length) return 0;
  const sorted = [...heights].sort((a, b) => b - a);
  if (!wanted) return sorted[0];
  return sorted.find(height => height <= wanted) ?? sorted[sorted.length - 1];
}

/** A title that is really a file name ("Quick_clip_birthday_toast", no spaces) reads as words. Anything with a space is left as the site wrote it. */
export const prettyTitle = (title: string) => /\s/.test(title) ? title : title.replace(/_+/g, ' ').trim() || title;

/** "Downloads › MK Downloader" for a long save path; the full path goes in the tooltip. */
export function folderLabel(directory: string): string {
  const names = directory.split(/[\\/]+/).filter(Boolean);
  return names.slice(-2).join(' › ');
}

const running = new Set(['queued', 'downloading', 'waiting', 'converting', 'reconnecting']);
const finished = new Set(['done', 'cancelled']);
export const isRunning = (job: Pick<Job, 'status'>) => running.has(job.status);
export const isFinished = (job: Pick<Job, 'status'>) => finished.has(job.status);
/** Running rows first, then rows waiting on the user (paused, failed), then finished rows. The engine's newest-first order is kept inside each group. */
export function sortJobs(jobs: Job[]): Job[] {
  const tier = (job: Job) => isRunning(job) ? 0 : isFinished(job) ? 2 : 1;
  return jobs.map((job, index) => ({ job, index })).sort((a, b) => tier(a.job) - tier(b.job) || a.index - b.index).map(entry => entry.job);
}

/**
 * Auto-download mode starts a link's results one after another: the next one to start is the first from `from` on whose row
 * is still there. A removed row is skipped, never started, and the rest still start. -1 when none is left.
 */
export function nextAutoStart(keys: readonly string[], from: number, removed: ReadonlySet<string>): number {
  for (let index = Math.max(0, from); index < keys.length; index++) if (!removed.has(keys[index])) return index;
  return -1;
}

/**
 * The results auto-download shows and starts after a check: the checked row itself, and every other result whose row was not removed
 * earlier. Retry rebuilds the same row keys, so a removed row must not come back as a "Checking" row that nothing starts or clears.
 */
export function autoRows<T extends { key: string; rid?: string }>(ready: readonly T[], key: string, removed: ReadonlySet<string>, handled: ReadonlySet<string> = new Set()): T[] {
  return ready.filter(row => (row.key === key || !removed.has(row.key)) && !(row.rid && handled.has(row.rid)));
}

/**
 * A result's identity within one pasted link (`root` is that link's row key): its address, id and playlist place, never its place in
 * the list. A result removed or already started under this key is never started again; the same link pasted again has a new root.
 */
export function resultKey(root: string, media: { url: string; id: string; playlistIndex?: number }): string {
  return `${root}|${media.url}|${media.id}|${media.playlistIndex ?? ''}`;
}

/** Retry on a failed row: one that holds checked media failed to start, so it starts that media again; one without was a failed check. */
export function retryStarts(draft: { media?: unknown }): boolean {
  return Boolean(draft.media);
}

/** The engine's "could not be stopped" sentence, only when the job carries that key: any other job.error (a cancelled job's old "Reconnecting") is never shown by it. */
export function stopFailedText(job: { code?: string; error?: string }): string | undefined {
  return job.code === 'stop-failed' && job.error ? job.error : undefined;
}
