// Exécuté par npm version avant son commit, ou en lecture seule dans GitHub Actions.
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const { version } = require('../package.json');
const lock = require('../package-lock.json');
const check = process.argv.includes('--check');

if (!/^\d+\.\d+\.\d+$/.test(version) || lock.version !== version || lock.packages[''].version !== version) {
  throw new Error('Versions npm incohérentes ou version stable invalide.');
}
if (check && process.env.GITHUB_REF_NAME && process.env.GITHUB_REF_NAME !== 'v' + version) {
  throw new Error('Le tag doit correspondre à la version npm.');
}
const manifests = [
  ['src-tauri/tauri.conf.json', /("version": ")\d+\.\d+\.\d+(?=")/],
  ['src-tauri/Cargo.toml', /(\[package\]\r?\nname = "ai-usage-monitor-tauri"\r?\nversion = ")\d+\.\d+\.\d+(?=")/],
  ['src-tauri/Cargo.lock', /(\[\[package\]\]\r?\nname = "ai-usage-monitor-tauri"\r?\nversion = ")\d+\.\d+\.\d+(?=")/],
];
for (const [file, pattern] of manifests) {
  const source = fs.readFileSync(file, 'utf8');
  if (!pattern.test(source)) throw new Error('Version introuvable dans ' + file);
  const updated = source.replace(pattern, (_, prefix) => prefix + version);
  if (check && updated !== source) throw new Error('Version incohérente dans ' + file);
  if (!check && updated !== source) fs.writeFileSync(file, updated);
}
if (!check) execFileSync('git', ['add', '--', ...manifests.map(([file]) => file)]);
