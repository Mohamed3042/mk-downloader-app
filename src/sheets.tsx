import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Check, Copy, ExternalLink, FolderOpen, LoaderCircle, RefreshCw, X } from 'lucide-react';
import { currentLang, t, type StringKey } from './strings';
import { folderLabel, shortDate } from './format';
import { AddressDrawing, DragDrawing, SwitchDrawing } from './drawings';
import { Select, isolate, type Act } from './rows';
import type { AppInfo, AuthStatus, BrowserStatus, EngineStatus, Settings } from './types';

export type SettingsSection = 'general' | 'browser' | 'sign-in' | 'engine' | 'about';

/** A sheet over the window: scrim, Esc and × close it, focus goes back to the control that opened it. */
function Sheet({ title, onClose, children, footer, className = '' }: { title: string; onClose: () => void; children: React.ReactNode; footer?: React.ReactNode; className?: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useLayoutEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = ref.current!;
    dialog.showModal();
    return () => { if (dialog.open) dialog.close(); if (opener?.isConnected) opener.focus(); };
  }, []);
  return <dialog ref={ref} className={`sheet ${className}`} aria-labelledby={titleId} onCancel={event => { event.preventDefault(); onClose(); }} onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="sheet-inner">
      <div className="sheet-head"><h2 id={titleId}>{title}</h2><button type="button" className="icon-button" aria-label={t('close')} title={t('close')} onClick={onClose}><X size={20} /></button></div>
      <div className="sheet-body">{children}</div>
      {footer && <div className="sheet-foot">{footer}</div>}
    </div>
  </dialog>;
}

function CopyButton({ copy, label, act }: { copy: () => Promise<void>; label: string; act: Act }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => { if (!copied) return; const timer = setTimeout(() => setCopied(false), 1600); return () => clearTimeout(timer); }, [copied]);
  return <button type="button" className="button text copy" aria-label={label} onClick={() => void act(async () => { await copy(); setCopied(true); })}>{copied ? <Check size={15} /> : <Copy size={15} />}<span aria-live="polite">{copied ? t('copied') : t('copy')}</span></button>;
}

function Switch({ label, hint, checked, onChange, note }: { label: string; hint?: string; checked: boolean; onChange: (on: boolean) => void; note?: string }) {
  return <label className="switch-row">
    <span className="switch-text"><strong>{label}</strong>{hint && <span>{hint}</span>}{note && <span className="amber">{note}</span>}</span>
    <input type="checkbox" role="switch" checked={checked} onChange={event => onChange(event.target.checked)} />
    <span className="switch" aria-hidden="true" />
  </label>;
}

type Which = 'chrome' | 'edge' | 'brave' | 'other';
const ADDRESS: Record<Which, string> = { chrome: 'chrome://extensions', edge: 'edge://extensions', brave: 'brave://extensions', other: 'chrome://extensions' };

