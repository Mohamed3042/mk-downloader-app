import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, CircleAlert, Copy, FolderOpen, Headphones, LoaderCircle, Pause, Play, RotateCcw, Square, Video, WifiOff, X } from 'lucide-react';
import { t } from './strings';
import { clock, duration, isRunning, percent, pickQuality, prettyTitle, progressParts, ltr, retrySeconds, sizeText, stopFailedText, unitText } from './format';
import type { BridgeCode, Format, Job, Media } from './types';

export type Act = (fn: () => Promise<unknown>) => Promise<void>;

/** A native select with the theme's own chevron, so it reads the same on Windows and macOS. */
export function Select(props: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return <span className="select"><select {...props} /><ChevronDown size={16} aria-hidden="true" /></span>;
}

/** A link the window is still holding: being checked, waiting for a quality pick, or a check that failed. */
export interface Draft { key: string; url: string; state: 'checking' | 'ready' | 'failed'; reading?: boolean; media?: Media; error?: string; code?: BridgeCode; detail?: string; quality?: number; /** A result's identity (resultKey): what it is, not where it sits. */ rid?: string; }

const sep = ' · ';

/** Localized text as markup: each Latin run (Chrome, VPN, DRM, Cmd+Shift+G) is isolated, so Arabic punctuation and brackets next to it keep their place. */
export function isolate(text: string | undefined): React.ReactNode {
  if (!text) return text;
  const pieces = text.split(/([A-Za-z][A-Za-z0-9+._-]*(?: [A-Za-z][A-Za-z0-9+._-]*)*)/);
  if (pieces.length === 1) return text;
  return pieces.map((piece, index) => index % 2 === 1 ? <bdi key={index}>{piece}</bdi> : piece);
}

/** A line of short parts. Each part is isolated, so a Latin run (MP4, 850 KB/s, a site) never reorders with the Arabic around it. */
function Parts({ parts, className }: { parts: string[]; className?: string }) {
  return <span className={className}>{parts.map((part, index) => <React.Fragment key={index}>{index > 0 && sep}<bdi>{part}</bdi></React.Fragment>)}</span>;
}
const fmtLabel = (format: Format) => format === 'mp3' ? 'MP3' : 'MP4';

function Thumbnail({ src, audio }: { src?: string; audio: boolean }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  return <div className="thumb" aria-hidden="true">{src && !failed ? <img src={src} alt="" referrerPolicy="no-referrer" onError={() => setFailed(true)} /> : audio ? <Headphones size={22} /> : <Video size={22} />}</div>;
}

export function ProgressBar({ value, label, quiet }: { value: number; label: string; quiet?: boolean }) {
  const p = percent(value);
  return <span className={quiet ? 'bar quiet' : 'bar'} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={p} aria-label={label}><span style={{ inlineSize: `${p}%` }} /></span>;
}

/** Same anatomy for every row: thumbnail, title, one meta line, one status line, actions. Only a player or Details adds height. */
function Row({ id, state, thumb, audio, title, meta, status, actions, primary, after }: { id: string; state: string; thumb?: string; audio: boolean; title: string; meta: string[]; status: React.ReactNode; actions: React.ReactNode; primary?: () => void; after?: React.ReactNode }) {
  return <li className={`row row-${state}`} data-row={id} tabIndex={0} aria-label={title} onKeyDown={event => { if (event.key === 'Enter' && event.target === event.currentTarget && primary) { event.preventDefault(); primary(); } }}>
    <div className="row-main">
      <Thumbnail src={thumb} audio={audio} />
      <div className="row-body">
        <strong className="row-title" title={title} dir="auto">{title}</strong>
        <span className="row-meta" title={meta.join(sep)}><Parts parts={meta} /></span>
        <div className="row-status">{status}</div>
      </div>
      <div className="row-actions">{actions}</div>
    </div>
    {after}
  </li>;
}

function IconButton({ label, onClick, children, className = '' }: { label: string; onClick: () => void; children: React.ReactNode; className?: string }) {
  return <button type="button" className={`icon-button ${className}`} aria-label={label} title={label} onClick={onClick}>{children}</button>;
}

/** Opens or closes Details. The sentence itself is always shown whole in the row, so Details never repeats it. */
function useDetails() {
  const [details, setDetails] = useState(false);
  return [details, () => setDetails(open => !open)] as const;
}

