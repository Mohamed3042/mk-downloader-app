import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ArrowDownToLine, CircleAlert, ClipboardPaste, Folder, FolderOpen, Headphones, Info, LoaderCircle, Puzzle, RotateCcw, Search, Settings as Gear, Video, X } from 'lucide-react';
import '@fontsource-variable/manrope';
import '@fontsource-variable/source-sans-3';
import './style.css';
import { setLocale, t } from './strings';
import { autoRows, folderLabel, isFinished, isRunning, linksIn, nextAutoStart, prettyTitle, resultKey, retryStarts, sortJobs } from './format';
import { DraftRow, JobRow, Select, defaultQuality, isolate, type Draft } from './rows';
import { SettingsSheet, SetupSheet, type SettingsSection } from './sheets';
import type { AppInfo, AuthStatus, CheckResult, BrowserStatus, EngineStatus, Format, Job, Settings, Snapshot } from './types';

const VIDEO_QUALITIES = [0, 2160, 1440, 1080, 720, 480, 360];
const AUDIO_QUALITIES = [320, 256, 192, 128];
/** Format and default quality are the window's own memory (the main process has no setting for them). */
const remembered = <V,>(key: string, fallback: V, valid: (value: unknown) => boolean): V => { try { const value = JSON.parse(localStorage.getItem(key) ?? 'null'); return valid(value) ? value : fallback; } catch { return fallback; } };
const remember = (key: string, value: unknown) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* Forgotten next launch, nothing else. */ } };
/** An IPC rejection arrives as "Error invoking remote method 'x': Error: <sentence>"; the sentence is already in the user's language. */
const errorText = (error: unknown) => String(error instanceof Error ? error.message : error).replace(/^Error invoking remote method '[^']+': /, '').replace(/^(Error: )+/, '');
const isTextField = (target: EventTarget | null) => target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));

type Sheet = { kind: 'setup' } | { kind: 'settings'; section?: SettingsSection } | null;
let draftSeq = 0;
// Unique across window loads: the main process keeps check state that outlives a closed window.
const loadId = Math.random().toString(36).slice(2, 8);

