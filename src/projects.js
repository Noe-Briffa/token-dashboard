import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function openCodexState(home) {
  const file = fs.readdirSync(home).filter(name => /^state_\d+\.sqlite$/.test(name))
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))[0];
  return file ? new DatabaseSync(path.join(home, file), { readOnly: true }) : null;
}

// Les anciens journaux gardent le dossier de création, même après un déplacement dans Codex.
function normalize(folder) {
  const value = folder?.replace(/^\\\\\?\\/, '').replaceAll('\\', '/').replace(/\/+$/, '') || '';
  return /^[a-z]:/i.test(value) ? value.toLowerCase() : value;
}

export function projectResolver(home) {
  const roots = new Map(), threads = new Map(), names = new Map(), resolved = new Map();
  let state;
  try {
    state = openCodexState(home);
    if (state) {
      const tables = new Set(state.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name));
      if (tables.has('projects') && tables.has('project_roots')) {
        for (const row of state.prepare('SELECT p.id, p.name, r.path FROM projects p JOIN project_roots r ON p.id=r.project_id').iterate()) {
          if (!row.name || !row.path) continue;
          names.set(row.id, row.name);
          roots.set(normalize(row.path), row.name);
        }
      }
      const cols = new Set(state.prepare('PRAGMA table_info(threads)').all().map(row => row.name));
      if (cols.has('cwd')) {
        const fields = ['id', 'cwd', 'project_id', 'attached_thread_parent_id'].filter(key => cols.has(key));
        for (const row of state.prepare('SELECT ' + fields.join(',') + ' FROM threads').iterate()) threads.set(row.id, row);
      }
    }
  } catch {
    // Une base Codex absente, verrouillée ou plus ancienne ne doit pas bloquer le tableau de bord.
  } finally { state?.close(); }

  function projectAt(folder) {
    const key = normalize(folder);
    if (roots.has(key)) return roots.get(key);
    if (resolved.has(key)) return resolved.get(key);
    let name;
    // N'interroger que les chemins locaux Windows. Les jonctions peuvent conserver un ancien nom.
    if (process.platform === 'win32' && /^[a-z]:\//.test(key) && roots.size) {
      try { name = roots.get(normalize(fs.realpathSync.native(key))); } catch { /* Dossier historique supprimé. */ }
    }
    resolved.set(key, name);
    return name;
  }
  const sessions = new Map();
  return (platform, id, original) => {
    if (platform !== 'codex') return original;
    const session = id.split(/[~:]/, 1)[0];
    if (!sessions.has(session)) {
      const thread = threads.get(session);
      const parent = threads.get(thread?.attached_thread_parent_id);
      sessions.set(session, names.get(thread?.project_id) || projectAt(thread?.cwd)
        || names.get(parent?.project_id) || projectAt(parent?.cwd));
    }
    return sessions.get(session) || projectAt(original) || original;
  };
}