function Details({ error, detail, act }: { error?: string; detail?: string; act: Act }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => { if (!copied) return; const timer = setTimeout(() => setCopied(false), 1600); return () => clearTimeout(timer); }, [copied]);
  const text = [error, detail].filter(Boolean).join('\n\n');
  return <div className="row-extra details">
    {detail && <pre dir="ltr">{detail}</pre>}
    <button type="button" className="text-button" onClick={() => void act(async () => { await window.desktop.copyText(text); setCopied(true); })}>{copied ? <Check size={15} /> : <Copy size={15} />}<span aria-live="polite">{copied ? t('copied') : t('copy')}</span></button>
  </div>;
}

function Player({ job, url, onClose }: { job: Job; url: string; onClose: () => void }) {
  const [error, setError] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const title = prettyTitle(job.title);
  useEffect(() => {
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    ref.current?.closest('li')?.scrollIntoView({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' });
  }, []);
  return <div ref={ref} className={`row-extra player player-${job.format}`} onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); onClose(); } }}>
    {error ? <p className="player-error" role="alert">{t('player-failed')}</p>
      : job.format === 'mp3' ? <audio aria-label={t('audio-player', { title })} controls autoPlay preload="metadata" src={url} onError={() => setError(true)} />
      : <video aria-label={t('video-player', { title })} controls autoPlay playsInline preload="metadata" src={url} onError={() => setError(true)} />}
  </div>;
}

/** Ticks once a second while a row counts down, so "Trying again in 30 s" stays true. */
function useNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { if (!active) return; const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, [active]);
  return now;
}