export function SetupSheet({ browser, platform, act, onClose }: { browser: BrowserStatus; platform: 'win' | 'mac'; act: Act; onClose: () => void }) {
  const [which, setWhich] = useState<Which>(browser.edge && !browser.chrome ? 'edge' : 'chrome');
  const connected = browser.chrome || browser.edge || browser.others;
  const name = browser.chrome ? t('browser-chrome') : browser.edge ? t('browser-edge') : t('a-browser');
  const address = ADDRESS[which];
  const chips: Which[] = ['chrome', 'edge', 'brave', 'other'];
  const pick = (event: React.KeyboardEvent) => {
    if (!['ArrowRight', 'ArrowLeft'].includes(event.key)) return;
    event.preventDefault();
    /* React clears currentTarget when the handler returns, so the group is kept for the frame callback. */
    const group = event.currentTarget;
    const rtl = getComputedStyle(group).direction === 'rtl';
    const step = (event.key === 'ArrowRight') !== rtl ? 1 : chips.length - 1;
    const next = chips[(chips.indexOf(which) + step) % chips.length];
    setWhich(next);
    requestAnimationFrame(() => (group.querySelector(`[data-which="${next}"]`) as HTMLElement | null)?.focus());
  };
  const footer = connected
    ? <><p className="foot-status ok" role="status"><Check size={18} />{isolate(t('connected-to', { browser: name }))}</p><button type="button" className="button primary" onClick={onClose}>{t('done')}</button></>
    : <p className="foot-status" role="status"><LoaderCircle className="spin" size={18} />{t('waiting-browser')}</p>;
  return <Sheet title={t('setup-title')} onClose={onClose} footer={footer} className="setup">
    <ol className="steps">
      <li className="step">
        <div className="step-text">
          <h3>{t('step1-title')}</h3>
          <div className="chips small" role="radiogroup" aria-label={t('which-browser')} onKeyDown={pick}>
            {chips.map(id => <button type="button" key={id} data-which={id} role="radio" aria-checked={which === id} tabIndex={which === id ? 0 : -1} className={which === id ? 'chip on' : 'chip'} onClick={() => setWhich(id)}>{t(`browser-${id}` as StringKey)}</button>)}
          </div>
          <div className="code-line"><code dir="ltr">{address}</code><CopyButton label={t('aria-copy-address', { address })} act={act} copy={() => window.desktop.copyText(address)} /></div>
          {which === 'other' && <p className="quiet">{t('step1-other')}</p>}
          <p>{t('step1-paste')}</p>
        </div>
        <AddressDrawing />
      </li>
      <li className="step">
        <div className="step-text">
          <h3>{t('step2-title')}</h3>
          <p>{which === 'edge' ? t('step2-bottom-left') : t('step2-top-right')}</p>
          <p>{t('step2-keep')}</p>
        </div>
        <SwitchDrawing place={which === 'edge' ? 'bottom-left' : currentLang() === 'ar' ? 'top-left' : 'top-right'} />
      </li>
      <li className="step">
        <div className="step-text">
          <h3>{t(which === 'edge' ? 'step3-title-edge' : 'step3-title')}</h3>
          <div className="drag-card" draggable onDragStart={event => { event.preventDefault(); window.desktop.startExtensionDrag(); }}>
            <span className="drag-icon" aria-hidden="true"><FolderOpen size={20} /></span><span>{t('drag-card')}</span>
          </div>
          <p className="quiet">{t('drag-fallback')}</p>
          <div className="code-line wide"><code dir="ltr" title={browser.extensionPath}>{browser.extensionPath}</code><CopyButton label={t('aria-copy-folder')} act={act} copy={() => window.desktop.copyForBrowser('folder')} /></div>
          <button type="button" className="button text" onClick={() => void act(() => window.desktop.revealExtension())}><FolderOpen size={16} />{t('show-folder')}</button>
          {platform === 'mac' && <p className="quiet">{isolate(t('mac-goto'))}</p>}
        </div>
        <DragDrawing />
      </li>
    </ol>
    <p className="quiet unsupported">{t('unsupported-browsers')}</p>
  </Sheet>;
}

const SITES = ['YouTube', 'TikTok', 'X / Twitter', 'Instagram', 'Facebook', 'Reddit'];
const browserName = (id: string) => id ? id[0].toUpperCase() + id.slice(1) : id;

