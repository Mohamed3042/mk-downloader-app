import fs from 'node:fs';
import path from 'node:path';

type Browser = 'chrome' | 'edge' | 'other';
interface LinkState { chrome?: boolean; edge?: boolean; others?: boolean; startWithWindows?: boolean; }

/** The small on-disk memory of the Browser panel: which browsers have said hello, and the startup choice. */
export class BrowserLink {
  private file: string;
  private state: LinkState = {};
  /** True when the file existed but could not be read. "Unknown" must then never be treated as "turn startup on". */
  readonly wasCorrupt: boolean = false;
  constructor(directory: string) {
    this.file = path.join(directory, 'browser.json');
    let text: string | undefined;
    try { text = fs.readFileSync(this.file, 'utf8'); } catch { /* First run. */ }
    if (text === undefined) return;
    try {
      const saved = JSON.parse(text);
      if (!saved || typeof saved !== 'object' || Array.isArray(saved)) throw new Error('Not an object');
      this.state = saved;
    } catch { this.wasCorrupt = true; }
  }
  private save() {
    const temp = `${this.file}.${process.pid}.tmp`;
    try { fs.writeFileSync(temp, JSON.stringify(this.state)); fs.renameSync(temp, this.file); }
    catch { try { fs.unlinkSync(temp); } catch { /* Nothing to clean. */ } /* A lost note only reopens the panel. */ }
  }
  connected(browser: 'chrome' | 'edge') { return Boolean(this.state[browser]); }
  /** A Chromium browser other than Chrome or Edge has connected. */
  get others() { return Boolean(this.state.others); }
  /** True only the first time this browser connects, so a hello costs no disk write after that. */
  markConnected(browser: Browser) {
    const name = browser === 'other' ? 'others' : browser;
    if (this.state[name]) return false;
    this.state[name] = true; this.save();
    return true;
  }
  get startWithWindows() { return this.state.startWithWindows; }
  set startWithWindows(on: boolean | undefined) { this.state.startWithWindows = on; this.save(); }
}