function App() {
  const [snapshot, setSnapshot] = useState<Snapshot>({ jobs: [], directory: '' });
  const [settings, setSettings] = useState<Settings | null>(null);
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [browser, setBrowser] = useState<BrowserStatus | null>(null);
  const [auth, setAuth] = useState<AuthStatus | null>(null);
  const [engine, setEngine] = useState<EngineStatus | null>(null);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [field, setField] = useState('');
  const [hint, setHint] = useState<'not-a-link' | 'clipboard-empty' | null>(null);
  const [format, setFormatState] = useState<Format>(() => remembered('mk.format', 'mp4', v => v === 'mp4' || v === 'mp3'));
  const [video, setVideoState] = useState<number>(() => remembered('mk.video', 0, v => VIDEO_QUALITIES.includes(v as number)));
  const [audio, setAudioState] = useState<number>(() => remembered('mk.audio', 192, v => AUDIO_QUALITIES.includes(v as number)));
  const [sheet, setSheet] = useState<Sheet>(null);
  const [preview, setPreview] = useState<{ id: string; url: string } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [startupDismissed, setStartupDismissed] = useState<string | null>(null);
  const [engineNotice, setEngineNotice] = useState<string | null>(null);
  const [rechecking, setRechecking] = useState(false);
  const [dropping, setDropping] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const latest = useRef({ format, video, audio, afterPaste: 'ask' as Settings['afterPaste'], sheetOpen: false });
  latest.current = { format, video, audio, afterPaste: settings?.afterPaste ?? 'ask', sheetOpen: sheet !== null };
  const engineVersion = useRef<string | null>(null);
  const field$ = useRef<HTMLTextAreaElement>(null);
  // Rows the user removed with the Remove button: a check that has not started yet is skipped, and a finished one starts nothing.
  const removed = useRef<Set<string>>(new Set());
  // Results (by resultKey) that were removed or already started: an auto start never starts them again.
  const handled = useRef<Set<string>>(new Set());

  // The language and platform are read by t() during this render and by every child.
  const lang = settings?.language ?? 'en';
  setLocale(lang, info?.platform ?? 'win');
  useEffect(() => { document.documentElement.lang = lang; document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr'; }, [lang]);

  const act = async (fn: () => Promise<unknown>) => { try { await fn(); } catch (error) { setActionError(errorText(error)); } };

  useEffect(() => {
    const d = window.desktop;
    const stops = [
      d.onChange(setSnapshot),
      d.onBrowserChange(setBrowser),
      d.onCheckStatus(({ key }) => setDrafts(previous => previous.map(draft => draft.key === key && draft.state === 'checking' ? { ...draft, reading: true } : draft))),
      d.onSettingsChange(setSettings),
      d.onEngineChange(status => {
        if (engineVersion.current && status.version !== engineVersion.current && !status.error && !status.checking) setEngineNotice(status.version);
        if (!status.checking) engineVersion.current = status.version;
        setEngine(status);
      })
    ];
    const fail = (error: unknown) => setActionError(errorText(error));
    d.snapshot().then(setSnapshot, fail);
    d.settings().then(setSettings, fail);
    d.appInfo().then(setInfo, fail);
    d.browserStatus().then(setBrowser, fail);
    d.authStatus().then(setAuth, fail);
    d.engineStatus().then(status => { engineVersion.current = status.version; setEngine(status); }, fail);
    return () => stops.forEach(stop => stop());
  }, []);

  // Status changes are announced once, politely; progress ticks are not.
  const seen = useRef<Map<string, string>>(new Map());
  useEffect(() => {
    const words: Partial<Record<Job['status'], string>> = { done: t('saved'), cancelled: t('cancelled'), paused: t('paused'), queued: t('queued') };
    const said: string[] = [];
    for (const job of snapshot.jobs) {
      const before = seen.current.get(job.jobId);
      if (before !== undefined && before !== job.status) {
        const word = job.status === 'error' ? job.error : words[job.status];
        if (word) said.push(`${prettyTitle(job.title)}: ${word}`);
      }
      seen.current.set(job.jobId, job.status);
    }
    if (said.length) setAnnouncement(said.join('. '));
  }, [snapshot]);

  const replaceDraft = (key: string, next: Draft[]) => setDrafts(previous => { const index = previous.findIndex(d => d.key === key); if (index < 0) return previous; const copy = [...previous]; copy.splice(index, 1, ...next.filter(n => !previous.some(p => p.key === n.key && p.key !== key))); return copy; });
  const removeDraft = (key: string) => setDrafts(previous => previous.filter(d => d.key !== key));

  async function start(media: NonNullable<Draft['media']>, quality: number, key: string, rid?: string) {
    const chosen: Format = media.hasVideo ? latest.current.format : 'mp3';
    try { await window.desktop.enqueue([{ media, format: chosen, quality }]); if (rid) handled.current.add(rid); removeDraft(key); }
    // The failed row keeps its media and quality: its Retry starts exactly this result again.
    catch (error) { replaceDraft(key, [{ key, url: media.url, state: 'failed', media, quality, rid, error: errorText(error) }]); }
  }

  async function check(draft: Draft) {
    if (removed.current.has(draft.key)) return;
    const result = await window.desktop.check(draft.url, draft.key).catch((error): CheckResult => ({ ok: false, error: errorText(error) }));
    if (removed.current.has(draft.key)) return;
    if (!result.ok) { replaceDraft(draft.key, [{ ...draft, state: 'failed', error: result.error, code: result.code, detail: result.detail }]); return; }
    if (!result.media.length) { replaceDraft(draft.key, [{ ...draft, state: 'failed', error: t('nothing-here') }]); return; }
    const { format: f, video: v, audio: a, afterPaste } = latest.current;
    const ready: Draft[] = result.media.map((media, index) => ({ key: index ? `${draft.key}-${index}` : draft.key, rid: resultKey(draft.key, media), url: draft.url, state: 'ready', media, quality: defaultQuality(media, f, v, a) }));
    if (afterPaste === 'auto') {
      // One list for the rows shown and the rows started: a result removed or started earlier is neither put back nor started.
      const shown = autoRows(ready, draft.key, removed.current, handled.current);
      replaceDraft(draft.key, shown.map(r => ({ ...r, state: 'checking' })));
      // Each result is checked just before it starts, by what it is (not its place): a removed one is skipped and the others still start.
      const ids = shown.map(item => item.rid!);
      for (let i = nextAutoStart(ids, 0, handled.current); i >= 0; i = nextAutoStart(ids, i + 1, handled.current)) await start(shown[i].media!, shown[i].quality!, shown[i].key, shown[i].rid);
    } else replaceDraft(draft.key, ready);
  }

  /** One check at a time, so a browser panel checking at the same moment never finds the slots full; each link has its own row from the start. */
  async function checkAll(list: Draft[]) {
    for (const draft of list) await check(draft);
  }

  function submit(text: string): boolean {
    const links = linksIn(text);
    if (!links.length) { setHint(text.trim() ? 'not-a-link' : 'clipboard-empty'); return false; }
    setHint(null); setField('');
    const fresh: Draft[] = links.map(url => ({ key: `d${loadId}-${++draftSeq}`, url, state: 'checking' }));
    setDrafts(previous => [...fresh, ...previous]);
    void checkAll(fresh);
    return true;
  }
  const pasteFromClipboard = () => void act(async () => { submit(await window.desktop.readClipboard()); });

  // Ctrl/Cmd+V anywhere outside a text field, and a link dropped on the window, do what Paste does.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (latest.current.sheetOpen || isTextField(event.target)) return;
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'v') { event.preventDefault(); pasteFromClipboard(); }
    };
    const carriesText = (event: DragEvent) => Boolean(event.dataTransfer && [...event.dataTransfer.types].some(type => type === 'text/uri-list' || type === 'text/plain'));
    const over = (event: DragEvent) => { if (latest.current.sheetOpen || !carriesText(event)) return; event.preventDefault(); setDropping(true); };
    const leave = (event: DragEvent) => { if (!event.relatedTarget) setDropping(false); };
    const drop = (event: DragEvent) => {
      setDropping(false);
      if (latest.current.sheetOpen || !carriesText(event)) return;
      event.preventDefault();
      submit(event.dataTransfer!.getData('text/uri-list') || event.dataTransfer!.getData('text/plain'));
    };
    window.addEventListener('keydown', onKey); window.addEventListener('dragover', over); window.addEventListener('dragleave', leave); window.addEventListener('drop', drop);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('dragover', over); window.removeEventListener('dragleave', leave); window.removeEventListener('drop', drop); };
  }, []);

  const redefault = (f: Format, v: number, a: number) => setDrafts(previous => previous.map(d => d.state === 'ready' && d.media ? { ...d, quality: defaultQuality(d.media, f, v, a) } : d));
  const setFormat = (f: Format) => { setFormatState(f); remember('mk.format', f); redefault(f, video, audio); };
  const setDefaultQuality = (value: number) => {
    if (format === 'mp3') { setAudioState(value); remember('mk.audio', value); redefault(format, video, value); }
    else { setVideoState(value); remember('mk.video', value); redefault(format, value, audio); }
  };

  const connected = Boolean(browser && (browser.chrome || browser.edge || browser.others));
  const showSetupCard = Boolean(browser && settings && !connected && !settings.setupDismissed);
  const jobs = sortJobs(snapshot.jobs);
  const resumable = snapshot.jobs.filter(j => j.status === 'paused' || (j.status === 'interrupted' && !(j.live && !j.resumable))).length;
  const finishedCount = snapshot.jobs.filter(isFinished).length;
  const rowCount = drafts.length + jobs.length;
  const startup = snapshot.startupError && snapshot.startupError !== startupDismissed ? snapshot.startupError : null;
  const togglePreview = (job: Job) => void act(async () => { if (preview?.id === job.jobId) { setPreview(null); return; } setPreview({ id: job.jobId, url: await window.desktop.preview(job.jobId) }); });
  const openSettings = (section?: SettingsSection) => setSheet({ kind: 'settings', section });
  const pillLabel = browser?.chrome && !browser.edge && !browser.others ? t('pill-chrome') : browser?.edge && !browser.chrome && !browser.others ? t('pill-edge') : t('pill-browser');

  return <div className={dropping ? 'app dropping' : 'app'}>
    <header className="top">
      <div className="brand"><span className="mark" aria-hidden="true"><ArrowDownToLine size={17} strokeWidth={2.2} /></span><span className="wordmark">{t('app-name')}</span></div>
      <div className="top-end">
        {browser && (connected
          ? <button type="button" className="pill ok" onClick={() => openSettings('browser')}><span className="dot" aria-hidden="true" />{pillLabel}</button>
          : <button type="button" className="pill add" onClick={() => setSheet({ kind: 'setup' })}><Puzzle size={16} />{t('pill-add')}</button>)}
        <button type="button" className="icon-button gear" aria-label={t('settings')} title={t('settings')} onClick={() => openSettings()}><Gear size={20} /></button>
      </div>
    </header>

    <section className="addbar" aria-label={t('field-label')}>
      <div className="field-row">
        <div className={hint ? 'field has-hint' : 'field'}>
          <label className="sr-only" htmlFor="link">{t('field-label')}</label>
          <textarea id="link" ref={field$} dir={field ? 'ltr' : undefined} value={field} rows={Math.min(4, Math.max(1, field.split('\n').length))} placeholder={t('field-placeholder')} spellCheck={false} autoComplete="off" aria-describedby={hint ? 'link-hint' : undefined}
            onChange={event => { setField(event.target.value); if (hint) setHint(null); }}
            onPaste={event => { if (field.trim()) return; const text = event.clipboardData.getData('text'); if (linksIn(text).length) { event.preventDefault(); submit(text); } }}
            onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); if (field.trim()) submit(field); else pasteFromClipboard(); } }} />
          {hint && <p id="link-hint" className="hint" role="status">{t(hint)}</p>}
        </div>
        <button type="button" className="button primary big" onClick={() => field.trim() ? submit(field) : pasteFromClipboard()}>{field.trim() ? <><Search size={18} />{t('check')}</> : <><ClipboardPaste size={18} />{t('paste')}</>}</button>
      </div>
            <div className="options">
        <div className="segmented" role="group" aria-label={t('format-label')}>
          <button type="button" aria-label={`${t('format-video')} MP4`} aria-pressed={format === 'mp4'} onClick={() => setFormat('mp4')}><Video size={17} />{t('format-video')}<span className="code">MP4</span></button>
          <button type="button" aria-label={`${t('format-audio')} MP3`} aria-pressed={format === 'mp3'} onClick={() => setFormat('mp3')}><Headphones size={17} />{t('format-audio')}<span className="code">MP3</span></button>
        </div>
        <label className="quality">
          <span>{format === 'mp3' ? t('sound-quality') : t('picture-quality')}</span>
          <Select value={format === 'mp3' ? audio : video} onChange={event => setDefaultQuality(Number(event.target.value))}>
            {(format === 'mp3' ? AUDIO_QUALITIES : VIDEO_QUALITIES).map(q => <option key={q} value={q}>{format === 'mp3' ? t('kbps', { rate: q }) : q ? t('height', { height: q }) : t('best')}</option>)}
          </Select>
        </label>
        <div className="save-to">
          <Folder size={17} aria-hidden="true" />
          <span className="label">{t('save-to')}</span>
          <span className="folder" title={snapshot.directory} dir="auto">{snapshot.directory ? folderLabel(snapshot.directory) : t('folder-loading')}</span>
          <button type="button" className="button text" onClick={() => void act(() => window.desktop.chooseFolder())}>{t('change')}</button>
        </div>
      </div>
    </section>

    {(actionError || startup || engineNotice) && <div className={actionError || startup ? 'notice problem' : 'notice'} role={actionError || startup ? 'alert' : 'status'}>
      {actionError || startup ? <CircleAlert size={18} /> : <Info size={18} />}
      <p>{isolate(actionError ?? startup ?? t('engine-updated', { version: engineNotice! }))}</p>
      {!actionError && startup && <button type="button" className="button outline small" disabled={rechecking} onClick={() => void act(async () => { setRechecking(true); try { setSnapshot(await window.desktop.recheckTools()); } finally { setRechecking(false); } })}>{rechecking ? <LoaderCircle className="spin" size={15} /> : <RotateCcw size={15} />}{t('check-again')}</button>}
      <button type="button" className="icon-button small" aria-label={t('dismiss')} title={t('dismiss')} onClick={() => { if (actionError) setActionError(null); else if (startup) setStartupDismissed(startup); else setEngineNotice(null); }}><X size={17} /></button>
    </div>}

    {showSetupCard && <div className="setup-card">
      <span className="setup-icon" aria-hidden="true"><Puzzle size={19} /></span>
      <p>{t('setup-card')}</p>
      <button type="button" className="button outline small" onClick={() => setSheet({ kind: 'setup' })}>{t('set-it-up')}</button>
      <button type="button" className="icon-button small" aria-label={t('dismiss')} title={t('dismiss')} onClick={() => void act(async () => setSettings(await window.desktop.setSettings({ setupDismissed: true })))}><X size={17} /></button>
    </div>}

    <section className="list" aria-labelledby="list-title">
      <div className="list-head">
        <h2 id="list-title">{t('downloads')}{rowCount > 0 && <span className="count">{rowCount}</span>}</h2>
        <div className="list-actions">
          {resumable >= 2 && <button type="button" className="button text" onClick={() => void act(() => window.desktop.resumeAll())}>{t('resume-all')}</button>}
          {finishedCount > 0 && <button type="button" className="button text" onClick={() => void act(() => window.desktop.clearHistory())}>{t('clear-finished')}</button>}
          <button type="button" className="button text" onClick={() => void act(() => window.desktop.reveal())}><FolderOpen size={16} />{t('open-folder')}</button>
        </div>
      </div>
      <div className="scroller">
        {rowCount === 0
          ? <div className="empty"><p className="empty-title">{t('empty-title')}</p><p className="empty-body">{t('empty-body')}</p><p className="empty-sites">{t('empty-sites')}</p></div>
          : <ul className="rows">
            {drafts.map(draft => <DraftRow key={draft.key} draft={draft} format={format} act={act}
              onPick={quality => setDrafts(previous => previous.map(d => d.key === draft.key ? { ...d, quality } : d))}
              onStart={() => void start(draft.media!, draft.quality ?? 0, draft.key, draft.rid)}
              onRemove={() => { removed.current.add(draft.key); if (draft.rid) handled.current.add(draft.rid); if (draft.state === 'checking') void window.desktop.cancelCheck(draft.key).catch(() => {}); removeDraft(draft.key); }}
              onRetry={() => {
                // A failed start restarts its own result; only a failed check reads the link again.
                if (retryStarts(draft)) { replaceDraft(draft.key, [{ ...draft, state: 'checking', error: undefined, code: undefined, detail: undefined }]); void start(draft.media!, draft.quality ?? 0, draft.key, draft.rid); return; }
                const again: Draft = { key: draft.key, url: draft.url, state: 'checking' }; replaceDraft(draft.key, [again]); void check(again);
              }}
              onSignIn={() => openSettings('sign-in')} />)}
            {jobs.map(job => <JobRow key={job.jobId} job={job} act={act} previewUrl={preview?.id === job.jobId ? preview.url : undefined} onPreview={() => togglePreview(job)} onSignIn={() => openSettings('sign-in')} />)}
          </ul>}
      </div>
    </section>
    <p className="sr-only" aria-live="polite">{announcement}</p>

    {sheet?.kind === 'setup' && browser && <SetupSheet browser={browser} platform={info?.platform ?? 'win'} act={act} onClose={() => setSheet(null)} />}
    {sheet?.kind === 'settings' && settings && browser && <SettingsSheet section={sheet.section} settings={settings} browser={browser} auth={auth} engine={engine} info={info} directory={snapshot.directory} act={act}
      onSettings={setSettings} onBrowser={setBrowser} onAuth={setAuth} onEngine={setEngine} onSetup={() => setSheet({ kind: 'setup' })} onClose={() => setSheet(null)} />}
  </div>;
}

createRoot(document.getElementById('root')!).render(<App />);
