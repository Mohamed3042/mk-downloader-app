import fs from 'node:fs';
import path from 'node:path';

export const LOGIN_LABEL = 'com.mohamed.mkdownloader.login';
export const BUNDLE_ID = 'com.mohamed.mkdownloader';

/** Where the per-user LaunchAgent lives, for a given home folder. */
export const agentPath = (home: string) => path.join(home, 'Library', 'LaunchAgents', `${LOGIN_LABEL}.plist`);

const escapeXml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
const unescapeXml = (text: string) => text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

/** The LaunchAgent: start the app hidden at every login of a graphical session. */
export const plistText = (execPath: string) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LOGIN_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${escapeXml(execPath)}</string>
    <string>--hidden</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>LimitLoadToSessionType</key>
  <string>Aqua</string>
  <key>AssociatedBundleIdentifiers</key>
  <array>
    <string>${BUNDLE_ID}</string>
  </array>
</dict>
</plist>
`;

/** The program path a plist from `plistText` records, or undefined when the text is not one of ours. */
export function recordedPath(text: string): string | undefined {
  const match = /<key>ProgramArguments<\/key>\s*<array>\s*<string>([^<]*)<\/string>/.exec(text);
  return match ? unescapeXml(match[1]) : undefined;
}

/** A path the system may delete or move: a translocated copy (Gatekeeper's random read-only mount) or a mounted disk image. */
export const isTemporaryPath = (execPath: string) => execPath.includes('/AppTranslocation/') || execPath.startsWith('/Volumes/');

export interface LoginState { enabled: boolean; path?: string }
export function readLogin(home: string): LoginState {
  let text: string;
  try { text = fs.readFileSync(agentPath(home), 'utf8'); } catch { return { enabled: false }; }
  return { enabled: true, path: recordedPath(text) };
}

/** Writes the agent (atomically). Refuses a temporary path. Returns what happened. */
export function enableLogin(home: string, execPath: string): 'written' | 'temporary' | 'failed' {
  if (isTemporaryPath(execPath)) return 'temporary';
  const file = agentPath(home), temp = `${file}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(temp, plistText(execPath));
    fs.renameSync(temp, file);
    return 'written';
  } catch {
    try { fs.unlinkSync(temp); } catch { /* Nothing to clean. */ }
    return 'failed';
  }
}

export function disableLogin(home: string): void {
  try { fs.unlinkSync(agentPath(home)); } catch { /* Already gone. */ }
}

/**
 * What a start should do about the agent. `choice` is the person's stored answer (undefined = never decided or unreadable).
 * Only an explicit yes writes, only an explicit no removes, and a temporary path never writes.
 */
export function loginAction(input: { choice: boolean | undefined; state: LoginState; runningPath: string }): 'write' | 'remove' | 'none' {
  const { choice, state, runningPath } = input;
  if (choice === true) return isTemporaryPath(runningPath) ? 'none' : !state.enabled || state.path !== runningPath ? 'write' : 'none';
  if (choice === false) return state.enabled ? 'remove' : 'none';
  return 'none';
}

/** The start-up step: apply `loginAction` against a home folder. Returns the action taken (a refused write reports 'none'). */
export function syncLogin(home: string, execPath: string, choice: boolean | undefined): 'write' | 'remove' | 'none' {
  const action = loginAction({ choice, state: readLogin(home), runningPath: execPath });
  if (action === 'write') return enableLogin(home, execPath) === 'written' ? 'write' : 'none';
  if (action === 'remove') disableLogin(home);
  return action;
}
