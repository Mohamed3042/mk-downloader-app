import { app, BrowserWindow, clipboard, dialog, ipcMain, shell, Menu, nativeImage, Notification, nativeTheme, protocol, safeStorage, screen, Tray } from 'electron';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { Engine } from './engine';
import { Accounts } from './accounts';
import { previewFile, mediaResponse } from './preview';
import { createBridge, EXTENSION_ORIGIN } from './bridge';
import { BrowserLink } from './browser-link';
import { ensurePairingKey } from './pairing';
import { prepareExtensionDir } from './extension-dir';
import { SettingsStore, allowPrivateTargetsFor } from './settings';
import { ToolUpdater } from './tool-update';
import { text as engineText } from './engine-text';
import { makeStrings } from './strings';
import { platformOf, firstRunLogin, loginView, shouldNotify, shouldOfferMove, closeHintDue, capClipboard, checkFailure, shouldReadPage, CheckGate, CheckLedger } from './shell-logic';
import { sniffPage } from './page-sniff';
import { createShutdown, createReadyQueue, handleSignals } from './lifecycle';
import { resolveBounds, minimumFor, roundBounds, debounce } from './window-bounds';
import { readLogin, syncLogin, isTemporaryPath } from './login-mac';
import type { BrowserStatus, Job, Settings, EngineStatus } from '../src/types';
protocol.registerSchemesAsPrivileged([{scheme:'mkmedia',privileges:{standard:true,secure:true,stream:true,supportFetchAPI:true}}]);

if (process.env.MK_TEST_DATA && !app.isPackaged) app.setPath('userData', process.env.MK_TEST_DATA);
const customData = app.commandLine.getSwitchValue('user-data-dir');
if (customData && path.isAbsolute(customData)) app.setPath('userData',customData);
app.setName('MK Downloader');
// Measured with the window closed: commit falls from 195 MB to 106 MB. A flat UI and a small preview need no GPU.
app.disableHardwareAcceleration();
// Without this id, notifications vanish on an NSIS install.
app.setAppUserModelId('com.mohamed.mkdownloader');
const LOGIN_ARGS = ['--hidden'];
// A dev run or a test run with its own data folder must never touch the real login item or protocol.
const registers = app.isPackaged && !customData;
const platform = platformOf(process.platform);
const hiddenStart = process.argv.includes('--hidden');
let window: BrowserWindow | null = null;
let tray: Tray | null = null;
let engine: Engine;
let link: BrowserLink;
let settings: SettingsStore;
let updater: ToolUpdater;
let extensionFolder = '';
let bridge: ReturnType<typeof createBridge>;
let quitting = false;
let toolsReady = false;
let moveDeclined = false;
let mediaHandled = false;
let activeCount = 0;
// A link the engine could not read goes to the page reader; one run per link, stopped when its row goes or the app quits.
const readerGate = new CheckGate();
const checks = new CheckLedger();
// One signal per open check: Cancel ends its yt-dlp and ffprobe runs too, not only the page reader.
const checkAborts = new Map<string, Set<AbortController>>();
const abortCheck = (id: string) => { for (const controller of checkAborts.get(id) ?? []) controller.abort(); };
let toolsCheck: Promise<void> = Promise.resolve();
const notices = new Set<Notification>();
const activeStates = ['queued','downloading','waiting','converting','reconnecting'];
const t = makeStrings(() => settings?.get().language ?? 'en', platform);
// Work that arrives before start-up has finished (a second launch, a mkdownloader:// open) waits here.
const startup = createReadyQueue();
const shutdown = createShutdown({cleanup:async () => { readerGate.abortAll(); updater?.stop(); await Promise.allSettled([bridge?.stop(),engine?.close()]); tray?.destroy(); tray = null; },exit:code => app.exit(code)});
const icon = () => path.join(__dirname,'../build/icon.png');
const extensionPath = () => extensionFolder;
const extensionVersion = () => { try { return String(JSON.parse(fs.readFileSync(path.join(extensionPath(),'manifest.json'),'utf8')).version); } catch { return app.getVersion(); } };
// The Dock icon shows only while the window exists.
const dock = (visible: boolean) => { if (process.platform !== 'darwin' || !app.dock) return; if (visible) void app.dock.show(); else app.dock.hide(); };
const loginChoice = () => link.startWithWindows;
function loginInfo() {
  const osEnabled = !registers ? false : platform === 'win' ? app.getLoginItemSettings({args:LOGIN_ARGS}).executableWillLaunchAtLogin : readLogin(os.homedir()).enabled;
  const view = loginView({platform,registers,choice:loginChoice(),osEnabled,temporary:isTemporaryPath(process.execPath)});
  return {openAtLogin:view.openAtLogin,loginBlocked:view.blocked ? t(view.blocked) : undefined};
}
function setOpenAtLogin(on: boolean) {
  link.startWithWindows = on;
  if (registers) { if (platform === 'win') app.setLoginItemSettings({openAtLogin:on,args:LOGIN_ARGS}); else syncLogin(os.homedir(),process.execPath,on); }
  refreshTray();
}
const browserStatus = (): BrowserStatus => { const login = loginInfo(); return {chrome:link.connected('chrome'),edge:link.connected('edge'),others:link.others,openAtLogin:login.openAtLogin,loginBlocked:login.loginBlocked,startWithWindows:login.openAtLogin,extensionPath:extensionPath(),bridgeRunning:bridge.port>0}; };
const sendWindow = (channel: string, data: unknown) => { if (window && !window.isDestroyed()) window.webContents.send(channel,data); };
const sendBrowser = () => { if (window && !window.isDestroyed()) window.webContents.send('browser-change',browserStatus()); };
// A notification held in a set keeps its click; a collected one loses it.
function showNotice(options: Electron.NotificationConstructorOptions, onClick: () => void) {
  if (!Notification.isSupported()) return false;
  const notice = new Notification({...options,icon:icon()});
  notice.on('click',()=>{ notices.delete(notice); onClick(); });
  notice.on('close',()=>notices.delete(notice));
  notices.add(notice);
  notice.show();
  return true;
}