export function JobRow({ job, act, previewUrl, onPreview, onSignIn }: { job: Job; act: Act; previewUrl?: string; onPreview: () => void; onSignIn: () => void }) {
  const [details, toggleDetails] = useDetails();
  const now = useNow(job.status === 'reconnecting');
  const title = prettyTitle(job.title);
  const audio = job.format === 'mp3';
  const recording = Boolean(job.live) && job.status === 'downloading';
  const quality = audio ? t('kbps', { rate: job.quality }) : job.quality ? t('height', { height: job.quality }) : t('best');
  const meta = [job.site, job.live ? t('live') : duration(job.duration), fmtLabel(job.format), quality].filter((part): part is string => Boolean(part));
  const id = job.jobId;
  const pause = () => void act(() => window.desktop.pause(id));
  const cancel = () => void act(() => window.desktop.cancel(id));
  const removeRow = () => void act(() => window.desktop.removeJob(id));
  const retry = () => void act(() => window.desktop.retry(id));
  const reveal = () => void act(() => window.desktop.reveal(id));
  let status: React.ReactNode, actions: React.ReactNode, primary: (() => void) | undefined, state: string = job.status;
  const cancelButton = <IconButton label={t('aria-cancel', { title })} onClick={cancel}><X size={18} /></IconButton>;
  const removeButton = <IconButton label={t('aria-remove', { title })} onClick={removeRow}><X size={18} /></IconButton>;
  // The engine could not stop this job's tool: a cancelled, paused or recording row says so (and that a restart fixes it).
  const stuck = stopFailedText(job);
  const stuckStatus = stuck && <span className="status-text danger"><CircleAlert size={15} /><span className="clip" title={stuck}>{isolate(stuck)}</span></span>;
  if (recording) {
    state = 'recording';
    status = stuckStatus || <span className="status-text"><span className="rec-dot" aria-hidden="true" /><Parts className="clip" parts={[t('recording'), clock(job.elapsed), job.bytes ? sizeText(t, job.bytes) : ''].filter(Boolean)} /></span>;
    primary = () => void act(() => window.desktop.stop(id));
    actions = <button type="button" className="button stop" aria-label={t('aria-stop', { title })} onClick={primary}><Square size={14} />{t('stop')}</button>;
  } else if (job.status === 'queued') {
    status = <span className="status-text muted"><span className="clip">{t('queued')}</span></span>;
    actions = cancelButton;
  } else if (job.status === 'downloading') {
    status = <><ProgressBar value={job.progress} label={t('percent', { percent: percent(job.progress) })} /><span className="status-text"><Parts className="clip" parts={progressParts(t, job)} /></span></>;
    primary = pause;
    actions = <><IconButton label={t('aria-pause', { title })} onClick={pause}><Pause size={18} /></IconButton>{cancelButton}</>;
  } else if (job.status === 'reconnecting') {
    const seconds = retrySeconds(job.retryAt, now);
    status = <span className="status-text amber"><WifiOff size={15} /><span className="clip">{seconds ? t('reconnecting', { time: unitText(seconds, 'second') }) : t('reconnecting-now')}</span></span>;
    primary = pause;
    actions = <><IconButton label={t('aria-pause', { title })} onClick={pause}><Pause size={18} /></IconButton>{cancelButton}</>;
  } else if (job.status === 'waiting' || job.status === 'converting') {
    const known = job.status === 'converting' && !job.live && job.progress > 0;
    status = known
      ? <><ProgressBar value={job.progress} label={t('finishing-percent', { percent: percent(job.progress) })} /><span className="status-text"><span className="clip">{t('finishing-percent', { percent: percent(job.progress) })}</span></span></>
      : <span className="status-text"><LoaderCircle className="spin" size={15} /><span className="clip">{job.live ? t('saving-recording') : t('finishing')}</span></span>;
    actions = job.live ? null : cancelButton;
  } else if (job.status === 'paused' || (job.status === 'interrupted' && !(job.live && !job.resumable))) {
    state = 'paused';
    status = job.live ? <span className="status-text muted"><span className="clip">{job.error ? isolate(job.error) : t('paused-at', { percent: percent(job.progress) })}</span></span> : <><ProgressBar quiet value={job.progress} label={t('paused-at', { percent: percent(job.progress) })} />{stuckStatus || <span className="status-text muted"><span className="clip">{t('paused-at', { percent: percent(job.progress) })}</span></span>}</>;
    primary = retry;
    actions = <><button type="button" className="button outline" aria-label={t('aria-resume', { title })} onClick={retry}><RotateCcw size={15} />{job.live ? t('save-recording') : t('resume')}</button>{cancelButton}</>;
  } else if (job.status === 'cancelled') {
    status = stuckStatus || <span className="status-text muted"><span className="clip">{t('cancelled')}</span></span>;
    primary = job.live ? undefined : retry;
    actions = <>{!job.live && <button type="button" className="button outline" aria-label={t('aria-retry', { title })} onClick={retry}><RotateCcw size={15} />{t('retry')}</button>}{removeButton}</>;
  } else if (job.status === 'done') {
    status = <span className="status-text success"><Check size={15} /><span className="clip">{job.bytes ? t('saved-size', { size: ltr(sizeText(t, job.bytes)) }) : t('saved')}</span></span>;
    primary = onPreview;
    actions = <><button type="button" className="button text" aria-expanded={Boolean(previewUrl)} aria-label={previewUrl ? t('aria-close-player', { title }) : t(audio ? 'aria-listen' : 'aria-play', { title })} onClick={onPreview}>{previewUrl ? <X size={16} /> : audio ? <Headphones size={16} /> : <Play size={16} />}{previewUrl ? t('close-player') : t(audio ? 'listen' : 'play')}</button><IconButton label={t('aria-folder', { title })} onClick={reveal}><FolderOpen size={18} /></IconButton></>;
  } else {
    // Failed, or an interrupted recording that cannot be saved.
    state = 'error';
    const canRetry = !job.live || job.resumable;
    primary = canRetry ? retry : undefined;
    status = <span className="status-text danger"><CircleAlert size={15} /><span className="clip" title={job.error}>{isolate(job.error)}</span><button type="button" className="link" aria-expanded={Boolean(details)} aria-label={t('aria-details', { title })} onClick={toggleDetails}>{details ? t('hide-details') : t('details')}</button></span>;
    actions = <>
      {job.code === 'needs-session' && <button type="button" className="button text" onClick={onSignIn}>{t('sign-in-action')}</button>}
      {canRetry && <button type="button" className="button outline" aria-label={t(job.resumable ? 'aria-resume' : 'aria-retry', { title })} onClick={retry}><RotateCcw size={15} />{job.live ? t('save-recording') : job.resumable ? t('resume') : t('retry')}</button>}
      {removeButton}
    </>;
  }
  const after = previewUrl && job.status === 'done' ? <Player key={previewUrl} job={job} url={previewUrl} onClose={onPreview} /> : details && state === 'error' ? <Details error={job.error} detail={job.detail} act={act} /> : undefined;
  return <Row id={id} state={state} thumb={job.thumbnail} audio={audio} title={title} meta={meta} status={status} actions={actions} primary={primary} after={after} />;
}

const AUDIO_RATES = [320, 256, 192, 128];

