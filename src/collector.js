import { historyStart } from './quota-quality.js';
import { activityProfile, quotaPlan, shortForecast } from './quota-plan.js';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import zlib from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { Writable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const codexHome = () => process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
export const defaultCodexRoot = () => path.join(codexHome(), 'sessions');
export const defaultCodexAuth = () => path.join(codexHome(), 'auth.json');
export const defaultOpenCodeDatabase = () => path.join(os.homedir(), '.local', 'share', 'opencode', 'opencode.db');

export function openDatabase(file) {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY, agent TEXT NOT NULL, source_path TEXT NOT NULL UNIQUE,
      project TEXT, model TEXT, started_at TEXT, ended_at TEXT,
      duration_seconds INTEGER NOT NULL DEFAULT 0, input_tokens INTEGER NOT NULL DEFAULT 0,
      cached_input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0,
      reasoning_tokens INTEGER NOT NULL DEFAULT 0, total_tokens INTEGER NOT NULL DEFAULT 0,
      model_calls INTEGER NOT NULL DEFAULT 0,
      estimated_cost_usd REAL, updated_at TEXT NOT NULL
    );
  `);
  const columns = new Set(db.prepare('PRAGMA table_info(sessions)').all().map((column) => column.name));
  if (!columns.has('platform')) db.exec("ALTER TABLE sessions ADD COLUMN platform TEXT NOT NULL DEFAULT 'codex'");
  if (!columns.has('reported_cost_usd')) db.exec('ALTER TABLE sessions ADD COLUMN reported_cost_usd REAL');
  if (!columns.has('provider')) db.exec('ALTER TABLE sessions ADD COLUMN provider TEXT');
  if (!columns.has('long_context')) db.exec('ALTER TABLE sessions ADD COLUMN long_context INTEGER NOT NULL DEFAULT 0');
  if (!columns.has('model_calls')) db.exec('ALTER TABLE sessions ADD COLUMN model_calls INTEGER NOT NULL DEFAULT 0');
  db.exec(`
    CREATE TABLE IF NOT EXISTS model_pricing (
      platform TEXT NOT NULL, model TEXT NOT NULL,
      input_usd_per_million REAL NOT NULL DEFAULT 0,
      cached_input_usd_per_million REAL NOT NULL DEFAULT 0,
      output_usd_per_million REAL NOT NULL DEFAULT 0,
      reasoning_usd_per_million REAL NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (platform, model)
    );
    CREATE INDEX IF NOT EXISTS sessions_started_at ON sessions(started_at);
    CREATE INDEX IF NOT EXISTS sessions_project ON sessions(project);
    CREATE INDEX IF NOT EXISTS sessions_platform_model ON sessions(platform, model);
    CREATE TABLE IF NOT EXISTS limits_history (
      taken_at TEXT PRIMARY KEY, plan TEXT,
      primary_remaining REAL, secondary_remaining REAL
    );
    CREATE INDEX IF NOT EXISTS limits_history_taken_at ON limits_history(taken_at);
    CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS opencode_skill_events (
      id TEXT PRIMARY KEY,
      day TEXT NOT NULL,
      skill TEXT NOT NULL,
      agent TEXT,
      time_created INTEGER NOT NULL,
      imported_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS opencode_skill_events_day ON opencode_skill_events(day);
    INSERT OR IGNORE INTO app_settings (key, value) VALUES ('codex_desktop_subscription', 'true');
    INSERT OR IGNORE INTO app_settings (key, value) SELECT 'openai_subscription', value FROM app_settings WHERE key='codex_desktop_subscription';
    INSERT OR IGNORE INTO app_settings (key, value) VALUES ('openai_subscription', 'true');
  `);
  const historyCols = new Set(db.prepare('PRAGMA table_info(limits_history)').all().map((c) => c.name));
  for (const column of ['primary_reset', 'secondary_reset']) {
    if (!historyCols.has(column)) db.exec(`ALTER TABLE limits_history ADD COLUMN ${column} TEXT`);
  }
  for (const column of ['predicted_24h','raw_spend_24h']) {
    if (!historyCols.has(column)) db.exec(`ALTER TABLE limits_history ADD COLUMN ${column} REAL`);
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS quota_files(file TEXT PRIMARY KEY, size INTEGER, modified REAL, offset INTEGER, created REAL);
    CREATE TABLE IF NOT EXISTS quota_logs(
      plan TEXT NOT NULL, bucket INTEGER NOT NULL, taken_at TEXT NOT NULL,
      primary_remaining REAL, secondary_remaining REAL, primary_reset TEXT, secondary_reset TEXT,
      PRIMARY KEY(plan,bucket));
    CREATE INDEX IF NOT EXISTS quota_logs_time ON quota_logs(plan,taken_at);
    CREATE TEMP VIEW IF NOT EXISTS quota_samples AS
      SELECT taken_at, plan, primary_remaining, secondary_remaining, primary_reset, secondary_reset,
        predicted_24h, raw_spend_24h FROM limits_history
      UNION ALL
      SELECT taken_at, plan, primary_remaining, secondary_remaining, primary_reset, secondary_reset,
        NULL, NULL FROM quota_logs l WHERE NOT EXISTS
        (SELECT 1 FROM limits_history h WHERE h.plan=l.plan
          AND h.taken_at BETWEEN strftime('%Y-%m-%dT%H:%M:%fZ',l.taken_at,'-90 seconds')
          AND strftime('%Y-%m-%dT%H:%M:%fZ',l.taken_at,'+90 seconds')
          AND (l.secondary_remaining IS NULL OR h.secondary_reset=l.secondary_reset)
          AND (l.primary_remaining IS NULL OR h.primary_reset=l.primary_reset));
  `);
  const pricingCols = new Set(db.prepare('PRAGMA table_info(model_pricing)').all().map((c) => c.name));
  if (!pricingCols.has('cache_writes_usd_per_million')) db.exec('ALTER TABLE model_pricing ADD COLUMN cache_writes_usd_per_million REAL');
  if (!pricingCols.has('provider')) db.exec('ALTER TABLE model_pricing ADD COLUMN provider TEXT');
  if (!pricingCols.has('pricing_unit')) db.exec("ALTER TABLE model_pricing ADD COLUMN pricing_unit TEXT NOT NULL DEFAULT 'per_1M_tokens'");
  if (!pricingCols.has('per_minute_usd')) db.exec('ALTER TABLE model_pricing ADD COLUMN per_minute_usd REAL');
  if (!pricingCols.has('color')) db.exec('ALTER TABLE model_pricing ADD COLUMN color TEXT');
  db.exec("DELETE FROM model_pricing WHERE platform='opencode' AND model LIKE '{%\"id\"%'");
  // Les anciennes sauvegardes plaçaient l'unité dans le champ numérique du prix par minute.
  db.exec("UPDATE model_pricing SET per_minute_usd=NULL WHERE pricing_unit='per_1M_tokens' AND per_minute_usd='per_1M_tokens'");
  db.exec("UPDATE model_pricing SET provider=pricing_unit, pricing_unit='per_1M_tokens', per_minute_usd=CAST(provider AS REAL) WHERE pricing_unit='openai' AND per_minute_usd IN ('per_1M_tokens','openai') AND (provider IS NULL OR CAST(CAST(provider AS REAL) AS TEXT)=provider)");
  db.exec("UPDATE model_pricing SET input_usd_per_million=0, cached_input_usd_per_million=0, output_usd_per_million=0, reasoning_usd_per_million=0 WHERE model LIKE 'muse-spark-%-free' AND input_usd_per_million=0.1 AND cached_input_usd_per_million=0.002 AND output_usd_per_million=0.2 AND reasoning_usd_per_million=0.2");
  // fix historic opencode totals that excluded cached reads (total = input+output+reasoning)
  try { db.exec("UPDATE sessions SET total_tokens = input_tokens + cached_input_tokens + output_tokens + reasoning_tokens WHERE platform='opencode' AND total_tokens = input_tokens + output_tokens + reasoning_tokens AND cached_input_tokens > 0"); } catch {}
  return db;
}

