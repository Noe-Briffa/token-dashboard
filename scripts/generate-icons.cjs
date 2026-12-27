const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const assets = path.resolve(__dirname, '../assets');
const output = fs.mkdtempSync(path.join(os.tmpdir(), 'dashboard-icons-'));
try {
  execFileSync(process.execPath, [
    require.resolve('@tauri-apps/cli/tauri.js'), 'icon', path.join(assets, 'logo.svg'), '--output', output,
  ], { stdio: 'inherit' });
  fs.copyFileSync(path.join(output, 'icon.ico'), path.join(assets, 'icon.ico'));
  fs.copyFileSync(path.join(output, '32x32.png'), path.join(assets, 'tray.png'));
} finally {
  fs.rmSync(output, { recursive: true, force: true });
}