/** The quality chips of a checked link, each with its size when it is known. */
function Chips({ draft, format, onPick }: { draft: Draft; format: Format; onPick: (quality: number) => void }) {
  const media = draft.media!;
  const options = format === 'mp3'
    ? AUDIO_RATES.map(rate => ({ value: rate, label: t('kbps', { rate }), size: media.duration && !media.isLive ? media.duration * rate * 125 : undefined }))
    : [...new Set(media.heights)].sort((a, b) => b - a).map(height => ({ value: height, label: t('height', { height }), size: media.sizes?.[String(height)] }));
  const ref = useRef<HTMLDivElement>(null);
  if (!options.length) return <span className="status-text muted">{format === 'mp4' ? t('best') : ''}</span>;
  const move = (event: React.KeyboardEvent) => {
    const keys = ['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'];
    if (!keys.includes(event.key)) return;
    event.preventDefault();
    const rtl = getComputedStyle(event.currentTarget).direction === 'rtl';
    const forward = event.key === 'ArrowDown' || event.key === (rtl ? 'ArrowLeft' : 'ArrowRight');
    const index = options.findIndex(option => option.value === draft.quality);
    const next = options[(index + (forward ? 1 : options.length - 1)) % options.length];
    onPick(next.value);
    requestAnimationFrame(() => (ref.current?.querySelector('[aria-checked="true"]') as HTMLElement | null)?.focus());
  };
  return <div ref={ref} className="chips" role="radiogroup" aria-label={t('quality-choice', { title: prettyTitle(media.title) })} onKeyDown={move}>
    {options.map(option => {
      const on = option.value === draft.quality;
      return <button type="button" key={option.value} role="radio" aria-checked={on} tabIndex={on ? 0 : -1} className={on ? 'chip on' : 'chip'} onClick={() => onPick(option.value)}>
        <bdi>{option.label}</bdi>{option.size ? <bdi className="size">{sizeText(t, option.size)}</bdi> : null}
      </button>;
    })}
  </div>;
}

export function DraftRow({ draft, format, onPick, onStart, onRemove, onRetry, onSignIn, act }: { draft: Draft; format: Format; onPick: (quality: number) => void; onStart: () => void; onRemove: () => void; onRetry: () => void; onSignIn: () => void; act: Act }) {
  const [details, toggleDetails] = useDetails();
  const media = draft.media;
  const title = media ? prettyTitle(media.title) : draft.url;
  const audio = format === 'mp3' || Boolean(media && !media.hasVideo);
  const remove = <IconButton label={t('aria-remove', { title })} onClick={onRemove}><X size={18} /></IconButton>;
  if (draft.state === 'checking') {
    let host = draft.url; try { host = new URL(draft.url).host.replace(/^www\./, ''); } catch { /* shown as typed */ }
    return <Row id={draft.key} state="checking" audio={format === 'mp3'} title={draft.url} meta={[host]} status={<span className="status-text muted"><LoaderCircle className="spin" size={15} /><span className="clip">{t(draft.reading ? 'reading-page' : 'checking')}</span></span>} actions={remove} />;
  }
  if (draft.state === 'failed') {
    let host = draft.url; try { host = new URL(draft.url).host.replace(/^www\./, ''); } catch { /* shown as typed */ }
    return <Row id={draft.key} state="error" audio={format === 'mp3'} title={draft.url} meta={[host]} primary={onRetry}
      status={<span className="status-text danger"><CircleAlert size={15} /><span className="clip" title={draft.error}>{isolate(draft.error)}</span><button type="button" className="link" aria-expanded={Boolean(details)} aria-label={t('aria-details', { title })} onClick={toggleDetails}>{details ? t('hide-details') : t('details')}</button></span>}
      actions={<>{draft.code === 'needs-session' && <button type="button" className="button text" onClick={onSignIn}>{t('sign-in-action')}</button>}<button type="button" className="button outline" aria-label={t('aria-retry', { title })} onClick={onRetry}><RotateCcw size={15} />{t('retry')}</button>{remove}</>}
      after={details ? <Details error={draft.error} detail={draft.detail} act={act} /> : undefined} />;
  }
  const live = Boolean(media!.isLive);
  const kind = !media!.hasVideo ? t('sound-only') : format === 'mp4' && !media!.hasAudio ? t('no-sound') : undefined;
  const meta = [media!.site, live ? t('live-note') : duration(media!.duration), kind].filter((part): part is string => Boolean(part));
  const startLabel = live ? t('record') : t('download');
  return <Row id={draft.key} state={live ? 'ready-live' : 'ready'} thumb={media!.thumbnail} audio={audio} title={title} meta={meta} primary={onStart}
    status={<Chips draft={draft} format={media!.hasVideo ? format : 'mp3'} onPick={onPick} />}
    actions={<><button type="button" className="button primary" aria-label={t(live ? 'aria-record' : 'aria-download', { title })} onClick={onStart}>{live && <span className="rec-dot light" aria-hidden="true" />}{startLabel}</button>{remove}</>} />;
}

/** The quality a ready row starts with: the remembered default, or the nearest available at or below it. */
export function defaultQuality(media: Media, format: Format, video: number, audio: number): number {
  if (format === 'mp3' || !media.hasVideo) return audio;
  return pickQuality(media.heights, video);
}

export { isRunning };