export function filesUnder(root) {
  const found = [];
  const visit = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const item = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(item);
      else if (entry.isFile() && /\.jsonl(?:\.zst)?$/.test(entry.name)) found.push(item);
    }
  };
  if (fs.existsSync(root)) visit(root);
  if (root === defaultCodexRoot()) {
    const archive = path.join(codexHome(), 'archived_sessions');
    if (fs.existsSync(archive)) visit(archive);
  }
  // Pendant la compression ou le déplacement, le même journal peut exister sous les deux formes.
  const plain = new Set(found.filter((file) => file.endsWith('.jsonl')).map((file) => path.basename(file)));
  return found.filter((file) => !file.endsWith('.zst') || !plain.has(path.basename(file, '.zst'))).sort();
}

function statSignature(file) {
  try {
    const stat = fs.statSync(file);
    return `${file}:${stat.size}:${stat.mtimeMs}`;
  } catch { return `${file}:missing`; }
}

function sourceSignature(files) {
  return files.map(statSignature).join('|');
}

function openCodeSignature(file) {
  return sourceSignature([file, `${file}-wal`]);
}

function lineReader(onLine) {
  let parts = [];
  const emit = (tail) => {
    const line = parts.length ? Buffer.concat([...parts, tail]) : tail;
    parts = [];
    // Les réponses et pièces jointes peuvent occuper plusieurs Mo. Seul leur horodatage sert.
    const head = line.toString('utf8', 0, 160);
    onLine(/"type"\s*:\s*"(response_item|compacted)"/.test(head) ? head : line.toString('utf8'));
  };
  return {
    push(block) {
      let start = 0;
      for (let i = block.indexOf(10); i !== -1; i = block.indexOf(10, start)) {
        emit(block.subarray(start, i));
        start = i + 1;
      }
      if (start < block.length) parts.push(Buffer.from(block.subarray(start)));
    },
    end() { if (parts.length) emit(Buffer.alloc(0)); },
  };
}

function readLinesSync(file, onLine) {
  const descriptor = fs.openSync(file, 'r');
  const buffer = Buffer.allocUnsafe(256 * 1024);
  const lines = lineReader(onLine);
  try {
    let bytesRead;
    while ((bytesRead = fs.readSync(descriptor, buffer, 0, buffer.length, null)) > 0) {
      lines.push(buffer.subarray(0, bytesRead));
    }
    lines.end();
  } finally { fs.closeSync(descriptor); }
}

async function readZstdLines(file, onLine) {
  if (!zlib.createZstdDecompress) throw new Error('Node.js 24 requis pour lire les archives Codex Zstandard.');
  const lines = lineReader(onLine);
  await pipeline(fs.createReadStream(file, { highWaterMark: 512 * 1024 }),
    zlib.createZstdDecompress({ chunkSize: 512 * 1024 }),
    new Writable({
      write(block, encoding, done) {
        try { lines.push(block); done(); } catch (error) { done(error); }
      },
    }));
  lines.end();
}

const integer = (value) => Number.isFinite(Number(value)) ? Number(value) : 0;
const timestampMs = (value) => Number.isNaN(Date.parse(value || '')) ? null : Date.parse(value);
const parisHour = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Paris', hour: '2-digit', hourCycle: 'h23' });
const codexCaches = new WeakMap();
// Évite de désérialiser la projection et de recompter les sessions sans changement.
// Les compteurs SQLite couvrent les écritures locales et les autres connexions.
const lastScan = new WeakMap();
function revision(db) {
  return db.prepare("SELECT total_changes() || ':' || data_version rev FROM pragma_data_version").get().rev;
}

const openCodeCaches = new WeakMap();
const openCodeSkillCaches = new WeakMap();
const OPEN_CODE_REFRESH_INTERVAL_MS = 5 * 60 * 1000;
const OPEN_CODE_SKILLS_INTERVAL_MS = 15 * 60 * 1000;

// Tarifs Standard, USD par million de tokens. Voir les fiches OpenAI liées dans le README.
const codexPricing = new Map([
  ['gpt-6.3-astra', { input: 8, cached: 0.4, output: 40 }],
  ['gpt-6.2-sol', { input: 2, cached: 0.1, output: 10 }],
]);

// Familles tarifaires : un nouveau modele herite du tarif famille tant que sa ligne reste a 0.
const FAMILY_PRICING = [
  { match: 'muse-spark', input: 0.10, cached: 0.002, output: 0.20, reasoning: 0.20, provider: 'meta' },
];
const familyPricingFor = (model) => String(model).endsWith('-free') ? undefined : FAMILY_PRICING.find((entry) => String(model).split('/').pop().startsWith(entry.match));

export const UNCERTAIN_MODEL = 'Modèle incertain'; // bucket sans modèle prouvé, exclu du top modèle

// Contract shared by current Codex collector and future OpenCode/Claude collectors.
const clampFuture = (value) => {
  if (!value) return value;
  const time = Date.parse(value);
  return Number.isFinite(time) && time > Date.now() ? new Date().toISOString() : value;
};
export function normalizeSession(session) {
  return {
    platform: session.platform, provider: session.provider || null, agent: session.agent, id: session.id, sourcePath: session.sourcePath,
    project: session.project || null, model: session.model || null, startedAt: clampFuture(session.startedAt || null),
    endedAt: clampFuture(session.endedAt || null), durationSeconds: integer(session.durationSeconds),
    input: integer(session.input), cached: integer(session.cached), output: integer(session.output),
    reasoning: integer(session.reasoning), total: integer(session.total),
    modelCalls: integer(session.modelCalls), longContext: Boolean(session.longContext),
    reportedCost: session.reportedCost == null || session.reportedCost === '' ? null : (Number.isFinite(Number(session.reportedCost)) ? Number(session.reportedCost) : null)
  };
}

// Exception demandée : ce handoff ChatGPT appartient à ePortfolio (aucune métadonnée Codex ne le dit).
const PROJECT_OVERRIDES = [
  ['referenced-chatgpt-conversation-this-is-an', 'C:\\Users\\noebr\\Documents\\Documents\\Projets\\ePortfolio'],
];
const applyProjectOverride = (project) => {
  if (!project) return project;
  const hit = PROJECT_OVERRIDES.find(([match]) => project.includes(match));
  return hit ? hit[1] : project;
};

export function parseCodexSession(file) {
  const parser = codexParser(file);
  readLinesSync(file, parser.onLine);
  return parser.finish();
}

// Seule la première mesure d'une reprise peut répéter le dernier appel d'un autre journal.
// Les compteurs et l'identifiant du fil distinguent les appels de même taille et les sous-agents.
function replayFiles(boundaries) {
  const ends = new Map(), repeated = new Set();
  for (const [file, { end, endAt }] of boundaries) {
    if (end && (!ends.has(end) || ends.get(end).at > endAt)) ends.set(end, { file, at: endAt });
  }
  for (const [file, { head, startAt }] of boundaries) {
    const prior = ends.get(head);
    if (prior && prior.file !== file && prior.at < startAt) repeated.add(file);
  }
  return repeated;
}

