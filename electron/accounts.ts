import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AuthStatus } from '../src/types';
import { text } from './engine-text';
import { validateUrl } from './media';

interface Encryption { isEncryptionAvailable(): boolean; encryptString(value: string): Buffer; decryptString(value: Buffer): string; }
export interface AuthLease { args: string[]; dispose: () => void; cookieHeader?: (url: string) => string; }
export function scopedCookieHeader(value: string, input: string) {
  const url=new URL(input);
  return value.split(/\r?\n/).filter(line=>line && (!line.startsWith('#') || line.startsWith('#HttpOnly_'))).flatMap(line=>{
    const fields=line.replace(/^#HttpOnly_/,'').split('\t');
    if(fields.length!==7) return [];
    const [domain,subdomains,cookiePath,secure,expiry,name,cookie]=fields;
    const host=domain.replace(/^\./,'').toLowerCase();
    if(url.hostname!==host && !(subdomains==='TRUE' && url.hostname.endsWith('.'+host))) return [];
    if(!url.pathname.startsWith(cookiePath) || (!cookiePath.endsWith('/') && url.pathname.length>cookiePath.length && url.pathname[cookiePath.length]!=='/')) return [];
    if(secure==='TRUE' && url.protocol!=='https:') return [];
    if(Number(expiry)>0 && Number(expiry)<Date.now()/1000) return [];
    if(!name || /[\x00-\x20;=]/.test(name) || /[;\r\n\x00]/.test(cookie)) return [];
    return [`${name}=${cookie}`];
  }).join('; ');
}
export function validateCookies(value: string) {
  if (Buffer.byteLength(value) > 10_000_000 || !/^# (Netscape HTTP Cookie File|HTTP Cookie File)/.test(value)) throw new Error(text('cookies-choose-file'));
  const lines = value.split(/\r?\n/).filter(line => line.trim() && (!line.startsWith('#') || line.startsWith('#HttpOnly_')));
  if (!lines.length || lines.some(line => { const fields = line.split('\t'); return fields.length !== 7 || !fields[0] || !['TRUE','FALSE'].includes(fields[1]) || !fields[2].startsWith('/') || !['TRUE','FALSE'].includes(fields[3]) || !/^\d+$/.test(fields[4]) || !fields[5]; })) throw new Error(text('cookies-invalid'));
  return value;
}
const cookieLine = (line: string) => { const fields = line.split('\t'); return fields.length === 7 && Boolean(fields[0]) && ['TRUE','FALSE'].includes(fields[1]) && fields[2].startsWith('/') && ['TRUE','FALSE'].includes(fields[3]) && /^\d+$/.test(fields[4]) && Boolean(fields[5]); };
/** Cookies sent by the extension: drops lines it cannot use, and an empty jar means no cookies at all. */
export function cleanCookies(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || !/^# (Netscape HTTP Cookie File|HTTP Cookie File)/.test(value)) throw new Error(text('cookies-unreadable'));
  const lines = value.split(/\r?\n/).filter(line => line.trim() && (!line.startsWith('#') || line.startsWith('#HttpOnly_'))).filter(line => cookieLine(line.replace(/^#HttpOnly_/,'')));
  return lines.length ? `# Netscape HTTP Cookie File\n${lines.join('\n')}\n` : undefined;
}
/** A per-run cookie file in the same lease pattern, so a crash leftover is swept on the next start. */
export function cookieLease(directory: string, cookies: string): AuthLease {
  fs.mkdirSync(directory,{recursive:true,mode:0o700});
  const file=path.join(directory,`lease-${randomUUID()}.txt`);
  fs.writeFileSync(file,cookies,{mode:0o600});
  return {args:['--cookies',file],dispose:()=>{fs.rmSync(file,{force:true});},cookieHeader:url=>fs.existsSync(file)?scopedCookieHeader(fs.readFileSync(file,'utf8'),url):''};
}
const PASS_NAME = /^(?:authorization|x-[\w-]{1,40})$/i;
/** The headers the page itself added to its request (its pass), as the extension saw them: a short list of names, plain characters only. */
export function cleanPass(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const pass = Object.entries(value).filter(([name, v]) => PASS_NAME.test(name) && typeof v === 'string' && v.length > 0 && v.length <= 4096 && /^[\x20-\x7e]+$/.test(v)).slice(0, 8);
  return pass.length ? Object.fromEntries(pass) as Record<string, string> : undefined;
}
/** Every pass of a page with the address it was sent to; one alone belongs to `url`. */
export function cleanPasses(value: unknown, url: string): { url: string; sent: Record<string, string> }[] {
  return (Array.isArray(value) ? value.slice(0, 40) : [{ url, sent: value }]).flatMap((one: any) => {
    const sent = cleanPass(one?.sent);
    if (!sent) return [];
    try { return [{ url: validateUrl(one.url), sent }]; } catch { return []; }
  });
}
const RETIRED_BROWSERS = ['chrome','edge','brave'];
export class Accounts {
  private setting: {mode:'none'|'browser'|'cookies';browser?:string} = {mode:'none'};
  /** Windows locks Chromium's cookie store and macOS asks for the keychain or Full Disk Access on every call, so only Firefox is offered there; the cookies.txt import covers the rest. */
  readonly browsers: string[];
  constructor(private directory: string, private encryption: Encryption, platform: string = process.platform) {
    this.browsers = platform === 'win32' || platform === 'darwin' ? ['firefox'] : ['firefox','chrome','edge','brave'];
    fs.mkdirSync(directory,{recursive:true,mode:0o700});
    // Remove only our own abandoned temporary cookie files after a crash. A locked file must not stop the app.
    for (const name of fs.readdirSync(directory)) if (/^lease-[a-f0-9-]{36}\.txt$/.test(name)) { try { fs.unlinkSync(path.join(directory,name)); } catch { /* Swept on a later start. */ } }
    try {
      const value=JSON.parse(fs.readFileSync(path.join(directory,'settings.json'),'utf8'));
      if (value.mode==='cookies' || (value.mode==='browser' && this.browsers.includes(value.browser))) this.setting=value;
      // A 2.1 Chrome, Edge or Brave session is no longer readable here: stay signed out, remember which one, and say so. The file is left as it is.
      else if (value.mode==='browser' && typeof value.browser==='string' && RETIRED_BROWSERS.includes(value.browser)) this.retired=value.browser;
    } catch { /* Signed-out default. */ }
  }
  /** The browser of a 2.1 settings file that this version can no longer read, until the user connects something else. */
  private retired?: string;
  status(): AuthStatus {
    const label=this.setting.mode==='cookies'?text('accounts-label-imported'):this.setting.mode==='browser'?text('accounts-label-browser',{browser:this.setting.browser!}):this.retired?text('accounts-label-retired',{browser:this.retired[0].toUpperCase()+this.retired.slice(1)}):text('accounts-label-none');
    return {...this.setting,label,browsers:this.browsers};
  }
  private save() { this.retired=undefined; fs.writeFileSync(path.join(this.directory,'settings.json'),JSON.stringify(this.setting),{mode:0o600}); return this.status(); }
  setBrowser(browser: unknown) { if (typeof browser!=='string' || !this.browsers.includes(browser)) throw new Error(text('accounts-choose-browser')); this.setting={mode:'browser',browser}; fs.rmSync(path.join(this.directory,'cookies.encrypted'),{force:true}); return this.save(); }
  importCookies(value: string) {
    validateCookies(value);
    if (!this.encryption.isEncryptionAvailable()) throw new Error(text('accounts-storage-unavailable'));
    fs.writeFileSync(path.join(this.directory,'cookies.encrypted'),this.encryption.encryptString(value),{mode:0o600});
    this.setting={mode:'cookies'};return this.save();
  }
  disconnect() { this.setting={mode:'none'}; fs.rmSync(path.join(this.directory,'cookies.encrypted'),{force:true});return this.save(); }
  async acquire(): Promise<AuthLease> {
    if (this.setting.mode==='none') return {args:[],dispose:()=>{}};
    const file=path.join(this.directory,`lease-${randomUUID()}.txt`);
    const lease=(args:string[]):AuthLease=>({args,dispose:()=>{fs.rmSync(file,{force:true});},cookieHeader:url=>fs.existsSync(file)?scopedCookieHeader(fs.readFileSync(file,'utf8'),url):''});
    if (this.setting.mode==='browser') {
      fs.writeFileSync(file,'# Netscape HTTP Cookie File\n',{mode:0o600});
      return lease(['--cookies-from-browser',this.setting.browser!,'--cookies',file]);
    }
    let value: string;
    try { value=this.encryption.decryptString(fs.readFileSync(path.join(this.directory,'cookies.encrypted'))); }
    catch { throw new Error(text('accounts-locked')); }
    fs.writeFileSync(file,value,{mode:0o600});
    return lease(['--cookies',file]);
  }
}