export function SettingsSheet(props: { section?: SettingsSection; settings: Settings; browser: BrowserStatus; auth: AuthStatus | null; engine: EngineStatus | null; info: AppInfo | null; directory: string; act: Act; onSettings: (s: Settings) => void; onBrowser: (b: BrowserStatus) => void; onAuth: (a: AuthStatus) => void; onEngine: (e: EngineStatus) => void; onSetup: () => void; onClose: () => void }) {
  const { section, settings, browser, auth, engine, info, directory, act } = props;
  const [site, setSite] = useState(SITES[0]);
  const [signInBrowser, setSignInBrowser] = useState(auth?.browser || auth?.browsers[0] || '');
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  useEffect(() => { if (!signInBrowser && auth?.browsers.length) setSignInBrowser(auth.browsers[0]); }, [auth]);
  useLayoutEffect(() => { if (section) document.getElementById(`settings-${section}`)?.scrollIntoView({ block: 'start' }); }, []);
  const patch = (value: Partial<Settings>) => void act(async () => props.onSettings(await window.desktop.setSettings(value)));
  const authCall = (fn: () => Promise<AuthStatus>) => void act(async () => { setBusy(true); try { props.onAuth(await fn()); } finally { setBusy(false); } });
  const lang = settings.language;
  // A run without a recorded version (a development build) shows the bundled one; with neither, the line waits for the first answer.
  const version = engine?.version || engine?.bundled;
  const engineLine = !engine || engine.checking || checking || (!version && !engine.error) ? t('engine-checking')
    : engine.error ? engine.error
    : engine.updated && engine.lastCheck ? t('engine-updated-on', { version: version!, date: shortDate(engine.lastCheck, lang) })
    : t('engine-current', { version: version! });
  const rows: [string, boolean][] = [[t('browser-chrome'), browser.chrome], [t('browser-edge'), browser.edge], [t('browser-others'), browser.others]];
  return <Sheet title={t('settings')} onClose={props.onClose} className="settings">
    <section id="settings-general" aria-labelledby="h-general">
      <h3 id="h-general">{t('general')}</h3>
      <div className="setting">
        <span className="setting-label">{t('save-folder')}</span>
        <span className="setting-value folder" title={directory} dir="auto">{folderLabel(directory)}</span>
        <button type="button" className="button text" onClick={() => void act(() => window.desktop.chooseFolder())}>{t('change')}</button>
      </div>
      <Switch label={t('open-at-login')} hint={t('open-at-login-hint')} checked={browser.openAtLogin} note={browser.loginBlocked} onChange={on => void act(async () => props.onBrowser(await window.desktop.setOpenAtLogin(on)))} />
      <div className="setting stacked">
        <span className="setting-label" id="after-paste">{t('after-paste')}</span>
        <div className="segmented" role="radiogroup" aria-labelledby="after-paste">
          {(['ask', 'auto'] as const).map(value => <button type="button" key={value} role="radio" aria-checked={settings.afterPaste === value}onClick={() => patch({ afterPaste: value })}>{t(value === 'ask' ? 'after-ask' : 'after-auto')}</button>)}
        </div>
      </div>
      <label className="setting">
        <span className="setting-label">{t('language')}</span>
        <Select value={lang} onChange={event => patch({ language: event.target.value as Settings['language'] })}>
          <option value="en" lang="en">English</option>
          <option value="ar" lang="ar">العربية</option>
        </Select>
      </label>
    </section>

    <section id="settings-browser" aria-labelledby="h-browser">
      <h3 id="h-browser">{t('browser')}</h3>
      <ul className="browser-list">
        {rows.map(([label, on]) => <li key={label}><span>{label}</span><span className={on ? 'state ok' : 'state'}>{on ? <><span className="dot" aria-hidden="true" />{t('connected')}</> : t('not-connected')}</span></li>)}
      </ul>
      {!browser.bridgeRunning && <p className="amber">{t('bridge-down')}</p>}
      <button type="button" className="button outline" onClick={props.onSetup}>{t('pill-add')}</button>
    </section>

    <section id="settings-sign-in" aria-labelledby="h-sign-in">
      <h3 id="h-sign-in">{t('sign-in')}</h3>
      <p className="lead">{t('sign-in-lead')}</p>
      {auth && <p className="quiet">{auth.mode === 'cookies' ? t('auth-cookies') : auth.mode === 'browser' && auth.browser ? t('auth-browser', { browser: browserName(auth.browser) }) : t('auth-none')}</p>}
      <div className="setting">
        <label className="setting-label" htmlFor="sign-in-site">{t('sign-in-site')}</label>
        <Select id="sign-in-site" value={site} onChange={event => setSite(event.target.value)}>{SITES.map(name => <option key={name}>{name}</option>)}</Select>
        <button type="button" className="button text" onClick={() => void act(() => window.desktop.signIn(site))}>{t('open-sign-in')}<ExternalLink size={15} /></button>
      </div>
      {auth && auth.browsers.length > 0 && <div className="setting">
        <label className="setting-label" htmlFor="sign-in-browser">{t('sign-in-browser')}</label>
        <Select id="sign-in-browser" value={signInBrowser} onChange={event => setSignInBrowser(event.target.value)}>{auth.browsers.map(name => <option key={name} value={name}>{browserName(name)}</option>)}</Select>
        <button type="button" className="button outline" disabled={busy || !signInBrowser} onClick={() => authCall(() => window.desktop.setBrowser(signInBrowser))}>{t('use-browser')}</button>
      </div>}
      <div className="setting-actions">
        <button type="button" className="button text" disabled={busy} onClick={() => authCall(() => window.desktop.importCookies())}>{t('import-cookies')}</button>
        {auth && auth.mode !== 'none' && <button type="button" className="button text" disabled={busy} onClick={() => authCall(() => window.desktop.disconnect())}>{t('disconnect')}</button>}
      </div>
    </section>

    <section id="settings-engine" aria-labelledby="h-engine">
      <h3 id="h-engine">{t('engine')}</h3>
      <div className="setting">
        <span className={engine?.error ? 'setting-value danger' : 'setting-value'} role="status">{engineLine}</span>
        <button type="button" className="button outline" disabled={checking || Boolean(engine?.checking)} onClick={() => void act(async () => { setChecking(true); try { props.onEngine(await window.desktop.checkEngine()); } finally { setChecking(false); } })}>{checking || engine?.checking ? <LoaderCircle className="spin" size={15} /> : <RefreshCw size={15} />}{t('check-now')}</button>
      </div>
      <Switch label={t('engine-auto')} checked={settings.engineAutoUpdate} onChange={on => patch({ engineAutoUpdate: on })} />
      <p className="quiet">{t('engine-note')}</p>
    </section>

    <section id="settings-about" aria-labelledby="h-about">
      <h3 id="h-about">{t('about')}</h3>
      <p>{t('about-version', { version: info?.version ?? '' })}</p>
      <p className="quiet">{isolate(t('about-drm'))}</p>
    </section>
  </Sheet>;
}