export async function readCodexFiles(root, files = filesUnder(root), reused = []) {
  const sessions = [], pending = new Map(), boundaries = new Map(reused);
  for (const file of files) {
    const parser = codexParser(file);
    if (file.endsWith('.zst')) await readZstdLines(file, parser.onLine);
    else readLinesSync(file, parser.onLine);
    const boundary = parser.boundary();
    boundaries.set(file, boundary);
    if (boundary.head) pending.set(file, parser.finish);
    else {
      const rows = parser.finish();
      if (Array.isArray(rows)) sessions.push(...rows);
    }
  }
  const repeated = replayFiles(boundaries);
  // Une ancienne source arrivée ou retirée peut modifier le résultat d'une reprise inchangée.
  if (reused.some(([file, info]) => Boolean(info.skipped) !== repeated.has(file))) {
    return readCodexFiles(root);
  }
  for (const [file, finish] of pending) {
    const skipped = repeated.has(file);
    boundaries.get(file).skipped = skipped;
    const rows = finish(skipped);
    if (Array.isArray(rows)) sessions.push(...rows);
  }
  const sourceSessions = new Set(sessions.map((row) => row.id.split(/[~:]/, 1)[0])).size;
  const result = { source: root, platform: 'codex', sourceSessions, filesRead: files.length, filesReused: reused.length, replays: repeated.size };
  if (!boundaries.size) result.status = 'not_connected';
  return { sessions, result, boundaries: [...boundaries] };
}

function codexParser(file) {
  let meta = {}, startedAt = null, endedAt = null;
  const snap = (candidate) => ({ input: integer(candidate.input_tokens), cached: integer(candidate.cached_input_tokens), output: integer(candidate.output_tokens), reasoning: integer(candidate.reasoning_output_tokens), total: integer(candidate.total_tokens) });
  const modelSeq = [];
  let currentModel = null;
  const buckets = new Map();
  let previous = null, resume = null, lastObserved = null;
  const fingerprint = (snapshot, last) => {
    const thread = meta.id || meta.session_id;
    return thread && snapshot?.stamp && last?.total_tokens > 0
      ? JSON.stringify([thread, snapshot.usage, snap(last)]) : null;
  };
  const stampOnly = /"timestamp"\s*:\s*"([^"]+)"/;
  const onLine = (line) => {
    if (!line) return;
    if (!line.includes('total_token_usage') && !line.includes('session_meta') && !line.includes('turn_context')) {
      const match = stampOnly.exec(line);
      const stamp = match && match[1];
      if (stamp && (!startedAt || stamp < startedAt)) startedAt = stamp;
      if (stamp && (!endedAt || stamp > endedAt)) endedAt = stamp;
      return;
    }
    let record;
    try { record = JSON.parse(line); } catch { return; }
    const stamp = record?.timestamp;
    if (!record || (stamp && timestampMs(stamp) == null)) return;
    if (stamp && (!startedAt || stamp < startedAt)) startedAt = stamp;
    if (stamp && (!endedAt || stamp > endedAt)) endedAt = stamp;
    // Le contexte hérité d'un sous-agent peut contenir les métadonnées du parent.
    if (record.type === 'session_meta' && !meta.id && !meta.session_id) meta = record.payload || {};
    if (record.type === 'turn_context' && record.payload?.model) {
      currentModel = record.payload.model;
      if (!modelSeq.includes(currentModel)) modelSeq.push(currentModel);
    }
    const candidate = record.payload?.info?.total_token_usage;
    if (!candidate || !Number.isFinite(candidate.total_tokens)) return;
    const snapshot = { stamp, usage: snap(candidate), model: currentModel };
    const last = record.payload.info.last_token_usage;
    if (!previous || previous.usage.total !== snapshot.usage.total) lastObserved = { snapshot, last };
    let increment = snapshot.usage;
    if (!previous) {
      // Une reprise peut commencer par un cumul hérité. Vérifier le dernier appel après lecture.
      if (!last || !Number.isFinite(last.total_tokens) || last.total_tokens > candidate.total_tokens || (last.total_tokens !== candidate.total_tokens && !meta.history_base)) {
        previous = snapshot;
        return;
      }
      increment = snap(last);
      if (meta.history_base && increment.total > 0) resume = { snapshot, increment, key: fingerprint(snapshot, last) };
    } else if (snapshot.usage.total >= previous.usage.total) {
      increment = {};
      for (const field of ['input', 'cached', 'output', 'reasoning', 'total']) increment[field] = Math.max(0, snapshot.usage[field] - previous.usage[field]);
    }
    previous = snapshot;
    if (increment.total <= 0) return;
    const day = snapshot.stamp ? parisDate.format(new Date(snapshot.stamp)) : null;
    const hour = snapshot.stamp ? parisHour.format(new Date(snapshot.stamp)) : null;
    const longContext = (!meta.model_provider || meta.model_provider === 'openai') && codexPricing.has(snapshot.model) && increment.input > 272000;
    const key = `${day || 'unknown'}\u0000${hour || ''}\u0000${snapshot.model || ''}\u0000${longContext}`;
    const delta = buckets.get(key) || { day, hour, longContext, model: snapshot.model, firstAt: snapshot.stamp, lastAt: snapshot.stamp, input: 0, cached: 0, output: 0, reasoning: 0, total: 0, calls: 0, proven: snapshot.model != null };
    if (resume?.snapshot === snapshot) resume.bucket = delta;
    else if (resume?.bucket === delta && delta.calls === 1) resume.nextAt = snapshot.stamp;
    delta.firstAt = delta.firstAt || snapshot.stamp;
    delta.lastAt = snapshot.stamp || delta.lastAt;
    for (const field of ['input', 'cached', 'output', 'reasoning', 'total']) delta[field] += increment[field];
    delta.calls++;
    delta.proven = delta.proven || snapshot.model != null;
    buckets.set(key, delta);
  };
  const boundary = () => ({
    head: resume?.key, startAt: timestampMs(resume?.snapshot.stamp),
    end: fingerprint(lastObserved?.snapshot, lastObserved?.last), endAt: timestampMs(lastObserved?.snapshot.stamp),
  });
  const finish = (skip = false) => {
    if (skip && resume?.bucket) {
      const { bucket, increment } = resume;
      for (const field of ['input', 'cached', 'output', 'reasoning', 'total']) bucket[field] -= increment[field];
      bucket.firstAt = resume.nextAt;
      bucket.calls--;
      if (!bucket.calls) {
        for (const [key, value] of buckets) if (value === bucket) buckets.delete(key);
      }
    }
    return codexRows(file, meta, startedAt, endedAt, buckets, modelSeq, currentModel);
  };
  return { onLine, boundary, finish };
}

