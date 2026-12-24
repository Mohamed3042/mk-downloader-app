// electron-builder afterPack hook. On macOS it copies the prepared tools into the app after the
// universal merge and before signing, so the signature seal covers them and the 700 MB folder is
// not carried through three packing passes. Windows keeps extraResources; the hook does nothing there.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

// The two per-architecture passes of a universal build run this hook too; they must stay without tools.
function shouldCopyTools(platform, appOutDir) {
  return platform === 'darwin' && !/-(x64|arm64)-temp$/.test(path.basename(appOutDir));
}

async function afterPack(context) {
  if (!shouldCopyTools(context.electronPlatformName, context.appOutDir)) return;
  const source = path.resolve('vendor/mac-universal');
  if (!fs.existsSync(path.join(source, 'manifest.json'))) throw new Error('vendor/mac-universal is missing. Run "npm run tools:mac" on a Mac first.');
  const resources = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, 'Contents', 'Resources');
  const tools = path.join(resources, 'tools');
  fs.rmSync(tools, { recursive: true, force: true });
  execFileSync('/usr/bin/ditto', [source, tools], { stdio: 'pipe' });
  execFileSync('/usr/bin/ditto', [path.resolve('licenses'), path.join(tools, 'licenses', 'upstream')], { stdio: 'pipe' });
}

module.exports = afterPack;
module.exports.default = afterPack;
module.exports.shouldCopyTools = shouldCopyTools;