async function showWindow() {
  if (window) { if (window.isMinimized()) window.restore(); window.show(); window.focus(); return; }
  dock(true);
  // Registering the scheme starts a renderer process (about 10 MB), so it waits for the first window: a --hidden start has none.
  if (!mediaHandled) { mediaHandled = true; protocol.handle('mkmedia',request=>mediaResponse(engine.jobs,request)); }
  const primary = screen.getPrimaryDisplay().workArea;
  const bounds = resolveBounds(settings.get().windowBounds,screen.getAllDisplays().map(display=>display.workArea),primary);
  const minimum = minimumFor(primary);
  const next = window = new BrowserWindow({...bounds,minWidth:minimum.width,minHeight:minimum.height,backgroundColor:nativeTheme.shouldUseDarkColors?'#111214':'#f3f4f5',title:'MK Downloader',show:false,icon:icon(),webPreferences:{preload:path.join(__dirname,'preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true}});
  next.webContents.setWindowOpenHandler(() => ({action:'deny'}));
  next.webContents.on('will-navigate', event => event.preventDefault());
  next.webContents.session.setPermissionRequestHandler((_contents,_permission,callback) => callback(false));
  next.once('ready-to-show', () => next.show());
  const remember = () => { if (!next.isDestroyed()) settings.patch({windowBounds:roundBounds(next.getNormalBounds())}); };
  const saver = debounce(remember,500);
  next.on('resize',saver.call);
  next.on('move',saver.call);
  next.on('close',()=>{ saver.cancel(); remember(); });
  // Closing destroys the window, which frees the renderer. The app lives on in the tray until Quit.
  next.on('closed', () => {
    if (window === next) window = null;
    // The renderer and its rows are gone: their checks and page readers have nobody to answer.
    checks.cancelAll(); readerGate.abortAll(); for (const id of checkAborts.keys()) abortCheck(id);
    dock(false);
    if (closeHintDue({closeHintShown:settings.get().closeHintShown,quitting}) && showNotice({title:t('close-hint-title'),body:t('close-hint-body')},()=>void showWindow())) settings.patch({closeHintShown:true});
  });
  await next.loadFile(path.join(__dirname,'../dist/index.html'));
}
const openFolder = async () => { fs.mkdirSync(engine.directory,{recursive:true}); const error = await shell.openPath(engine.directory); if (error) throw new Error(error); };
const trayTooltip = () => activeCount ? t('tray-tooltip-active',{count:activeCount}) : t('tray-tooltip');
function refreshTray() {
  if (!tray) return;
  tray.setToolTip(trayTooltip());
  tray.setContextMenu(Menu.buildFromTemplate([
    {label:t('tray-open'),click:()=>void showWindow()},
    {label:t('tray-folder'),click:()=>void openFolder().catch(()=>{})},
    {type:'separator'},
    {label:t('tray-login'),type:'checkbox',checked:loginInfo().openAtLogin,click:item=>{setOpenAtLogin(item.checked);sendBrowser();}},
    {type:'separator'},
    {label:t('tray-quit'),click:()=>app.quit()}
  ]));
}
function createTray() {
  // The menu bar wants a monochrome template image (the @2x file next to it is picked by name); Windows keeps the colour icon.
  const image = platform === 'mac' ? nativeImage.createFromPath(path.join(__dirname,'../build/trayTemplate.png')) : nativeImage.createFromPath(icon()).resize({width:32,height:32,quality:'best'});
  if (platform === 'mac') image.setTemplateImage(true);
  tray = new Tray(image);
  tray.on('double-click',()=>void showWindow());
  refreshTray();
  engine.on('change',snapshot=>{
    const count = snapshot.jobs.filter((job: Job)=>activeStates.includes(job.status)).length;
    if (count === activeCount) return;
    activeCount = count;
    tray?.setToolTip(trayTooltip());
  });
}
function notify(job: Job) {
  const focused = Boolean(window && !window.isDestroyed() && window.isVisible() && window.isFocused());
  if (!shouldNotify({status:job.status,fromBrowser:job.fromBrowser,windowFocused:focused})) return;
  const saved = job.status === 'done';
  showNotice({title:job.title || t('tray-tooltip'),body:saved ? t('notify-saved') : job.error || t('notify-failed')},()=>{ if (saved && job.file && fs.existsSync(job.file)) shell.showItemInFolder(job.file); else void showWindow(); });
}
async function offerMove() {
  if (!shouldOfferMove({platform,packaged:app.isPackaged,registers,inApplications:app.isInApplicationsFolder(),hidden:hiddenStart,declined:moveDeclined})) return;
  const answer = await dialog.showMessageBox({type:'question',buttons:[t('move-yes'),t('move-no')],defaultId:0,cancelId:1,message:t('move-title'),detail:t('move-detail')});
  if (answer.response !== 0) { moveDeclined = true; return; }
  try { app.moveToApplicationsFolder(); } catch { moveDeclined = true; }
}
const single = app.requestSingleInstanceLock();
handleSignals(process,shutdown);
if (!single) app.quit();
else {
  // Also the route for mkdownloader:// while the app is already running.
  app.on('second-instance', (_event, argv) => { if (!argv.includes('--hidden')) startup.run(() => void showWindow()); });
  // macOS delivers mkdownloader:// here, and it can arrive before ready. The link itself is not read: it only brings the window up.
  app.on('open-url', event => { event.preventDefault(); startup.run(() => void showWindow()); });
  app.whenReady().then(async () => {
    // fileMenu is what holds Close (Cmd+W) on macOS: the Window menu has none there.
    Menu.setApplicationMenu(process.platform === 'darwin' ? Menu.buildFromTemplate([{role:'appMenu'},{role:'fileMenu'},{role:'editMenu'},{role:'windowMenu'}]) : null);
    if (hiddenStart) dock(false);
    // The macOS copy of the extension folder is made before anything reads it.
    // null (packaged Mac, copy failed): no pairing key is made, so the panel says a restart is needed.
    const preparedFolder = prepareExtensionDir({packaged:app.isPackaged,platform,resourcesPath:process.resourcesPath,appPath:app.getAppPath(),userDataPath:app.getPath('userData')});
    extensionFolder = preparedFolder ?? '';
    const pairingKey = preparedFolder ? ensurePairingKey(preparedFolder) : null;
    settings = new SettingsStore(app.getPath('userData'),app.getLocale());
    const accounts = new Accounts(path.join(app.getPath('userData'),'accounts'),safeStorage);
    // Test instances only (MK_TEST_DATA): a test checks a link on 127.0.0.1, so this is not gated on !app.isPackaged.
    engine = new Engine({auth:()=>accounts.acquire(),tools:app.isPackaged ? path.join(process.resourcesPath,'tools') : path.join(app.getAppPath(),'vendor',`${platform}-${process.arch}`),data:app.getPath('userData'),downloads:(!app.isPackaged && process.env.MK_TEST_DOWNLOADS) || path.join(app.getPath('downloads'),'MK Downloader'),outdated:id=>updater.outdated(id),allowPrivateTargets:allowPrivateTargetsFor(process.env),lang:()=>settings.get().language});
    updater = new ToolUpdater({engine,dataDir:app.getPath('userData'),platform,autoUpdate:()=>settings.get().engineAutoUpdate,translate:message=>engine.translate(message)});
    updater.on('change',(data:EngineStatus)=>sendWindow('engine-change',data));
    let language = settings.get().language;
    settings.onChange((data:Settings)=>{
      sendWindow('settings-change',data);
      if (data.language === language) return;
      language = data.language;
      engine.refreshLanguage();
      refreshTray();
      sendBrowser();
    });
    engine.on('change', data => { if (window && !window.isDestroyed()) window.webContents.send('change',data); });
    engine.on('finished', notify);
    link = new BrowserLink(app.getPath('userData'));
    const origin = (!app.isPackaged && process.env.MK_EXTENSION_ORIGIN) || EXTENSION_ORIGIN;
    bridge = createBridge({engine,version:app.getVersion(),extensionVersion:extensionVersion(),origin,pairingKey:()=>pairingKey,platform,lang:()=>settings.get().language,toolsReady:()=>toolsReady,onHello:browser=>{if(link.markConnected(browser))sendBrowser();},show:()=>void showWindow(),reveal:file=>shell.showItemInFolder(file),play:file=>void shell.openPath(file)});
    // With every port taken the panel says so; the rest of the app still works.
    // A test instance can run without the bridge, so it never answers the person's browser extension.
    if (!(app.isPackaged ? false : process.env.MK_TEST_DATA && process.env.MK_TEST_NO_BRIDGE === '1')) await bridge.start().catch(()=>{});
    const trusted = (event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) => Boolean(window) && event.sender === window!.webContents && event.senderFrame === window!.webContents.mainFrame;
    const handle = (channel: string, fn: (...args: any[]) => any) => ipcMain.handle(channel, (event, ...args) => {
      if (!trusted(event)) throw new Error(t('untrusted-request'));
      return fn(...args);
    });
    // The hash check runs in the background, so a click during startup waits for it instead of failing.
    const ready = async () => { await toolsCheck; if (!toolsReady) throw Object.assign(new Error(engine.translate(engine.startupError || engineText('tools-starting'))),{code:'not-ready'}); };
    // "Check again": the engine names the cause in its own start-up error; toolsReady follows the same check.
    const checkTools = async () => { await engine.recheckTools(); toolsReady = await engine.verifyTools().then(() => true, () => false); };
    // Messages from the account store are English at the source; they are put into the user's language where they leave.
    const inLanguage = async <T,>(work: () => T | Promise<T>): Promise<T> => { try { return await work(); } catch (error) { if (error instanceof Error) error.message = engine.translate(error.message); throw error; } };
    const authStatus = () => { const status = accounts.status(); return {...status,label:engine.translate(status.label)}; };
    handle('snapshot', () => engine.snapshot());
    handle('settings', () => settings.get());
    handle('set-settings', patch => settings.patch(patch));
    handle('engine-status', () => updater.status());
    handle('check-engine', async () => { await updater.check({force:true}); return updater.status(); });
    handle('resume-all', () => engine.resumeAll());
    handle('recheck-tools', async () => { toolsCheck = checkTools(); await toolsCheck; return engine.snapshot(); });
    handle('inspect', async url => { await ready(); return engine.inspect(url); });
    // The same work as inspect, but a failure comes back as data: an IPC rejection carries only a message, and the window shows the tool text under "Details".
    // The page reader's test switch: fixture pages on this PC, only in an unpackaged test instance that also set MK_SNIFF_TEST=1.
    const readerTest = !app.isPackaged && allowPrivateTargetsFor(process.env) && process.env.MK_SNIFF_TEST === '1';
    // A failure comes back as data. When yt-dlp found nothing on a web page, the page reader opens it like a browser (no cookies from the app's sign-in) and the engine reads what it found.
    handle('check', async (url, key) => {
      const id = typeof key === 'string' && key ? key : `check-${String(url)}`;
      if (!checks.begin(id)) return {ok:false,error:'cancelled'};
      const controller = new AbortController();
      if (!checkAborts.has(id)) checkAborts.set(id,new Set());
      checkAborts.get(id)!.add(controller);
      const signal = controller.signal;
      try {
        try { await ready(); const media = await engine.inspect(url,{signal}); return checks.cancelled(id) ? {ok:false,error:'cancelled'} : {ok:true,media}; }
        catch (error) {
          const failure = checkFailure(error);
          if (checks.cancelled(id) || !shouldReadPage({url,code:failure.code,allowPrivate:readerTest,playlist:(error as {playlist?:boolean})?.playlist === true})) return failure;
          sendWindow('check-status',{key:id,stage:'reading-page'});
          const found = await readerGate.run(url,id,signal => sniffPage(url,{signal,...(readerTest ? {testAllowOrigins:[new URL(url).origin]} : {})}).catch(() => null));
          if (!found?.streams.length || checks.cancelled(id)) return failure;
          try { const media = await engine.inspectPage({pageUrl:url,streams:found.streams,userAgent:found.userAgent,all:true},{signal,reader:true}); return checks.cancelled(id) ? failure : {ok:true,media}; }
          catch (second) { const next = checkFailure(second); return next.code && ['protected','needs-session','not-media'].includes(next.code) ? next : failure; }
        }
      } finally { checks.end(id); const open = checkAborts.get(id); open?.delete(controller); if (!open?.size) checkAborts.delete(id); }
    });
    handle('cancel-check', key => { const id = String(key); checks.cancel(id); readerGate.leave(id); abortCheck(id); });
    handle('enqueue', async items => { await ready(); engine.enqueue(items); });
    handle('pause', id => engine.pause(id));
    handle('stop', id => engine.stop(id));
    handle('browser-status', () => browserStatus());
    handle('browser-start-with-windows', on => { setOpenAtLogin(Boolean(on)); return browserStatus(); });
    handle('set-open-at-login', on => { setOpenAtLogin(Boolean(on)); return browserStatus(); });
    handle('browser-copy', what => {
      const copy = ({chrome:'chrome://extensions',edge:'edge://extensions',folder:extensionPath()} as Record<string,string>)[String(what)];
      if (!copy) throw new Error(t('nothing-to-copy'));
      clipboard.writeText(copy);
    });
    handle('app-info', () => ({version:app.getVersion(),platform,arch:process.arch,extensionVersion:extensionVersion()}));
    handle('read-clipboard', async () => capClipboard(await clipboard.readText()));
    // The window's own Copy buttons (Details text, an extensions address); only text, capped like the read.
    handle('copy-text', text => { clipboard.writeText(capClipboard(String(text ?? ''))); });
    handle('reveal-extension', () => shell.showItemInFolder(path.join(extensionPath(),'manifest.json')));
    // Fired from dragstart, so it is a send and not an invoke.
    ipcMain.on('start-extension-drag', event => {
      if (!trusted(event)) return;
      try { event.sender.startDrag({file:extensionPath(),icon:nativeImage.createFromPath(icon()).resize({width:64,height:64,quality:'best'})}); } catch { /* A failed drag only means nothing is dropped. */ }
    });
    handle('preview', id => { previewFile(engine.jobs,id); return `mkmedia://saved/${encodeURIComponent(id)}`; });
    handle('auth-status', () => authStatus());
    handle('auth-browser', browser => inLanguage(async () => { await accounts.setBrowser(browser); return authStatus(); }));
    handle('auth-disconnect', () => inLanguage(async () => { await accounts.disconnect(); return authStatus(); }));
    handle('auth-import', () => inLanguage(async () => {
      const result = await dialog.showOpenDialog(window!,{title:t('import-cookies-title'),properties:['openFile'],filters:[{name:t('cookie-filter-name'),extensions:['txt']}]});
      if(result.canceled) return authStatus();
      if(fs.statSync(result.filePaths[0]).size>10_000_000) throw new Error(t('cookies-too-large'));
      await accounts.importCookies(fs.readFileSync(result.filePaths[0],'utf8'));
      return authStatus();
    }));
    handle('auth-sign-in', site => {
      const sites:Record<string,string>={YouTube:'https://www.youtube.com/',TikTok:'https://www.tiktok.com/login',Instagram:'https://www.instagram.com/accounts/login/',Facebook:'https://www.facebook.com/login/',Reddit:'https://www.reddit.com/login/','X / Twitter':'https://x.com/i/flow/login'};
      if(typeof site!=='string'||!Object.hasOwn(sites,site)) throw new Error(t('sign-in-site'));
      return shell.openExternal(sites[site]);
    });
    handle('cancel', id => engine.cancel(id));
    handle('remove-job', id => engine.remove(id));
    handle('retry', async id => { await ready(); engine.retry(id); });
    handle('clear-history', () => engine.clearHistory());
    handle('choose-folder', async () => { const result = await dialog.showOpenDialog(window!, {properties:['openDirectory','createDirectory'],defaultPath:engine.directory,title:t('save-folder-title')}); if (result.canceled) return null; engine.setDirectory(result.filePaths[0]); return result.filePaths[0]; });
    handle('reveal', async id => {
      if (id) {
        const job = engine.jobs.find(j => j.jobId === id);
        if (!job?.file || !fs.existsSync(job.file)) throw new Error(t('file-moved'));
        shell.showItemInFolder(job.file);
      } else await openFolder();
    });
    if (registers) {
      if (firstRunLogin({registers,choice:loginChoice(),wasCorrupt:link.wasCorrupt})) setOpenAtLogin(true);
      else if (platform === 'mac') syncLogin(os.homedir(),process.execPath,loginChoice());
      // 2.1 used a login item on macOS; the LaunchAgent replaces it, and two launchers would open the window at every login.
      if (platform === 'mac' && app.getLoginItemSettings().openAtLogin) app.setLoginItemSettings({openAtLogin:false});
      app.setAsDefaultProtocolClient('mkdownloader');
    }
    createTray();
    app.on('activate', () => void showWindow());
    toolsCheck = engine.verifyTools().then(() => { toolsReady = true; }, () => checkTools());
    void updater.start();
    if (!hiddenStart) await showWindow();
    startup.open();
    void offerMove().catch(()=>{});
    await toolsCheck;
  }).catch(error => { dialog.showErrorBox(t('start-failed-title'),String(error)); app.exit(1); });
  // Quit, Cmd+Q and the tray's Quit all arrive here. The cleanup runs once and ends in app.exit: a second app.quit() after a signal is ignored by Electron.
  app.on('before-quit', event => {
    quitting = true;
    if (!engine || shutdown.started) { if (shutdown.started) event.preventDefault(); return; }
    event.preventDefault();
    void shutdown.run();
  });
  // Stays in the tray. Having this listener at all is what stops Electron quitting here.
  app.on('window-all-closed', () => {});
}