function codexRows(file, meta, startedAt, endedAt, buckets, modelSeq, currentModel) {
  const stem = path.basename(file).replace(/\.jsonl(?:\.zst)?$/, ''); // rollout-<ts>-<uuid>[_<fork>]
  const fork = stem.includes('_') ? stem.slice(stem.lastIndexOf('_') + 1) : '';
  const sessionId = meta.session_id || meta.id || stem;
  const thread = meta.id && meta.id !== sessionId ? meta.id : '';
  const fileId = [sessionId, thread, fork].filter(Boolean).join('~');
  const singleModel = modelSeq.length === 1 ? modelSeq[0] : null;
  const fallbackModel = currentModel || meta.model || singleModel;
  const relabeledBuckets = new Map();
  for (const bucket of buckets.values()) {
    // Sans modèle prouvé ni modèle de session, pas d'imputation silencieuse.
    if (!bucket.model) bucket.model = bucket.proven ? fallbackModel : (meta.model || singleModel || UNCERTAIN_MODEL);
    const key = `${bucket.day || 'unknown'}\u0000${bucket.hour || ''}\u0000${bucket.model || ''}\u0000${bucket.longContext}`;
    const current = relabeledBuckets.get(key);
    if (!current) relabeledBuckets.set(key, bucket);
    else {
      for (const field of ['input', 'cached', 'output', 'reasoning', 'total', 'calls']) current[field] += bucket[field];
      current.lastAt = bucket.lastAt || current.lastAt;
    }
  }
  const finalBuckets = relabeledBuckets;
  const agent = meta.parent_thread_id || meta.source?.subagent ? 'Codex · sous-agent' : meta.originator === 'Codex Desktop' ? 'Codex Desktop' : 'Codex CLI';
  const base = { platform: 'codex', provider: meta.model_provider || 'openai', agent, project: applyProjectOverride(meta.cwd), sourcePath: file };
  if (!finalBuckets.size) return normalizeSession({ ...base, id: fileId, model: fallbackModel, startedAt: meta.timestamp || startedAt, endedAt });
  return [...finalBuckets.values()].map((bucket) => {
    const isSingle = finalBuckets.size === 1;
    const dayStamp = bucket.day ? new Date(`${bucket.day}T12:00:00Z`).toISOString() : (meta.timestamp || startedAt);
    const tier = bucket.longContext ? ':long' : '';
    const id = isSingle ? fileId : `${fileId}:${bucket.day || 'unknown'}${bucket.hour ? `:${bucket.hour}` : ''}${bucket.model ? `:${bucket.model}` : ''}${tier}`;
    const start = timestampMs(bucket.firstAt), end = timestampMs(bucket.lastAt);
    return normalizeSession({
      ...base, id, sourcePath: isSingle ? file : `${file}:${bucket.day || 'unknown'}:${bucket.hour || 'unknown'}:${bucket.model || 'unknown'}${tier}`,
      model: bucket.model, longContext: bucket.longContext, startedAt: bucket.firstAt || dayStamp, endedAt: bucket.lastAt || dayStamp,
      durationSeconds: start && end ? Math.max(0, Math.round((end - start) / 1000)) : 0,
      input: bucket.input, cached: bucket.cached, output: bucket.output, reasoning: bucket.reasoning, total: bucket.total, modelCalls: bucket.calls,
    });
  });
}

export function importSessions(db, sessions) {
  const upsert = db.prepare(`
    INSERT OR REPLACE INTO sessions (id, platform, provider, agent, source_path, project, model, started_at, ended_at, duration_seconds, input_tokens, cached_input_tokens, output_tokens, reasoning_tokens, total_tokens, model_calls, long_context, reported_cost_usd, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  let imported = 0;
  const seen = new Set();
  const ensurePricing = db.prepare(`INSERT OR IGNORE INTO model_pricing
    (platform, model, input_usd_per_million, cached_input_usd_per_million, output_usd_per_million,
     reasoning_usd_per_million, provider, pricing_unit, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'per_1M_tokens', datetime('now'))`);
  for (const raw of sessions) {
    const item = normalizeSession(raw);
    upsert.run(item.id, item.platform, item.provider, item.agent, item.sourcePath, item.project, item.model, item.startedAt, item.endedAt, item.durationSeconds, item.input, item.cached, item.output, item.reasoning, item.total, item.modelCalls, Number(item.longContext), item.reportedCost, new Date().toISOString());
    imported++;
    const key = `${item.platform}__${item.model}`;
    if (!item.model || seen.has(key)) continue;
    seen.add(key);
    const standard = item.platform === 'codex' && (!item.provider || item.provider === 'openai')
      ? codexPricing.get(item.model) : null;
    const rates = standard || familyPricingFor(item.model);
    ensurePricing.run(item.platform, item.model, rates?.input ?? 0, rates?.cached ?? 0,
      rates?.output ?? 0, rates?.reasoning ?? 0, rates?.provider || item.provider);
  }
  return imported;
}

function runIsolatedCollector(mode, source, args = []) {
  const worker = path.join(path.dirname(fileURLToPath(import.meta.url)), 'opencode-worker.mjs');
  const child = spawnSync(process.execPath, [worker, mode, source, ...args], {
    encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: process.versions.electron ? '1' : process.env.ELECTRON_RUN_AS_NODE },
  });
  if (child.error) throw child.error;
  if (child.status !== 0) throw new Error(child.stderr.trim() || `${mode} worker exited with ${child.status}`);
  return JSON.parse(child.stdout);
}

function runIsolatedCollectorAsync(mode, source, timeoutMs = 120000, args = [], reused = []) {
  const worker = path.join(path.dirname(fileURLToPath(import.meta.url)), 'opencode-worker.mjs');
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [worker, mode, source, ...args], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: process.versions.electron ? '1' : process.env.ELECTRON_RUN_AS_NODE },
      windowsHide: true,
    });
    if (mode === 'codex-files') {
      child.stdin.on('error', reject);
      child.stdin.end(JSON.stringify(reused));
    }
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`${mode} worker timeout after ${timeoutMs}ms`));
    }, timeoutMs);
    child.once('error', (error) => { clearTimeout(timer); reject(error); });
    child.once('close', (status) => {
      clearTimeout(timer);
      if (status !== 0) return reject(new Error(stderr.trim() || `${mode} worker exited with ${status}`));
      try { resolve(JSON.parse(stdout)); } catch (error) { reject(error); }
    });
  });
}

// Avant 0.1.12, les relevés Codex avaient tous model_calls = 0. Leurs fichiers
// peuvent avoir disparu depuis la dernière ouverture. Garder ces relevés jusqu'au retour du fichier.
function clearCodexRows(db, files, full) {
  if (full) {
    db.exec("DELETE FROM app_settings WHERE key IN ('codex_projection_v2','codex_projection_v3'); DELETE FROM sessions WHERE platform='codex' AND model_calls>0");
  }
  const names = new Set(files.map((file) => path.basename(file, '.zst')));
  const old = db.prepare("SELECT id,source_path FROM sessions WHERE platform='codex' AND model_calls=0").all();
  const forget = db.prepare("DELETE FROM sessions WHERE id=? AND platform='codex'");
  for (const row of old) {
    const name = path.basename(row.source_path.split(/\.jsonl(?:\.zst)?(?::|$)/)[0]) + '.jsonl';
    if (names.has(name)) forget.run(row.id);
  }
}

function importIsolatedProjection(db, payload, platform, files = []) {
  if (payload.result.status === 'not_connected' || payload.result.error) return payload.result;
  db.exec('BEGIN');
  try {
    if (platform === 'codex') clearCodexRows(db, files, true);
    else db.prepare('DELETE FROM sessions WHERE platform=?').run(platform);
    const imported = importSessions(db, payload.sessions);
    const skillEventsImported = platform === 'opencode' ? importOpenCodeSkillEvents(db, payload.skillEvents) : 0;
    db.exec('COMMIT');
    return { ...payload.result, imported, skillEventsImported, skills: payload.skills || [] };
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch {}
    throw error;
  }
}

export function collectCodex(db, { root = defaultCodexRoot() } = {}) {
  const files = filesUnder(root);
  if (!files.length) return { imported: 0, source: root, platform: 'codex', status: 'not_connected' };
  const signature = sourceSignature(files), cache = codexCaches.get(db);
  if (cache?.root === root && cache.signature === signature) return { ...cache.result, imported: 0, skipped: true };
  try {
    const result = importIsolatedProjection(db, runIsolatedCollector('codex', root), 'codex', files);
    codexCaches.set(db, { root, signature, result });
    return result;
  } catch (error) {
    return { imported: 0, source: root, platform: 'codex', status: 'not_connected', error: error.message };
  }
}

const escapeLike = (value) => String(value).replace(/[\\%_]/g, (char) => '\\' + char);

export async function collectCodexAsync(db, { root = defaultCodexRoot() } = {}) {
  try {
    const files = filesUnder(root);
    if (!files.length) return { imported: 0, source: root, platform: 'codex', status: 'not_connected', filesRead: 0, filesReused: 0 };
    // Conserver les signatures prises AVANT la lecture. Un ajout pendant la collecte sera relu.
    const signatures = new Map(files.map((file) => [file, statSignature(file)]));
    const cache = lastScan.get(db);
    const unchanged = sourceSessions => ({ source: root, platform: 'codex', filesRead: 0,
      filesReused: files.length, imported: 0, skipped: true, sourceSessions });
    if (cache?.root === root && cache.signatures.size === files.length &&
        files.every(file => cache.signatures.get(file) === signatures.get(file)) && cache.rev === revision(db)) {
      return unchanged(cache.sourceSessions);
    }
    const saved = db.prepare("SELECT value FROM app_settings WHERE key='codex_projection_v3'").get();
    let previous = new Map();
    try { if (saved) previous = new Map(JSON.parse(saved.value)); } catch { /* Cache invalide, reconstruction complète. */ }
    const changed = files.filter((file) => previous.get(file)?.signature !== signatures.get(file));
    const removed = [...previous.keys()].filter((file) => !signatures.has(file));
    let incremental = previous.size > 0 && changed.length <= Math.ceil(files.length / 2)
      && changed.join(' ').length < 24000;
    const sourceCount = () => new Set(db.prepare("SELECT id FROM sessions WHERE platform='codex'").all()
      .map((row) => row.id.split(/[~:]/, 1)[0])).size;
    const rememberCount = () => {
      const sourceSessions = sourceCount();
      lastScan.set(db, { root, signatures, sourceSessions, rev:revision(db) });
      return sourceSessions;
    };
    if (!changed.length && !removed.length) return unchanged(rememberCount());
    const reused = files.filter((file) => previous.get(file)?.signature === signatures.get(file))
      .map((file) => [file, previous.get(file).boundary]);
    const payload = incremental
      ? await runIsolatedCollectorAsync('codex-files', root, 600000, changed, reused)
      : await runIsolatedCollectorAsync('codex', root, 600000);
    const { result } = payload;
    if (result.status === 'not_connected') return result;
    if (!result.filesReused) incremental = false;
    db.exec('BEGIN IMMEDIATE');
    try {
      clearCodexRows(db, incremental ? changed : files, !incremental);
      if (incremental) {
        const forget = db.prepare("DELETE FROM sessions WHERE platform='codex' AND (source_path = ? OR source_path LIKE ? ESCAPE '\\')");
        for (const file of [...changed, ...removed]) forget.run(file, escapeLike(file) + ':%');
      }
      const imported = importSessions(db, payload.sessions);
      const projection = payload.boundaries.map(([file, boundary]) => [file, { signature: signatures.get(file), boundary }]);
      db.prepare("INSERT OR REPLACE INTO app_settings (key,value) VALUES ('codex_projection_v3',?)").run(JSON.stringify(projection));
      db.exec('COMMIT');
      return { ...result, imported, sourceSessions: rememberCount() };
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  } catch (error) {
    return { imported: 0, source: root, platform: 'codex', status: 'not_connected', error: error.message };
  }
}

const iso = (milliseconds) => Number.isFinite(Number(milliseconds)) ? new Date(Number(milliseconds)).toISOString() : null;
const parisDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' });

export function parseOpenCodeSkillEvents(rows) {
  return rows.flatMap((row) => {
    const skill = String(row.skill || '').trim();
    const timestamp = Number(row.time_created);
    if (!row.id || !skill || !Number.isFinite(timestamp)) return [];
    return [{ id: row.id, day: parisDate.format(new Date(timestamp)), skill, agent: String(row.agent || '').trim() || null, time_created: timestamp }];
  });
}

export function parseOpenCodeSkills(rows) {
  const counts = new Map();
  for (const row of parseOpenCodeSkillEvents(rows.map((item, index) => ({ id: item.id || `row-${index}`, ...item })))) {
    const key = `${row.day}\u0000${row.skill}\u0000${row.agent || ''}`;
    const current = counts.get(key) || { day: row.day, skill: row.skill, agent: row.agent, activations: 0 };
    current.activations++;
    counts.set(key, current);
  }
  return [...counts.values()].sort((a, b) => a.day.localeCompare(b.day) || b.activations - a.activations || a.skill.localeCompare(b.skill));
}

function readOpenCodeSkillEventsFromDatabase(source, sinceMs = 0) {
  const hasPart = source.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='part'").get();
  if (!hasPart) return [];
  const rows = source.prepare(`
    SELECT p.id, p.time_created, s.agent, json_extract(p.data, '$.state.input.name') skill
    FROM part p LEFT JOIN session s ON s.id=p.session_id
    WHERE json_valid(p.data)
      AND json_extract(p.data, '$.type') = 'tool'
      AND json_extract(p.data, '$.tool') = 'skill'
      AND json_extract(p.data, '$.state.status') = 'completed'
      AND p.time_created >= ?
  `).all(Number(sinceMs) || 0);
  return parseOpenCodeSkillEvents(rows);
}

function readOpenCodeSkillsFromDatabase(source, sinceMs = 0) {
  return parseOpenCodeSkills(readOpenCodeSkillEventsFromDatabase(source, sinceMs));
}

export function importOpenCodeSkillEvents(db, events, importedAt = new Date().toISOString()) {
  const insert = db.prepare('INSERT OR IGNORE INTO opencode_skill_events (id, day, skill, agent, time_created, imported_at) VALUES (?, ?, ?, ?, ?, ?)');
  let imported = 0;
  for (const event of events || []) {
    const result = insert.run(event.id, event.day, event.skill, event.agent || null, event.time_created, importedAt);
    imported += Number(result.changes) || 0;
  }
  return imported;
}

export function readOpenCodeSkillEvents(file = defaultOpenCodeDatabase(), sinceMs = 0) {
  if (!fs.existsSync(file)) return [];
  let source;
  try {
    source = new DatabaseSync(file, { readOnly: true });
    return readOpenCodeSkillEventsFromDatabase(source, sinceMs);
  } catch { return []; }
  finally { source?.close(); }
}

export function readOpenCodeSkills(file = defaultOpenCodeDatabase(), sinceMs = 0) {
  return parseOpenCodeSkills(readOpenCodeSkillEvents(file, sinceMs));
}

// Limites Codex temps réel (fenêtre 5h + hebdo) via backend ChatGPT.
// Contrat : normalizeLimits(payload) pur et testable ; collectCodexLimits() fait IO + cache.
export function normalizeLimits(payload) {
  const remaining = (window) => {
    if (window?.used_percent == null || !Number.isFinite(Number(window.used_percent))) return null;
    const used = Math.min(100, Math.max(0, Number(window.used_percent)));
    const at = Number(window.reset_at) * 1000;
    return { remaining: 100 - used, resetsAt: Number.isFinite(at) && at > 0 ? new Date(at).toISOString() : null };
  };
  // OpenAI expose parfois une seule fenetre, voire inverse les slots : classer par duree.
  // 5 heures = 18000 s, hebdo = 604800 s (tolerance 5 %), repli positionnel sinon.
  const secondsOf = (window) => {
    for (const key of ['limit_window_seconds', 'limit_window_secs', 'window_seconds', 'window_secs']) {
      const n = Number(window?.[key]);
      if (Number.isFinite(n) && n > 0) return n;
    }
    for (const key of ['limit_window_minutes', 'window_minutes']) {
      const n = Number(window?.[key]);
      if (Number.isFinite(n) && n > 0) return n * 60;
    }
    return null;
  };
  const near = (secs, target) => secs !== null && Math.abs(secs - target) / target <= 0.05;
  const rate = payload?.rate_limit || {};
  let primary = null, secondary = null;
  const unclassified = [];
  for (const slot of [rate.primary_window, rate.secondary_window]) {
    const value = remaining(slot);
    if (!value) continue;
    const secs = secondsOf(slot);
    if (near(secs, 604800)) secondary ??= { ...value, seconds: secs };
    else if (near(secs, 18000)) primary ??= { ...value, seconds: secs };
    else unclassified.push({ value, secondarySlot: slot === rate.secondary_window });
  }
  for (const { value, secondarySlot } of unclassified) {
    if (secondarySlot && !secondary) { secondary = value; continue; }
    if (!primary) primary = value;
    else if (!secondary) secondary = value;
  }
  if (!primary && !secondary) return { status: 'empty', plan: payload?.plan_type || null, primary: null, secondary: null };
  return { status: 'connected', plan: payload?.plan_type || null, primary, secondary };
}

export async function planPeriods(plan, authFile=defaultCodexAuth(), fetchImpl=fetch) {
  const auth=JSON.parse(fs.readFileSync(authFile,'utf8'));
  const {access_token:token,account_id:id}=auth.tokens??{};
  if (!token || auth.auth_mode!=='chatgpt') return [];
  const res=await fetchImpl('https://chatgpt.com/backend-api/wham/usage/plan_limit_history?days=7',{
    headers:{Authorization:`Bearer ${token}`,...(id?{'ChatGPT-Account-ID':id}:{})},
    redirect:'error',signal:AbortSignal.timeout(10000)
  });
  if (!res.ok) return [];
  const data=await res.json();
  return (data.periods??[]).filter(p=>p?.plan_type===plan && p.window_minutes===10080 &&
      Number.isFinite(p.used_basis_points) && p.used_basis_points>=0 &&
      Date.parse(p.starts_at)<Date.parse(p.ends_at))
    .map(p=>({start:new Date(p.starts_at).toISOString(),end:new Date(p.ends_at).toISOString(),
      used:p.used_basis_points/100,partial:!p.accounting_complete || !data.coverage_complete,
      approximate:data.approximate!==false}));
}

let limitsCache = null; // ponytail: mémoire seule, un fetch / 5 min max, pas de table
let lastGoodLimits = null; // dernier succès, réaffiché en grisé en cas d'échec
export async function collectCodexLimits({ authFile = defaultCodexAuth(), cacheMs = 300000, fetchImpl = fetch, now = Date.now() } = {}) {
  if (limitsCache) {
    const failureTtl = limitsCache.data.status === 'connected' ? cacheMs : Math.min(cacheMs, 30000);
    const freshCycle = [limitsCache.data.primary,limitsCache.data.secondary]
      .every(item => !item?.resetsAt || Date.parse(item.resetsAt) > now);
    if (now >= limitsCache.at && now - limitsCache.at < failureTtl &&
        (limitsCache.data.status !== 'connected' || freshCycle)) return limitsCache.data;
  }
  const fail = (status, reason = null) => {
    const data = { status, reason, plan: lastGoodLimits?.plan || null, primary: lastGoodLimits?.primary || null, secondary: lastGoodLimits?.secondary || null, fetchedAt: lastGoodLimits?.fetchedAt || null };
    limitsCache = { at: now, data };
    return data;
  };
  let auth;
  try { auth = JSON.parse(fs.readFileSync(authFile, 'utf8')); } catch { return fail('not_connected'); }
  const token = auth?.tokens?.access_token, accountId = auth?.tokens?.account_id;
  if (auth?.auth_mode !== 'chatgpt' || !token) return fail(auth?.OPENAI_API_KEY ? 'not_applicable' : 'not_connected');
  try {
    const response = await fetchImpl('https://chatgpt.com/backend-api/wham/usage', {
      headers: { Authorization: `Bearer ${token}`, ...(accountId ? { 'ChatGPT-Account-ID': accountId } : {}) },
      signal: AbortSignal.timeout(10000),
    });
    if (response.status === 401) return fail('auth_expired');
    if (response.status === 429) return fail('rate_limited');
    if (!response.ok) return fail('service');
    let data;
    try { data = { ...normalizeLimits(await response.json()), fetchedAt: new Date(now).toISOString() }; }
    catch { return fail('service'); }
    limitsCache = { at: now, data };
    if (data.status === 'connected') lastGoodLimits = data;
    return data;
  } catch (error) {
    const cause = error?.cause || error;
    const code = cause?.code || error?.code;
    const reason = error?.name === 'TimeoutError' || code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT' ? 'timeout'
      : code === 'ENOTFOUND' || code === 'EAI_AGAIN' ? 'dns'
        : code === 'CERT_HAS_EXPIRED' || code === 'ERR_TLS_CERT_ALTNAME_INVALID' ? 'tls'
          : code === 'ECONNRESET' || code === 'ECONNREFUSED' ? 'connection' : 'unknown';
    return fail('network', reason);
  }
}

export function recordLimitsHistory(db, limits, now = Date.parse(limits?.fetchedAt) || Date.now()) {
  if (!limits || limits.status !== 'connected') return 0;
  const last = db.prepare('SELECT * FROM limits_history ORDER BY taken_at DESC LIMIT 1').get();
  const primaryReset = limits.primary?.resetsAt ?? null, secondaryReset = limits.secondary?.resetsAt ?? null;
  if (last && (now <= Date.parse(last.taken_at) || (now - Date.parse(last.taken_at) < 15 * 60000
    && last.plan === (limits.plan ?? null) && last.primary_reset === primaryReset && last.secondary_reset === secondaryReset))) return 0;
  const weekly = limits.secondary?.plan;
  db.prepare(`INSERT INTO limits_history (taken_at, plan, primary_remaining, secondary_remaining,
    primary_reset, secondary_reset, predicted_24h, raw_spend_24h) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(new Date(now).toISOString(), limits.plan ?? null, limits.primary?.remaining ?? null,
      limits.secondary?.remaining ?? null, primaryReset, secondaryReset, weekly?.predicted24 ?? null, weekly?.raw24 ?? null);
  db.prepare('DELETE FROM limits_history WHERE taken_at < ?').run(historyStart(now));
  return 1;
}

// Le quota est exprimé en points de pourcentage. Les tokens n'ont pas de taux de conversion fixe.
export function forecastLimits(db, limits) {
  if (limits.status !== 'connected') return limits;
  const now = Date.parse(limits.fetchedAt);
  const result = { ...limits };
  for (const key of ['primary', 'secondary']) {
    const window = limits[key];
    if (!window?.seconds || !Number.isFinite(window.remaining)) continue;
    const reset = Date.parse(window.resetsAt), start = reset - window.seconds * 1000;
    if (!(now >= start && now < reset)) continue;
    const elapsed = 100 * (now - start) / (reset - start);
    const used = 100 - window.remaining;
    const pace = { elapsed, used, delta: used - elapsed };
    result[key] = { ...window, pace };
    const weekly = key === 'secondary', hour = 3600000;
    const lookback = (weekly ? 24 : 1) * hour;
    const minSample = (weekly ? 6 : 0.5) * hour;
    const history = db.prepare(`SELECT taken_at, ${key}_remaining AS remaining FROM quota_samples
      WHERE plan IS ? AND ${key}_reset = ? AND ${key}_remaining IS NOT NULL
      AND taken_at >= ? AND taken_at < ? ORDER BY taken_at DESC`)
      .all(limits.plan ?? null, window.resetsAt, new Date(Math.max(start, now - lookback)).toISOString(), limits.fetchedAt);
    let since = now, previous = window.remaining, increased = false;
    const samples = [{ hours: 0, remaining: window.remaining }];
    for (const point of history) {
      if (point.remaining < previous) { increased = true; break; }
      since = Date.parse(point.taken_at);
      previous = point.remaining;
      samples.push({ hours: (now - since) / hour, remaining: previous });
    }
    // Au premier lancement, le début de la fenêtre confirmée fournit la référence de 100 %.
    const recent = now - since >= minSample;
    if (!recent) {
      if (increased || now - start < (weekly ? 2 : 0.25) * hour) continue;
      since = start;
      previous = 100;
    }
    // Lisser les arrondis des relevés en utilisant tous les points de la même fenêtre.
    let hourly = (previous - window.remaining) * hour / (now - since);
    if (recent && samples.length >= 3) {
      const mean = samples.reduce((sum, p) => sum + p.hours, 0) / samples.length;
      const variance = samples.reduce((sum, p) => sum + (p.hours - mean) ** 2, 0);
      const covariance = samples.reduce((sum, p) => sum + (p.hours - mean) * (p.remaining - window.remaining), 0);
      hourly = Math.max(0, covariance / variance);
    }
    const exhaustion = hourly > 0 ? now + window.remaining / hourly * hour : Infinity;
    result[key] = { ...result[key], forecast: {
      recent, samples: recent ? samples.length : 1, hours: (now - since) / hour, hourly,
      exhaustsAt: exhaustion < reset ? new Date(exhaustion).toISOString() : null,
      atReset: Math.max(0, window.remaining - hourly * (reset - now) / hour),
      sustainableHourly: window.remaining * hour / (reset - now),
    } };
  }
  for (const item of [result.primary, result.secondary]) {
    const f = item?.forecast;
    if (!f) continue;
    const density = (f.samples-1) / f.hours;
    f.confidence = !f.recent || f.samples < 4 || density < 0.5 ? 'faible'
      : f.samples >= 8 && density >= 2 && f.hours >= (item.seconds > 86400 ? 12 : 0.75) ? 'élevée' : 'moyenne';
  }
  const week = result.secondary;
  const profile = Number.isFinite(now) && (week?.pace || result.primary?.forecast)
    ? activityProfile(db,now) : null;
  if (profile && result.primary?.forecast && result.primary.seconds<=86400) {
    result.primary.forecast=shortForecast(result.primary,now,profile);
  }
  if (week?.pace && week.seconds <= 8 * 86400) {
    const rows = db.prepare(`SELECT taken_at t, secondary_reset AS reset, secondary_remaining remaining,
      predicted_24h predicted, raw_spend_24h raw
      FROM quota_samples WHERE plan IS ? AND taken_at >= ? AND taken_at < ? AND secondary_reset IS NOT NULL
      AND secondary_remaining IS NOT NULL ORDER BY taken_at`).iterate(limits.plan ?? null,
        new Date(now-42*86400000).toISOString(), limits.fetchedAt);
    const { forecast, ...plan } = quotaPlan(rows, week, now, profile);
    week.plan = plan;
    if (forecast) week.forecast = forecast;
  }
  return result;
}

function openCodeSkillSince(db) {
  const count = db.prepare('SELECT COUNT(*) count FROM opencode_skill_events').get().count;
  return Number(count) ? Date.now() - 48 * 60 * 60 * 1000 : 0;
}

function collectOpenCodeIsolated(db, file) {
  return importIsolatedProjection(db, runIsolatedCollector('opencode', file), 'opencode');
}

async function collectOpenCodeIsolatedAsync(db, file) {
  return importIsolatedProjection(db, await runIsolatedCollectorAsync('opencode', file), 'opencode');
}

export async function collectOpenCodeSkillsAsync(db, { file = defaultOpenCodeDatabase() } = {}) {
  if (!fs.existsSync(file)) return { imported: 0, source: file, platform: 'opencode', status: 'not_connected' };
  const signature = openCodeSignature(file), cached = openCodeSkillCaches.get(db);
  if (cached?.file === file && Date.now() - cached.collectedAt < OPEN_CODE_SKILLS_INTERVAL_MS) return { ...cached.result, imported: 0, skipped: true, stale: true };
  if (cached?.file === file && cached.signature === signature) return { ...cached.result, imported: 0, skipped: true };
  try {
    const sinceMs = openCodeSkillSince(db);
    const payload = await runIsolatedCollectorAsync('opencode-skills', file, 120000, [String(sinceMs)]);
    const imported = importOpenCodeSkillEvents(db, payload.skillEvents);
    const result = { imported, source: file, platform: 'opencode', status: 'connected', scannedSince: sinceMs || null };
    openCodeSkillCaches.set(db, { file, signature, result, collectedAt: Date.now() });
    return result;
  } catch (error) {
    return { imported: 0, source: file, platform: 'opencode', status: 'not_connected', error: error.message };
  }
}

export function collectOpenCode(db, { file = defaultOpenCodeDatabase(), isolated = false, skillSinceMs = 0, collectSkills = true } = {}) {
  if (!fs.existsSync(file)) return { imported: 0, source: file, platform: 'opencode', status: 'not_connected' };
  const signature = openCodeSignature(file);
  const cached = openCodeCaches.get(db);
  if (cached?.file === file && Date.now() - cached.collectedAt < OPEN_CODE_REFRESH_INTERVAL_MS) return { ...cached.result, imported: 0, skipped: true, stale: true };
  if (cached?.file === file && cached.signature === signature) return { ...cached.result, imported: 0, skipped: true };
  if (isolated) {
    try {
      const result = collectOpenCodeIsolated(db, file);
      if (result.status !== 'connected') return result;
      openCodeCaches.set(db, { file, signature, result, collectedAt: Date.now() });
      return result;
    } catch (error) {
      return { imported: 0, source: file, platform: 'opencode', status: 'not_connected', error: error.message };
    }
  }
  let source;
  try {
    source = new DatabaseSync(file, { readOnly: true });
    source.exec('PRAGMA cache_size = -8192; PRAGMA mmap_size = 0;');
    const rows = source.prepare(`
        SELECT s.id, s.parent_id, s.directory, s.agent, s.model, s.cost, s.time_created, s.time_updated,
        s.tokens_input, s.tokens_output, s.tokens_reasoning, s.tokens_cache_read, p.name project_name
      FROM session s LEFT JOIN project p ON p.id=s.project_id
    `).all();
    const skillEvents = collectSkills ? readOpenCodeSkillEventsFromDatabase(source, skillSinceMs) : [];
    const skills = parseOpenCodeSkills(skillEvents);
    const hasMessage = source.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='message'").get();
    const messagesBySession = new Map();
    if (hasMessage) {
      const messages = source.prepare(`
        SELECT session_id,
          json_extract(data, '$.modelID') model_id,
          json_extract(data, '$.providerID') provider_id,
          json_extract(data, '$.tokens.input') input_tokens,
          json_extract(data, '$.tokens.cache.read') cached_tokens,
          json_extract(data, '$.tokens.output') output_tokens,
          json_extract(data, '$.tokens.reasoning') reasoning_tokens,
          json_extract(data, '$.tokens.total') total_tokens,
          json_extract(data, '$.time.created') created_at,
          json_extract(data, '$.time.completed') completed_at
        FROM message
        WHERE json_valid(data)
      `);
      for (const message of messages.iterate()) {
        const list = messagesBySession.get(message.session_id) || [];
        list.push(message);
        messagesBySession.set(message.session_id, list);
      }
    }
    const sessions = rows.flatMap((row) => {
      let model = row.model, modelMeta = null;
      try { modelMeta = JSON.parse(row.model); model = modelMeta.id || row.model; } catch { /* OpenCode may store plain model ID. */ }
      const base = {
        platform: 'opencode', provider: modelMeta?.providerID || null,
        agent: row.agent || 'OpenCode', project: row.project_name || row.directory,
        startedAt: iso(row.time_created), endedAt: iso(row.time_updated),
        durationSeconds: Math.max(0, Math.round((Number(row.time_updated || 0) - Number(row.time_created || 0)) / 1000)),
        reportedCost: row.cost,
      };
      // ventilation exacte: aggregate message tokens per modelID + per Paris day (session peut s'étaler sur plusieurs jours)
      if (hasMessage) {
        try {
          const perDayModel = new Map();
          let hasMessages = false;
          for (const message of messagesBySession.get(row.id) || []) {
              hasMessages = true;
              const mid = message.model_id || model;
              const prov = message.provider_id || base.provider;
              const ts = message.created_at || message.completed_at || row.time_created;
              const localDay = ts ? new Date(Number(ts)).toLocaleDateString('en-CA', { timeZone: 'Europe/Paris' }) : null;
              const localHour = ts ? parisHour.format(new Date(Number(ts))) : null;
              const key = localDay ? `${mid}__${localDay}__${localHour || ''}` : mid;
               const cur = perDayModel.get(key) || { provider: prov, model: mid, day: localDay, hour: localHour, firstAt: ts, lastAt: ts, input: 0, cached: 0, output: 0, reasoning: 0, total: 0, calls: 0 };
              cur.provider = prov || cur.provider;
              if (ts != null && (cur.firstAt == null || ts < cur.firstAt)) cur.firstAt = ts;
              if (ts != null && (cur.lastAt == null || ts > cur.lastAt)) cur.lastAt = ts;
              cur.input += integer(message.input_tokens);
              cur.cached += integer(message.cached_tokens);
              cur.output += integer(message.output_tokens);
               cur.reasoning += integer(message.reasoning_tokens);
               cur.total += integer(message.total_tokens || (integer(message.input_tokens) + integer(message.cached_tokens) + integer(message.output_tokens) + integer(message.reasoning_tokens)));
               if (message.model_id) cur.calls++;
              perDayModel.set(key, cur);
          }
            if (hasMessages && perDayModel.size) {
              const splits = [...perDayModel.values()];
              const splitTokens = splits.reduce((sum, agg) => sum + (agg.total || agg.input + agg.cached + agg.output + agg.reasoning), 0);
              return splits.map((agg, index) => {
                const day = agg.day || iso(row.time_created)?.slice(0,10);
                const id = agg.day ? `opencode:${row.id}:${agg.model}:${agg.day}:${agg.hour || 'unknown'}` : `opencode:${row.id}:${agg.model}`;
                const startedAt = agg.firstAt != null ? iso(agg.firstAt) : (agg.day ? new Date(`${agg.day}T12:00:00+02:00`).toISOString() : base.startedAt);
                const endedAt = agg.lastAt != null ? iso(agg.lastAt) : startedAt;
                const tokens = agg.total || agg.input + agg.cached + agg.output + agg.reasoning;
                // cout reporte ventile au prorata des tokens, jamais duplique par split
                const reportedCost = base.reportedCost == null ? null : (splitTokens > 0 ? base.reportedCost * tokens / splitTokens : (index === 0 ? base.reportedCost : 0));
                return normalizeSession({
                  ...base, provider: agg.provider, id, sourcePath: id,
                  model: agg.model, startedAt, endedAt,
                  durationSeconds: agg.firstAt != null && agg.lastAt != null ? Math.max(0, Math.round((Number(agg.lastAt) - Number(agg.firstAt)) / 1000)) : 0,
                   input: agg.input, cached: agg.cached, output: agg.output, reasoning: agg.reasoning, total: agg.total || agg.input+agg.cached+agg.output+agg.reasoning, modelCalls: agg.calls,
                  reportedCost,
                });
              });
            }
        } catch { /* fallback to session aggregate */ }
      }
      return [normalizeSession({
        ...base, id: `opencode:${row.id}`, sourcePath: `opencode:${row.id}`,
        model, input: row.tokens_input, cached: row.tokens_cache_read, output: row.tokens_output,
        reasoning: row.tokens_reasoning,
        total: integer(row.tokens_input) + integer(row.tokens_cache_read) + integer(row.tokens_output) + integer(row.tokens_reasoning),
      })];
    });
    db.exec('BEGIN');
    try {
      // Rebuild the projection so deleted source sessions cannot remain in the dashboard.
      db.prepare("DELETE FROM sessions WHERE platform='opencode'").run();
      const imported = importSessions(db, sessions);
      const skillEventsImported = importOpenCodeSkillEvents(db, skillEvents);
      db.exec('COMMIT');
      const result = { imported, skillEventsImported, sourceSessions: rows.filter((row) => !row.parent_id).length, source: file, platform: 'opencode', status: 'connected', skills };
      openCodeCaches.set(db, { file, signature, result, collectedAt: Date.now() });
      return result;
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch {}
      throw error;
    }
  } catch (error) {
    return { imported: 0, source: file, platform: 'opencode', status: 'not_connected', error: error.message };
  } finally { source?.close(); }
}

export async function collectOpenCodeAsync(db, { file = defaultOpenCodeDatabase() } = {}) {
  if (!fs.existsSync(file)) return { imported: 0, source: file, platform: 'opencode', status: 'not_connected' };
  const signature = openCodeSignature(file);
  const cached = openCodeCaches.get(db);
  if (cached?.file === file && Date.now() - cached.collectedAt < OPEN_CODE_REFRESH_INTERVAL_MS) return { ...cached.result, imported: 0, skipped: true, stale: true };
  if (cached?.file === file && cached.signature === signature) return { ...cached.result, imported: 0, skipped: true };
  try {
    const result = await collectOpenCodeIsolatedAsync(db, file);
    if (result.status !== 'connected') return result;
    openCodeCaches.set(db, { file, signature, result, collectedAt: Date.now() });
    return result;
  } catch (error) {
    return { imported: 0, source: file, platform: 'opencode', status: 'not_connected', error: error.message };
  }
}
