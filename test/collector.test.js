import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import zlib from 'node:zlib';
import { missingPriceCond, nonemptyRow, tokenTotal } from '../src/costs.js';
import { collectCodex, collectCodexAsync, collectCodexLimits, forecastLimits, collectOpenCode, collectOpenCodeAsync, collectOpenCodeSkillsAsync, importOpenCodeSkillEvents, importSessions, normalizeLimits, normalizeSession, openDatabase, parseCodexSession, parseOpenCodeSkills, recordLimitsHistory } from '../src/collector.js';
import { mergeLegacyData } from '../src/storage.js';

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'usage-monitor-'));

test('migrates existing sessions to codex platform without losing data', () => {
  const directory = temp(), file = path.join(directory, 'usage.sqlite');
  const old = new DatabaseSync(file);
  old.exec("CREATE TABLE sessions (id TEXT PRIMARY KEY, agent TEXT NOT NULL, source_path TEXT NOT NULL UNIQUE, project TEXT, model TEXT, started_at TEXT, ended_at TEXT, duration_seconds INTEGER NOT NULL DEFAULT 0, input_tokens INTEGER NOT NULL DEFAULT 0, cached_input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0, reasoning_tokens INTEGER NOT NULL DEFAULT 0, total_tokens INTEGER NOT NULL DEFAULT 0, estimated_cost_usd REAL, updated_at TEXT NOT NULL); INSERT INTO sessions (id,agent,source_path,updated_at) VALUES ('old','Codex CLI','old.jsonl','2026-01-01')"); old.close();
  const db = openDatabase(file), row = db.prepare('SELECT id, platform, agent FROM sessions').get();
  assert.equal(row.id, 'old'); assert.equal(row.platform, 'codex'); assert.equal(row.agent, 'Codex CLI');
  assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='model_pricing'").get().name, 'model_pricing');
  db.close(); fs.rmSync(directory, { recursive: true, force: true });
});

test('upgrading a quota database keeps old resets without making up predictions', t=>{
  const directory=temp(), file=path.join(directory,'usage.sqlite');
  const old=new DatabaseSync(file);
  old.exec(`CREATE TABLE limits_history(taken_at TEXT PRIMARY KEY, plan TEXT, primary_remaining REAL,
    secondary_remaining REAL, primary_reset TEXT, secondary_reset TEXT);
    INSERT INTO limits_history VALUES ('2026-12-01T10:00:00.000Z','plus',85,75,NULL,'2026-12-04T20:00:00.000Z')`);
  old.close();
  const db=openDatabase(file);
  t.after(()=>{db.close();fs.rmSync(directory,{recursive:true,force:true});});
  const row=db.prepare('SELECT * FROM limits_history').get();
  assert.equal(row.secondary_remaining,75);
  assert.equal(row.secondary_reset,'2026-12-04T20:00:00.000Z');
  assert.equal(row.predicted_24h,null);
  assert.equal(row.raw_spend_24h,null);
});

test('merges legacy pricing and limits history without overwriting newer values', () => {
  const directory = temp(), legacyFile = path.join(directory, 'legacy.sqlite'), targetFile = path.join(directory, 'target.sqlite');
  const legacy = openDatabase(legacyFile);
  legacy.prepare("INSERT INTO model_pricing (platform, model, input_usd_per_million, cached_input_usd_per_million, output_usd_per_million, reasoning_usd_per_million, cache_writes_usd_per_million, provider, pricing_unit, per_minute_usd, color, updated_at) VALUES ('codex', 'legacy-model', 1, 2, 3, 4, 5, 'openai', 'per_1M_tokens', 6, '#123456', '2026-09-20T12:00:00.000Z')").run();
  legacy.prepare("INSERT INTO limits_history (taken_at, plan, primary_remaining, secondary_remaining) VALUES ('2026-09-20T12:00:00.000Z', 'plus', 80, 70)").run();
  legacy.exec("UPDATE limits_history SET secondary_reset='2026-09-24T12:00:00.000Z', predicted_24h=62, raw_spend_24h=8");
  legacy.prepare("INSERT INTO app_settings (key, value) VALUES ('legacy_setting', 'enabled')").run();
  legacy.prepare("UPDATE app_settings SET value='false' WHERE key='openai_subscription'").run();
  importSessions(legacy, [{ platform: 'codex', agent: 'Codex CLI', id: 'legacy-session', sourcePath: 'legacy-session.jsonl', total: 123 }]);
  legacy.close();
  const target = openDatabase(targetFile);
  assert.equal(mergeLegacyData(target, legacyFile), true);
  const pricing = target.prepare("SELECT input_usd_per_million, output_usd_per_million, cache_writes_usd_per_million, per_minute_usd, color FROM model_pricing WHERE platform='codex' AND model='legacy-model'").get();
  assert.deepEqual({ ...pricing }, { input_usd_per_million: 1, output_usd_per_million: 3, cache_writes_usd_per_million: 5, per_minute_usd: 6, color: '#123456' });
  assert.equal(target.prepare("SELECT COUNT(*) n FROM limits_history WHERE taken_at='2026-09-20T12:00:00.000Z'").get().n, 1);
  assert.deepEqual({...target.prepare('SELECT secondary_reset, predicted_24h, raw_spend_24h FROM limits_history').get()},
    {secondary_reset:'2026-09-24T12:00:00.000Z',predicted_24h:62,raw_spend_24h:8});
  assert.equal(target.prepare("SELECT value FROM app_settings WHERE key='legacy_setting'").get().value, 'enabled');
  assert.equal(target.prepare("SELECT value FROM app_settings WHERE key='openai_subscription'").get().value, 'false');
  assert.equal(target.prepare("SELECT total_tokens FROM sessions WHERE id='legacy-session'").get().total_tokens, 123);
  assert.ok(target.prepare("SELECT value FROM app_settings WHERE key='migration.electron.v1'").get().value);
  assert.equal(mergeLegacyData(target, legacyFile), false);
  assert.equal(mergeLegacyData(target, legacyFile, 'migration.tauri.v1'), true);
  assert.ok(target.prepare("SELECT value FROM app_settings WHERE key='migration.tauri.v1'").get().value);
  assert.equal(mergeLegacyData(target, legacyFile, 'migration.tauri.v1'), false);
  target.close(); fs.rmSync(directory, { recursive: true, force: true });
});

test('imports Codex usage with platform and normalizes future collector contract', () => {
  const directory = temp(), sessions = path.join(directory, 'sessions', '2026', '08', '31'); fs.mkdirSync(sessions, { recursive: true });
  const file = path.join(sessions, 'rollout-test.jsonl');
  const usage = (total, cached = 0) => ({ timestamp: '2026-08-31T10:02:00Z', type: 'event_msg', payload: { info: { total_token_usage: { input_tokens: total, cached_input_tokens: cached, output_tokens: 0, reasoning_output_tokens: 0, total_tokens: total } } } });
  const rows = [
    { timestamp: '2026-08-31T10:00:00Z', type: 'session_meta', payload: { session_id: 'abc', timestamp: '2026-08-31T10:00:00Z', cwd: 'C:/work', originator: 'Codex Desktop' } },
    { timestamp: '2026-08-31T10:01:00Z', type: 'turn_context', payload: { model: 'gpt-test' } },
    usage(0),
    { timestamp: '2026-08-31T10:02:00Z', type: 'event_msg', payload: { info: { total_token_usage: { input_tokens: 100, cached_input_tokens: 60, output_tokens: 20, reasoning_output_tokens: 10, total_tokens: 130 } } } }
  ]; fs.writeFileSync(file, rows.map(JSON.stringify).join('\n'));
  const db = openDatabase(path.join(directory, 'usage.sqlite'));
  const first = collectCodex(db, { root: path.join(directory, 'sessions') });
  const second = collectCodex(db, { root: path.join(directory, 'sessions') });
  assert.equal(first.imported, 1); assert.equal(second.skipped, true); assert.equal(second.imported, 0);
  const codex = db.prepare('SELECT platform, agent, model, total_tokens FROM sessions WHERE id=?').get('abc');
  assert.equal(codex.platform, 'codex'); assert.equal(codex.agent, 'Codex Desktop'); assert.equal(codex.model, 'gpt-test'); assert.equal(codex.total_tokens, 130);
  const future = normalizeSession({ platform: 'opencode', agent: 'OpenCode', id: 'open-1', sourcePath: 'db', model: 'x', input: 3, cached: 1, output: 2, reasoning: 0, total: 5 });
  importSessions(db, [future]);
  const opencode = db.prepare('SELECT platform, agent, total_tokens FROM sessions WHERE id=?').get('open-1');
  assert.equal(opencode.platform, 'opencode'); assert.equal(opencode.agent, 'OpenCode'); assert.equal(opencode.total_tokens, 5);
  db.close(); fs.rmSync(directory, { recursive: true, force: true });
});

test('collects Codex asynchronously without running the parser in the server process', async () => {
  const directory = temp(), root = path.join(directory, 'sessions'), sessions = path.join(root, '2026', '08', '31'); fs.mkdirSync(sessions, { recursive: true });
  const file = path.join(sessions, 'rollout-async.jsonl');
  const rows = [
    { timestamp: '2026-08-31T10:00:00Z', type: 'session_meta', payload: { session_id: 'async-1', timestamp: '2026-08-31T10:00:00Z', cwd: 'C:/work', originator: 'Codex Desktop' } },
    { timestamp: '2026-08-31T10:01:00Z', type: 'turn_context', payload: { model: 'gpt-async' } },
    { timestamp: '2026-08-31T10:01:30Z', type: 'event_msg', payload: { info: { total_token_usage: { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0, reasoning_output_tokens: 0, total_tokens: 0 } } } },
    { timestamp: '2026-08-31T10:02:00Z', type: 'event_msg', payload: { info: { total_token_usage: { input_tokens: 100, cached_input_tokens: 20, output_tokens: 10, reasoning_output_tokens: 5, total_tokens: 115 } } } },
  ]; fs.writeFileSync(file, rows.map(JSON.stringify).join('\n'));
  const db = openDatabase(path.join(directory, 'usage.sqlite'));
  const result = await collectCodexAsync(db, { root });
  assert.equal(result.status, undefined);
  assert.equal(result.imported, 1);
  assert.equal(db.prepare('SELECT model, total_tokens FROM sessions WHERE id=?').get('async-1').total_tokens, 115);
  db.close(); fs.rmSync(directory, { recursive: true, force: true });
});

test('preserves missing reported cost while retaining a real free cost', () => {
  assert.equal(normalizeSession({ platform: 'codex', agent: 'Codex CLI', id: 'unknown', sourcePath: 'x', reportedCost: null }).reportedCost, null);
  assert.equal(normalizeSession({ platform: 'opencode', agent: 'OpenCode', id: 'free', sourcePath: 'y', reportedCost: 0 }).reportedCost, 0);
});

test('stored price changes computed cost without changing session data', () => {
  const directory = temp(), db = openDatabase(path.join(directory, 'usage.sqlite'));
  importSessions(db, [{ platform: 'codex', agent: 'Codex CLI', id: 'cost-1', sourcePath: 'session', model: 'gpt-test', input: 100, cached: 50, output: 20, reasoning: 10, total: 130 }]);
  const query = `SELECT CASE WHEN p.model IS NOT NULL THEN ((CASE WHEN s.platform='codex' THEN MAX(s.input_tokens-s.cached_input_tokens,0) ELSE s.input_tokens END*p.input_usd_per_million)+s.cached_input_tokens*p.cached_input_usd_per_million+s.output_tokens*p.output_usd_per_million)/1000000.0 END cost FROM sessions s LEFT JOIN model_pricing p ON p.platform=s.platform AND p.model=s.model WHERE s.id='cost-1'`;
  assert.equal(db.prepare(query).get().cost, 0); // auto-ligne prix à 0 jusqu'à saisie
  const price = db.prepare("INSERT INTO model_pricing (platform, model, input_usd_per_million, cached_input_usd_per_million, output_usd_per_million, reasoning_usd_per_million, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(platform, model) DO UPDATE SET input_usd_per_million=excluded.input_usd_per_million, cached_input_usd_per_million=excluded.cached_input_usd_per_million, output_usd_per_million=excluded.output_usd_per_million, reasoning_usd_per_million=excluded.reasoning_usd_per_million, updated_at=excluded.updated_at");
  price.run('codex', 'gpt-test', 1, 0.5, 2, 2, 'now'); assert.equal(db.prepare(query).get().cost, 0.000115); // (100-50)*1 + 50*0.5 + 20*2, raisonnement inclus dans la sortie
  db.prepare('UPDATE model_pricing SET output_usd_per_million=4').run(); assert.equal(db.prepare(query).get().cost, 0.000155);
  assert.equal(db.prepare("SELECT total_tokens FROM sessions WHERE id='cost-1'").get().total_tokens, 130);
  db.close(); fs.rmSync(directory, { recursive: true, force: true });
});

test('imports OpenCode model IDs, reported cost and cache reads', () => {
  const directory = temp(), sourceFile = path.join(directory, 'opencode.db'), target = openDatabase(path.join(directory, 'usage.sqlite'));
  const source = new DatabaseSync(sourceFile);
  source.exec(`CREATE TABLE project (id TEXT PRIMARY KEY, name TEXT); CREATE TABLE session (id TEXT PRIMARY KEY, project_id TEXT, parent_id TEXT, directory TEXT, agent TEXT, model TEXT, cost REAL, time_created INTEGER, time_updated INTEGER, tokens_input INTEGER, tokens_output INTEGER, tokens_reasoning INTEGER, tokens_cache_read INTEGER); CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT); INSERT INTO project VALUES ('p1','Demo'); INSERT INTO session VALUES ('s1','p1',NULL,'C:/demo','build','{"id":"provider/model","providerID":"openai","variant":"fast"}',0.42,1000,61000,100,25,15,75);`);
  source.prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?, ?)').run('part-1', 'message-1', 's1', Date.parse('2026-09-21T08:00:00Z'), Date.parse('2026-09-21T08:00:01Z'), JSON.stringify({ type: 'tool', tool: 'skill', state: { status: 'completed', input: { name: 'ponytail' } } }));
  source.close();
  const result = collectOpenCode(target, { file: sourceFile });
  assert.equal(result.status, 'connected'); assert.equal(result.imported, 1); assert.equal(result.skillEventsImported, 1); assert.deepEqual(result.skills, [{ day: '2026-09-21', skill: 'ponytail', agent: 'build', activations: 1 }]);
  assert.equal(target.prepare('SELECT COUNT(*) count FROM opencode_skill_events').get().count, 1);
  assert.equal(collectOpenCode(target, { file: sourceFile }).skipped, true);
  assert.equal(target.prepare('SELECT COUNT(*) count FROM opencode_skill_events').get().count, 1);
  const row = target.prepare('SELECT platform, provider, model, project, input_tokens, cached_input_tokens, output_tokens, reasoning_tokens, total_tokens, reported_cost_usd FROM sessions WHERE id=?').get('opencode:s1');
  assert.equal(row.platform, 'opencode'); assert.equal(row.provider, 'openai'); assert.equal(row.model, 'provider/model'); assert.equal(row.project, 'Demo'); assert.equal(row.input_tokens, 100); assert.equal(row.cached_input_tokens, 75); assert.equal(row.total_tokens, 215); assert.equal(row.reported_cost_usd, 0.42);
  target.close(); fs.rmSync(directory, { recursive: true, force: true });
});

test('imports OpenCode skill events idempotently into the local cache', () => {
  const directory = temp(), db = openDatabase(path.join(directory, 'usage.sqlite'));
  const event = { id: 'part-1', day: '2026-09-20', skill: 'ponytail', agent: 'build', time_created: Date.parse('2026-09-20T12:00:00Z') };
  assert.equal(importOpenCodeSkillEvents(db, [event]), 1);
  assert.equal(importOpenCodeSkillEvents(db, [event]), 0);
  assert.deepEqual({ ...db.prepare('SELECT day, skill, agent, COUNT(*) count FROM opencode_skill_events GROUP BY day, skill, agent').get() }, { day: '2026-09-20', skill: 'ponytail', agent: 'build', count: 1 });
  db.close(); fs.rmSync(directory, { recursive: true, force: true });
});

test('collects OpenCode skills independently from the session projection', async () => {
  const directory = temp(), sourceFile = path.join(directory, 'opencode.db'), target = openDatabase(path.join(directory, 'usage.sqlite'));
  const source = new DatabaseSync(sourceFile);
  source.exec(`CREATE TABLE session (id TEXT PRIMARY KEY, agent TEXT); CREATE TABLE part (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT); INSERT INTO session VALUES ('s1','build');`);
  source.prepare('INSERT INTO part VALUES (?, ?, ?, ?)').run('part-1', 's1', Date.parse('2026-09-21T08:00:00Z'), JSON.stringify({ type: 'tool', tool: 'skill', state: { status: 'completed', input: { name: 'ponytail' } } }));
  source.close();
  const result = await collectOpenCodeSkillsAsync(target, { file: sourceFile });
  assert.equal(result.status, 'connected'); assert.equal(result.imported, 1);
  assert.equal(result.scannedSince, null);
  assert.equal((await collectOpenCodeSkillsAsync(target, { file: sourceFile })).skipped, true);
  assert.equal(target.prepare('SELECT COUNT(*) count FROM opencode_skill_events').get().count, 1);
  target.close(); fs.rmSync(directory, { recursive: true, force: true });
});

test('counts completed OpenCode skill activations by Paris day', () => {
  assert.deepEqual(parseOpenCodeSkills([
    { skill: 'ponytail', agent: 'build', time_created: Date.parse('2026-09-20T21:30:00Z') },
    { skill: 'ponytail', agent: 'build', time_created: Date.parse('2026-09-21T08:00:00Z') },
    { skill: 'impeccable', agent: 'explore', time_created: Date.parse('2026-09-21T08:01:00Z') },
    { skill: '', agent: 'build', time_created: Date.parse('2026-09-21T08:02:00Z') },
    { skill: 'ignored', agent: 'build', time_created: 'invalid' },
  ]), [
    { day: '2026-09-20', skill: 'ponytail', agent: 'build', activations: 1 },
    { day: '2026-09-21', skill: 'impeccable', agent: 'explore', activations: 1 },
    { day: '2026-09-21', skill: 'ponytail', agent: 'build', activations: 1 },
  ]);
});

test('splits reported cost pro-rata instead of duplicating it per segment', () => {
  const directory = temp(), sourceFile = path.join(directory, 'opencode.db'), target = openDatabase(path.join(directory, 'usage.sqlite'));
  const source = new DatabaseSync(sourceFile);
  source.exec("CREATE TABLE project (id TEXT PRIMARY KEY, name TEXT); CREATE TABLE session (id TEXT PRIMARY KEY, project_id TEXT, parent_id TEXT, directory TEXT, agent TEXT, model TEXT, cost REAL, time_created INTEGER, time_updated INTEGER, tokens_input INTEGER, tokens_output INTEGER, tokens_reasoning INTEGER, tokens_cache_read INTEGER); CREATE TABLE message (session_id TEXT, data TEXT); INSERT INTO project VALUES ('p1','Demo'); INSERT INTO session VALUES ('s9','p1',NULL,'C:/demo','build','{\"id\":\"m\",\"providerID\":\"openai\"}',1.0,1000,61000,0,0,0,0);");
  const msg = (model, created, input) => JSON.stringify({ modelID: model, providerID: 'openai', time: { created }, tokens: { input, output: 0, reasoning: 0, cache: { read: 0 }, total: input } });
  source.prepare('INSERT INTO message (session_id, data) VALUES (?, ?)').run('s9', msg('m-a', Date.parse('2026-09-21T08:00:00Z'), 100));
  source.prepare('INSERT INTO message (session_id, data) VALUES (?, ?)').run('s9', msg('m-b', Date.parse('2026-09-21T09:00:00Z'), 300));
  source.close();
  const result = collectOpenCode(target, { file: sourceFile });
  assert.equal(result.status, 'connected');
  const rows = target.prepare("SELECT model, input_tokens, reported_cost_usd FROM sessions WHERE id LIKE 'opencode:s9:%' ORDER BY model").all();
  assert.equal(rows.length, 2);
  assert.equal(rows[0].reported_cost_usd, 0.25);
  assert.equal(rows[1].reported_cost_usd, 0.75);
  assert.equal(target.prepare("SELECT SUM(reported_cost_usd) n FROM sessions WHERE id LIKE 'opencode:s9:%'").get().n, 1.0);
  target.close(); fs.rmSync(directory, { recursive: true, force: true });
});

test('seeds family pricing for new matching models without touching user prices', () => {
  const directory = temp(), db = openDatabase(path.join(directory, 'usage.sqlite'));
  importSessions(db, [{ platform: 'codex', agent: 'Test', id: 'fam-1', sourcePath: 'fam-1', model: 'muse-spark-9-test', input: 10, cached: 0, output: 5, reasoning: 0, total: 15 }]);
  const seeded = db.prepare("SELECT input_usd_per_million, cached_input_usd_per_million, output_usd_per_million FROM model_pricing WHERE platform='codex' AND model='muse-spark-9-test'").get();
  assert.deepEqual({ ...seeded }, { input_usd_per_million: 0.1, cached_input_usd_per_million: 0.002, output_usd_per_million: 0.2 });
  db.prepare("UPDATE model_pricing SET input_usd_per_million=9 WHERE platform='codex' AND model='muse-spark-9-test'").run();
  importSessions(db, [{ platform: 'codex', agent: 'Test', id: 'fam-2', sourcePath: 'fam-2', model: 'muse-spark-9-test', input: 1, cached: 0, output: 1, reasoning: 0, total: 2 }]);
  assert.equal(db.prepare("SELECT input_usd_per_million n FROM model_pricing WHERE platform='codex' AND model='muse-spark-9-test'").get().n, 9);
  db.close(); fs.rmSync(directory, { recursive: true, force: true });
});

test('computes net token totals per platform without double-counting cache', () => {
  const directory = temp(), db = openDatabase(path.join(directory, 'usage.sqlite'));
  importSessions(db, [
    { platform: 'codex', agent: 'Codex CLI', id: 'net-1', sourcePath: 'net-1', model: 'gpt-x', input: 100, cached: 60, output: 20, reasoning: 10, total: 130 },
    { platform: 'opencode', agent: 'OpenCode', id: 'net-2', sourcePath: 'net-2', model: 'gpt-x', input: 100, cached: 75, output: 25, reasoning: 15, total: 215 },
  ]);
  const total = tokenTotal;
  const rows = db.prepare(`SELECT s.platform platform, SUM(${total}) t FROM sessions s GROUP BY s.platform ORDER BY s.platform`).all();
  assert.deepEqual(rows.map((r) => ({ ...r })), [{ platform: 'codex', t: 120 }, { platform: 'opencode', t: 215 }]);
  db.close(); fs.rmSync(directory, { recursive: true, force: true });
});

test('flags zero-priced rows as missing prices but stays silent with real prices or reported cost', () => {
  const directory = temp(), db = openDatabase(path.join(directory, 'usage.sqlite'));
  const price = db.prepare("INSERT INTO model_pricing (platform, model, input_usd_per_million, cached_input_usd_per_million, output_usd_per_million, reasoning_usd_per_million, cache_writes_usd_per_million, per_minute_usd, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(platform, model) DO UPDATE SET input_usd_per_million=excluded.input_usd_per_million, cached_input_usd_per_million=excluded.cached_input_usd_per_million, output_usd_per_million=excluded.output_usd_per_million, reasoning_usd_per_million=excluded.reasoning_usd_per_million, cache_writes_usd_per_million=excluded.cache_writes_usd_per_million, per_minute_usd=excluded.per_minute_usd, updated_at=excluded.updated_at");
  price.run('opencode', 'free-x', 0, 0, 0, 0, 0, 0, 'now');
  price.run('opencode', 'paid-x', 1, 1, 1, 1, 0, 0, 'now');
  importSessions(db, [
    { platform: 'opencode', agent: 'OpenCode', id: 'm-1', sourcePath: 'm-1', model: 'free-x', input: 10, cached: 0, output: 5, reasoning: 0, total: 15 },
    { platform: 'opencode', agent: 'OpenCode', id: 'm-2', sourcePath: 'm-2', model: 'paid-x', input: 10, cached: 0, output: 5, reasoning: 0, total: 15 },
    { platform: 'opencode', agent: 'OpenCode', id: 'm-3', sourcePath: 'm-3', model: 'free-x', input: 7, cached: 0, output: 0, reasoning: 0, total: 7, reportedCost: 0.5 },
  ]);
  const cond = missingPriceCond;
  const total = tokenTotal;
  const row = db.prepare(`SELECT COALESCE(SUM(CASE WHEN ${cond} THEN ${total} ELSE 0 END),0) t, COUNT(DISTINCT CASE WHEN ${cond} THEN s.platform || '__' || COALESCE(s.model,'') END) m FROM sessions s LEFT JOIN model_pricing p ON p.platform=s.platform AND p.model=s.model`).get();
  assert.equal(row.t, 15); // seule m-1 : m-2 tarifee, m-3 avec reporte
  assert.equal(row.m, 1);
  db.close(); fs.rmSync(directory, { recursive: true, force: true });
});
test('excludes empty rows from session counts while keeping their reported cost', () => {
  const directory = temp(), db = openDatabase(path.join(directory, 'usage.sqlite'));
  importSessions(db, [
    { platform: 'opencode', agent: 'OpenCode', id: 'e-1', sourcePath: 'e-1', model: 'm', input: 10, cached: 0, output: 5, reasoning: 0, total: 15 },
    { platform: 'opencode', agent: 'OpenCode', id: 'e-2', sourcePath: 'e-2', model: 'm', input: 0, cached: 0, output: 0, reasoning: 0, total: 0 },
    { platform: 'opencode', agent: 'OpenCode', id: 'e-3', sourcePath: 'e-3', model: 'm', input: 0, cached: 0, output: 0, reasoning: 0, total: 0, reportedCost: 0.5 },
  ]);
  const nonempty = nonemptyRow;
  const row = db.prepare(`SELECT SUM(CASE WHEN ${nonempty} THEN 1 ELSE 0 END) sessions, SUM(COALESCE(NULLIF(s.reported_cost_usd,0),0)) cost FROM sessions s`).get();
  assert.equal(row.sessions, 2); // e-1 et e-3 (cout reporte), e-2 exclue
  assert.equal(row.cost, 0.5);
  db.close(); fs.rmSync(directory, { recursive: true, force: true });
});

test('shows one pricing row per platform with a visible platform column', () => {
  const html = fs.readFileSync(path.resolve('public/index.html'), 'utf8');
  assert.ok(html.includes('<th>Plateforme</th>'));
  const app = fs.readFileSync(path.resolve('public/app.js'), 'utf8');
  assert.ok(app.includes('<td class="muted">${escape(row.platform)}</td>'));
});

test('rejects cross-origin posts while allowing loopback callers', async () => {
  const directory = temp();
  process.env.AI_USAGE_DATA_DIR = directory;
  process.env.AI_USAGE_LEGACY_DATA_DIR = path.join(directory, 'legacy-missing');
  const { isAllowedPost, startServer, stopServer } = await import('../src/server.js?p1origin=1');
  await startServer({ port: 0 });
  try {
    assert.equal(isAllowedPost({ headers: {}, method: 'POST' }), true);
    assert.equal(isAllowedPost({ headers: { host: '127.0.0.1:5123' }, method: 'POST' }), true);
    assert.equal(isAllowedPost({ headers: { host: '127.0.0.1:5123', origin: 'http://127.0.0.1:5123' }, method: 'POST' }), true);
    assert.equal(isAllowedPost({ headers: { host: '127.0.0.1:5123', origin: 'https://evil.example' }, method: 'POST' }), false);
    assert.equal(isAllowedPost({ headers: { host: '192.168.1.9' }, method: 'POST' }), false);
  } finally {
    await stopServer().catch(() => {});
    delete process.env.AI_USAGE_DATA_DIR;
    delete process.env.AI_USAGE_LEGACY_DATA_DIR;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
test('marks unattributed codex buckets as uncertain instead of guessing the model', () => {
  const directory = temp(), file = path.join(directory, 'rollout-uncertain.jsonl');
  const usage = (input, at) => ({ timestamp: at, type: 'event_msg', payload: { info: { total_token_usage: { input_tokens: input, cached_input_tokens: 0, output_tokens: 0, reasoning_output_tokens: 0, total_tokens: input } } } });
  const rows = [
    { timestamp: '2026-09-17T10:00:00Z', type: 'session_meta', payload: { session_id: 'unc-1', timestamp: '2026-09-17T10:00:00Z', cwd: 'C:/x', originator: 'Codex CLI' } },
    usage(0, '2026-09-17T10:01:00Z'), usage(100, '2026-09-17T10:02:00Z'),
  ];
  fs.writeFileSync(file, rows.map(JSON.stringify).join('\n'));
  const parsed = parseCodexSession(file);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].model, 'Modèle incertain');
  fs.rmSync(directory, { recursive: true, force: true });
});

test('resumes restarted counters as fresh input instead of dropping the snapshot', () => {
  const directory = temp(), root = path.join(directory, 'sessions'); fs.mkdirSync(root, { recursive: true });
  const usage = (total, at) => ({ timestamp: at, type: 'event_msg', payload: { info: { total_token_usage: { input_tokens: total, cached_input_tokens: 0, output_tokens: 0, reasoning_output_tokens: 0, total_tokens: total } } } });
  const rows = [
    { timestamp: '2026-09-17T10:00:00Z', type: 'session_meta', payload: { session_id: 'rst-1', timestamp: '2026-09-17T10:00:00Z', cwd: 'C:/x', originator: 'Codex CLI' } },
    { timestamp: '2026-09-17T10:00:00Z', type: 'turn_context', payload: { model: 'gpt-test' } },
    usage(0, '2026-09-17T10:01:00Z'), usage(100, '2026-09-17T11:00:00Z'), usage(50, '2026-09-17T12:00:00Z'), usage(120, '2026-09-17T13:00:00Z'),
  ];
  fs.writeFileSync(path.join(root, 'rollout-rst.jsonl'), rows.map(JSON.stringify).join('\n'));
  const db = openDatabase(path.join(directory, 'usage.sqlite'));
  collectCodex(db, { root });
  assert.equal(db.prepare("SELECT SUM(total_tokens) n FROM sessions WHERE platform='codex'").get().n, 220); // 100 + 50 + 70, reprise sans perte
  db.close(); fs.rmSync(directory, { recursive: true, force: true });
});

test('clamps future timestamps to now when normalizing sessions', () => {
  const future = new Date(Date.now() + 3600000).toISOString();
  const row = normalizeSession({ platform: 'codex', agent: 'Codex CLI', id: 'fut-1', sourcePath: 'fut-1', startedAt: future, endedAt: future });
  assert.ok(Date.parse(row.startedAt) <= Date.now());
  assert.ok(Date.parse(row.endedAt) <= Date.now());
  const past = normalizeSession({ platform: 'codex', agent: 'Codex CLI', id: 'past-1', sourcePath: 'past-1', startedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T00:00:00.000Z' });
  assert.equal(past.startedAt, '2026-01-01T00:00:00.000Z');
});

test('exposes settings and source freshness through data with a working subscription toggle', async () => {
  const directory = temp();
  process.env.AI_USAGE_DATA_DIR = directory;
  process.env.AI_USAGE_LEGACY_DATA_DIR = path.join(directory, 'legacy-missing');
  const srv = await import('../src/server.js?p2settings=1');
  await srv.startServer({ port: 0 });
  try {
    const { DatabaseSync: Sync } = await import('node:sqlite');
    const target = new Sync(path.join(directory, 'usage.sqlite'));
    importSessions(target, [{ platform: 'codex', agent: 'Codex CLI', id: 'tog-1', sourcePath: 'tog-1', model: 'gpt-test', startedAt: '2026-06-01T10:00:00.000Z', endedAt: '2026-06-01T10:01:00.000Z', input: 100, cached: 0, output: 10, reasoning: 0, total: 110 }]);
    target.prepare("UPDATE model_pricing SET input_usd_per_million=2, output_usd_per_million=4 WHERE platform='codex' AND model='gpt-test'").run();
    target.close();
    const params = new URLSearchParams({ from: '2026-01-01', to: '2026-12-31' });
    const before = srv.data(params);
    assert.equal(before.settings.openai_subscription, true); // défaut historique
    assert.ok(Array.isArray(before.sources) && before.sources.every((s) => 'lastRefreshAt' in s));
    assert.equal(before.summary.paid_cost, 0); // codex couvert par abonnement
    assert.equal(before.summary.api_cost, 0.00024); // (100*2 + 10*4) / 1M
    const saved = srv.saveSettings({ openai_subscription: false });
    assert.equal(saved.openai_subscription, false);
    const after = srv.data(params);
    assert.equal(after.settings.openai_subscription, false);
    assert.equal(after.summary.paid_cost, after.summary.api_cost);
    assert.equal(after.summary.paid_cost, 0.00024);
    assert.throws(() => srv.saveSettings(null), /Réglages invalides/);
  } finally {
    await srv.stopServer().catch(() => {});
    delete process.env.AI_USAGE_DATA_DIR;
    delete process.env.AI_USAGE_LEGACY_DATA_DIR;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
test('worker preserves the shared session contract after JSON round-trip', () => {
  const directory = temp(), sourceFile = path.join(directory, 'opencode.db');
  const source = new DatabaseSync(sourceFile);
  source.exec(`CREATE TABLE project (id TEXT PRIMARY KEY, name TEXT); CREATE TABLE session (id TEXT PRIMARY KEY, project_id TEXT, parent_id TEXT, directory TEXT, agent TEXT, model TEXT, cost REAL, time_created INTEGER, time_updated INTEGER, tokens_input INTEGER, tokens_output INTEGER, tokens_reasoning INTEGER, tokens_cache_read INTEGER); INSERT INTO project VALUES ('p1','Demo'); INSERT INTO session VALUES ('s1','p1',NULL,'C:/demo','build','{"id":"gpt-test","providerID":"openai"}',0,1000,61000,100,25,15,75);`);
  source.close();
  const worker = path.resolve('src/opencode-worker.mjs');
  const child = spawnSync(process.execPath, [worker, 'opencode', sourceFile], { encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
  const row = JSON.parse(child.stdout).sessions.find((session) => session.id === 'opencode:s1');
  assert.equal(row.sourcePath, 'opencode:s1');
  assert.equal(row.startedAt, '1970-01-01T00:00:01.000Z');
  assert.equal(row.endedAt, '1970-01-01T00:01:01.000Z');
  assert.equal(row.source_path, undefined);
  fs.rmSync(directory, { recursive: true, force: true });
});

test('rebuilds OpenCode projection and reports source sessions separately from segments', () => {
  const directory = temp(), sourceFile = path.join(directory, 'opencode.db'), target = openDatabase(path.join(directory, 'usage.sqlite'));
  const source = new DatabaseSync(sourceFile);
  source.exec(`CREATE TABLE project (id TEXT PRIMARY KEY, name TEXT); CREATE TABLE session (id TEXT PRIMARY KEY, project_id TEXT, parent_id TEXT, directory TEXT, agent TEXT, model TEXT, cost REAL, time_created INTEGER, time_updated INTEGER, tokens_input INTEGER, tokens_output INTEGER, tokens_reasoning INTEGER, tokens_cache_read INTEGER); CREATE TABLE message (session_id TEXT, data TEXT); INSERT INTO session VALUES ('live','p1',NULL,'C:/demo','build','{"id":"gpt-5.6-luna","providerID":"openai"}',0,0,86400000,0,0,0,0); INSERT INTO session VALUES ('child','p1','live','C:/demo','explore','{"id":"gpt-5.6-luna","providerID":"openai"}',0,0,0,0,0,0,0);`);
  const message = (modelID, created, total) => JSON.stringify({ modelID, time: { created }, tokens: { input: total, output: 0, reasoning: 0, cache: { read: 0 } } });
  source.exec("INSERT INTO project VALUES ('p1','Demo')");
   source.prepare('INSERT INTO message (session_id, data) VALUES (?, ?)').run('live', message('gpt-5.6-luna', Date.parse('2026-09-17T10:00:00Z'), 100));
   source.prepare('INSERT INTO message (session_id, data) VALUES (?, ?)').run('live', JSON.stringify({ modelID: 'gpt-5.6-luna', time: { created: Date.parse('2026-09-17T10:05:00Z') } }));
   source.prepare('INSERT INTO message (session_id, data) VALUES (?, ?)').run('live', message('gpt-5.6-sol', Date.parse('2026-09-18T10:00:00Z'), 200));
  source.close();
  importSessions(target, [{ platform: 'opencode', agent: 'OpenCode', id: 'opencode:deleted', sourcePath: 'deleted', input: 999, total: 999 }]);
  const result = collectOpenCode(target, { file: sourceFile });
  assert.equal(result.sourceSessions, 1);
  assert.equal(result.imported, 3);
  assert.equal(target.prepare("SELECT COUNT(*) n FROM sessions WHERE platform='opencode'").get().n, 3);
  assert.equal(target.prepare("SELECT COUNT(*) n FROM sessions WHERE id='opencode:deleted'").get().n, 0);
  assert.deepEqual(target.prepare("SELECT model, total_tokens FROM sessions WHERE platform='opencode' ORDER BY model, total_tokens").all().map((row) => ({ ...row })), [
    { model: 'gpt-5.6-luna', total_tokens: 0 },
    { model: 'gpt-5.6-luna', total_tokens: 100 },
    { model: 'gpt-5.6-sol', total_tokens: 200 },
  ]);
   assert.deepEqual(target.prepare("SELECT model, model_calls, duration_seconds FROM sessions WHERE platform='opencode' ORDER BY model, duration_seconds").all().map((row) => ({ ...row })), [
     { model: 'gpt-5.6-luna', model_calls: 0, duration_seconds: 0 },
     { model: 'gpt-5.6-luna', model_calls: 2, duration_seconds: 300 },
     { model: 'gpt-5.6-sol', model_calls: 1, duration_seconds: 0 },
   ]);
  target.close(); fs.rmSync(directory, { recursive: true, force: true });
});

test('reports unavailable OpenCode database without interrupting imports', () => {
  const directory = temp(), db = openDatabase(path.join(directory, 'usage.sqlite'));
  const result = collectOpenCode(db, { file: path.join(directory, 'missing.db') });
  assert.equal(result.status, 'not_connected'); assert.equal(result.imported, 0);
  db.close(); fs.rmSync(directory, { recursive: true, force: true });
});

test('normalizes Codex rate limits to remaining percent with reset time', async () => {
  const payload = { plan_type: 'plus', rate_limit: { primary_window: { used_percent: 25, reset_at: 1779459394 }, secondary_window: { used_percent: 18, reset_at: 1779826837 } } };
  assert.deepEqual(normalizeLimits(payload), { status: 'connected', plan: 'plus', primary: { remaining: 75, resetsAt: '2026-05-22T14:16:34.000Z' }, secondary: { remaining: 82, resetsAt: '2026-05-26T20:20:37.000Z' } });
  assert.equal(normalizeLimits({}).status, 'empty');
  assert.equal(normalizeLimits({ rate_limit: { primary_window: null, secondary_window: null } }).status, 'empty');
  assert.deepEqual(normalizeLimits({ plan_type: 'pro', rate_limit: { primary_window: { used_percent: 3, reset_at: 1779826837, limit_window_seconds: 604800 }, secondary_window: null } }), { status: 'connected', plan: 'pro', primary: null, secondary: { remaining: 97, resetsAt: '2026-05-26T20:20:37.000Z', seconds: 604800 } });
  assert.deepEqual(normalizeLimits({ rate_limit: { primary_window: { used_percent: 10, reset_at: 1, limit_window_seconds: 604800 }, secondary_window: { used_percent: 20, reset_at: 1, limit_window_seconds: 18000 } } }).primary.remaining, 80);
  assert.deepEqual(normalizeLimits({ rate_limit: { primary_window: null, secondary_window: { used_percent: 40, reset_at: 1, window_minutes: 300 } } }).primary.remaining, 60);
  const directory = temp(), auth = path.join(directory, 'auth.json');
  fs.writeFileSync(auth, JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: 'x', account_id: 'y' } }));
  const seen = [];
  const fetchImpl = async (url, options) => { seen.push([url, options.headers]); return { status: 200, ok: true, json: async () => payload }; };
  const limits = await collectCodexLimits({ authFile: auth, cacheMs: 0, fetchImpl });
  assert.equal(limits.status, 'connected'); assert.equal(limits.primary.remaining, 75);
  assert.equal(seen[0][0], 'https://chatgpt.com/backend-api/wham/usage');
  const expired = await collectCodexLimits({ authFile: auth, cacheMs: 0, fetchImpl: async () => ({ status: 401, ok: false }) });
  assert.equal(expired.status, 'auth_expired');
  assert.equal(expired.primary.remaining, 75); // dernier succès conservé
  assert.ok(typeof expired.fetchedAt === 'string');
  assert.equal((await collectCodexLimits({ authFile: auth, cacheMs: 0, fetchImpl: async () => ({ status: 429, ok: false }) })).status, 'rate_limited');
  assert.equal((await collectCodexLimits({ authFile: auth, cacheMs: 0, fetchImpl: async () => ({ status: 500, ok: false }) })).status, 'service');
  assert.equal((await collectCodexLimits({ authFile: auth, cacheMs: 0, fetchImpl: async () => { throw new Error('down'); } })).status, 'network');
  assert.equal((await collectCodexLimits({ authFile: auth, cacheMs: 0, fetchImpl: async () => ({ status: 200, ok: true, json: async () => ({}) }) })).status, 'empty');
  const missing = await collectCodexLimits({ authFile: path.join(directory, 'nope.json'), cacheMs: 0, fetchImpl });
  assert.equal(missing.status, 'not_connected');
  const timeout = new Error('slow'); timeout.name = 'TimeoutError';
  assert.equal((await collectCodexLimits({ authFile: auth, cacheMs: 0, fetchImpl: async () => { throw timeout; } })).reason, 'timeout');
  const failureAt = Date.now() + 1000;
  let attempts = 0;
  await collectCodexLimits({ authFile: auth, cacheMs: 0, now: failureAt, fetchImpl: async () => { attempts++; throw new Error('down'); } });
  const recovered = await collectCodexLimits({ authFile: auth, cacheMs: 300000, now: failureAt + 30001, fetchImpl: async () => { attempts++; return { status: 200, ok: true, json: async () => payload }; } });
  assert.equal(recovered.status, 'connected'); assert.equal(attempts, 2);
  fs.rmSync(directory, { recursive: true, force: true });
});

test('records limits history throttled with a rolling year of retention', () => {
  const directory = temp(), db = openDatabase(path.join(directory, 'usage.sqlite'));
  const good = { status: 'connected', plan: 'plus', primary: { remaining: 80 }, secondary: { remaining: 60 } };
  const now = Date.now();
  assert.equal(recordLimitsHistory(db, { status: 'network' }, now), 0);
  assert.equal(recordLimitsHistory(db, good, now - 32 * 60000), 1);
  assert.equal(recordLimitsHistory(db, good, now - 31 * 60000), 0); // throttle 15 min
  assert.equal(recordLimitsHistory(db, good, now - 16 * 60000), 1);
  db.prepare("INSERT INTO limits_history (taken_at, plan, primary_remaining, secondary_remaining) VALUES (datetime('now', '-31 days'), 'plus', 50, 50)").run();
  assert.equal(recordLimitsHistory(db, good, now), 1);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM limits_history WHERE taken_at < datetime('now', '-30 days')").get().n, 1);
  db.close(); fs.rmSync(directory, { recursive: true, force: true });
});

test('counts per-file deltas for resumed Codex sessions sharing cumulative counters', () => {
  const directory = temp(), root = path.join(directory, 'sessions'); fs.mkdirSync(root, { recursive: true });
  const meta = { session_id: 'dup-1', timestamp: '2026-09-17T10:00:00Z', cwd: 'C:/x', originator: 'Codex CLI' };
  const turn = { timestamp: '2026-09-17T10:00:00Z', type: 'turn_context', payload: { model: 'gpt-test' } };
  const usage = (total, at) => ({ timestamp: at, type: 'event_msg', payload: { info: { total_token_usage: { input_tokens: total, cached_input_tokens: 0, output_tokens: 0, reasoning_output_tokens: 0, total_tokens: total } } } });
  const head = [{ timestamp: '2026-09-17T10:00:00Z', type: 'session_meta', payload: meta }, turn];
  fs.writeFileSync(path.join(root, 'rollout-a.jsonl'), [...head, usage(0, '2026-09-17T10:01:00Z'), usage(100, '2026-09-17T11:00:00Z')].map(JSON.stringify).join('\n'));
  fs.writeFileSync(path.join(root, 'rollout-a_ffff.jsonl'), [...head, usage(100, '2026-09-17T12:00:00Z'), usage(250, '2026-09-17T13:00:00Z')].map(JSON.stringify).join('\n'));
  fs.writeFileSync(path.join(root, 'rollout-a_eeee.jsonl'), [...head, usage(250, '2026-09-17T14:00:00Z'), usage(250, '2026-09-17T15:00:00Z')].map(JSON.stringify).join('\n')); // reprise qui ré-émet le cumulé : delta 0
  const db = openDatabase(path.join(directory, 'usage.sqlite'));
  const result = collectCodex(db, { root });
  assert.equal(result.sourceSessions, 1);
  assert.equal(db.prepare("SELECT SUM(total_tokens) n FROM sessions WHERE platform='codex'").get().n, 250); // 100 + 150 + 0, pas 600
  assert.equal(db.prepare("SELECT COUNT(*) n FROM sessions WHERE platform='codex'").get().n, 2); // le fichier fantôme (delta 0) ne crée pas de doublon utile
  db.close(); fs.rmSync(directory, { recursive: true, force: true });
});

test('splits Codex deltas across Paris calendar days', () => {
  const directory = temp(), file = path.join(directory, 'rollout-cross-day.jsonl');
  const usage = (total, at) => ({ timestamp: at, type: 'event_msg', payload: { info: { total_token_usage: { input_tokens: total, cached_input_tokens: 0, output_tokens: 0, reasoning_output_tokens: 0, total_tokens: total } } } });
  const rows = [
    { timestamp: '2026-09-17T21:58:00Z', type: 'session_meta', payload: { session_id: 'cross-day', timestamp: '2026-09-17T21:58:00Z', cwd: 'C:/x', originator: 'Codex CLI' } },
    { timestamp: '2026-09-17T21:58:00Z', type: 'turn_context', payload: { model: 'gpt-test' } },
    usage(0, '2026-09-17T21:58:00Z'), usage(100, '2026-09-17T21:59:00Z'), usage(250, '2026-09-17T22:01:00Z'),
  ];
  fs.writeFileSync(file, rows.map(JSON.stringify).join('\n'));
  const parsed = parseCodexSession(file);
  assert.deepEqual(parsed.map((row) => [row.startedAt, row.total]), [
    ['2026-09-17T21:59:00Z', 100],
    ['2026-09-17T22:01:00Z', 150],
  ]);
  assert.deepEqual(parsed.map((row) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(new Date(row.startedAt))), ['2026-09-17', '2026-09-18']);
  fs.rmSync(directory, { recursive: true, force: true });
});

test('applies project override for the referenced-chatgpt handoff session', () => {
  const directory = temp(), root = path.join(directory, 'sessions'); fs.mkdirSync(root, { recursive: true });
  const file = path.join(root, 'rollout-b.jsonl');
  const rows = [
    { timestamp: '2026-09-16T10:00:00Z', type: 'session_meta', payload: { session_id: 'over-1', timestamp: '2026-09-16T10:00:00Z', cwd: 'C:/Users/noebr/Documents/Codex/2026-09-16/referenced-chatgpt-conversation-this-is-an', originator: 'Codex CLI' } },
    { timestamp: '2026-09-16T10:01:00Z', type: 'event_msg', payload: { info: { total_token_usage: { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0, reasoning_output_tokens: 0, total_tokens: 0 } } } },
    { timestamp: '2026-09-16T10:02:00Z', type: 'event_msg', payload: { info: { total_token_usage: { input_tokens: 50, cached_input_tokens: 0, output_tokens: 5, reasoning_output_tokens: 0, total_tokens: 55 } } } }
  ]; fs.writeFileSync(file, rows.map(JSON.stringify).join('\n'));
  const db = openDatabase(path.join(directory, 'usage.sqlite'));
  collectCodex(db, { root });
  assert.equal(db.prepare("SELECT project FROM sessions WHERE id='over-1'").get().project, 'C:\\Users\\noebr\\Documents\\Documents\\Projets\\ePortfolio');
  db.close(); fs.rmSync(directory, { recursive: true, force: true });
});

test('auto-adds missing models to pricing without duplicates', () => {
  const directory = temp(), db = openDatabase(path.join(directory, 'usage.sqlite'));
  const session = (id, platform, model) => ({ platform, agent: 'Test', id, sourcePath: id, model, input: 10, cached: 0, output: 5, reasoning: 0, total: 15 });
  importSessions(db, [session('a', 'codex', 'gpt-new'), session('b', 'opencode', 'gpt-new'), session('c', 'codex', null)]);
  const rows = db.prepare("SELECT platform, model, input_usd_per_million FROM model_pricing WHERE model='gpt-new' ORDER BY platform").all();
  assert.deepEqual(rows.map((r) => r.platform), ['codex', 'opencode']);
  assert.ok(rows.every((r) => r.input_usd_per_million === 0));
  importSessions(db, [session('a', 'codex', 'gpt-new')]);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM model_pricing WHERE model='gpt-new'").get().n, 2);
  db.close(); fs.rmSync(directory, { recursive: true, force: true });
});

const codexFixture = (sessionId, model, total) => [
  { timestamp: '2026-08-31T10:00:00Z', type: 'session_meta', payload: { session_id: sessionId, timestamp: '2026-08-31T10:00:00Z', cwd: 'C:/work', originator: 'Codex CLI' } },
  { timestamp: '2026-08-31T10:01:00Z', type: 'turn_context', payload: { model } },
  { timestamp: '2026-08-31T10:01:30Z', type: 'event_msg', payload: { info: { total_token_usage: { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0, reasoning_output_tokens: 0, total_tokens: 0 } } } },
  { timestamp: '2026-08-31T10:02:00Z', type: 'event_msg', payload: { info: { total_token_usage: { input_tokens: total, cached_input_tokens: 0, output_tokens: 0, reasoning_output_tokens: 0, total_tokens: total } } } },
];
const codexUsage = (input, total) => ({ timestamp: '2026-08-31T10:03:00Z', type: 'event_msg', payload: { info: { total_token_usage: { input_tokens: input, cached_input_tokens: 0, output_tokens: 0, reasoning_output_tokens: 0, total_tokens: total } } } });
const dumpCodex = (db) => db.prepare("SELECT id, platform, provider, agent, source_path, project, model, started_at, ended_at, duration_seconds, input_tokens, cached_input_tokens, output_tokens, reasoning_tokens, total_tokens, model_calls, reported_cost_usd FROM sessions WHERE platform='codex' ORDER BY id").all().map((row) => ({ ...row }));
const twoFileRoot = (directory) => {
  const root = path.join(directory, 'sessions');
  fs.mkdirSync(root, { recursive: true });
  const fileA = path.join(root, 'a.jsonl'), fileB = path.join(root, 'b.jsonl');
  fs.writeFileSync(fileA, codexFixture('incr-A', 'gpt-incr', 100).map(JSON.stringify).join('\n'));
  fs.writeFileSync(fileB, codexFixture('incr-B', 'gpt-incr', 50).map(JSON.stringify).join('\n'));
  return { root, fileA, fileB };
};

test('collects Codex incrementally with the same state as a full parse', async () => {
  const directory = temp(), { root, fileA } = twoFileRoot(directory);
  const db = openDatabase(path.join(directory, 'usage.sqlite'));
  const first = await collectCodexAsync(db, { root });
  assert.equal(first.status, undefined);
  assert.equal(first.imported, 2);
  assert.equal(first.sourceSessions, 2);
  fs.appendFileSync(fileA, '\n' + JSON.stringify(codexUsage(250, 250)));
  const second = await collectCodexAsync(db, { root });
  assert.equal(second.skipped, undefined);
  assert.equal(second.imported, 1);
  assert.equal(second.sourceSessions, 2);
  assert.equal(db.prepare("SELECT total_tokens FROM sessions WHERE id='incr-A'").get().total_tokens, 250);
  assert.equal(db.prepare("SELECT total_tokens FROM sessions WHERE id='incr-B'").get().total_tokens, 50);
  const reference = openDatabase(path.join(directory, 'reference.sqlite'));
  collectCodex(reference, { root });
  assert.deepEqual(dumpCodex(db), dumpCodex(reference));
  db.close(); reference.close(); fs.rmSync(directory, { recursive: true, force: true });
});

test('purges deleted Codex files without touching the survivors', async () => {
  const directory = temp(), { root, fileB } = twoFileRoot(directory);
  const db = openDatabase(path.join(directory, 'usage.sqlite'));
  await collectCodexAsync(db, { root });
  fs.rmSync(fileB);
  const second = await collectCodexAsync(db, { root });
  assert.equal(second.skipped, undefined);
  assert.equal(second.sourceSessions, 1);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM sessions WHERE platform='codex'").get().n, 1);
  assert.equal(db.prepare("SELECT id FROM sessions WHERE platform='codex'").get().id, 'incr-A');
  db.close(); fs.rmSync(directory, { recursive: true, force: true });
});

test('falls back to a full Codex parse when most files change', async () => {
  const directory = temp(), { root, fileA, fileB } = twoFileRoot(directory);
  const db = openDatabase(path.join(directory, 'usage.sqlite'));
  await collectCodexAsync(db, { root });
  fs.appendFileSync(fileA, '\n' + JSON.stringify(codexUsage(300, 300)));
  fs.appendFileSync(fileB, '\n' + JSON.stringify(codexUsage(80, 80)));
  const second = await collectCodexAsync(db, { root });
  assert.equal(second.skipped, undefined);
  assert.equal(second.sourceSessions, 2);
  const reference = openDatabase(path.join(directory, 'reference.sqlite'));
  collectCodex(reference, { root });
  assert.deepEqual(dumpCodex(db), dumpCodex(reference));
  db.close(); reference.close(); fs.rmSync(directory, { recursive: true, force: true });
});

test('ignores huge non-token lines while keeping their timestamps', async () => {
  const directory = temp(), root = path.join(directory, 'sessions');
  fs.mkdirSync(root, { recursive: true });
  const file = path.join(root, 'big.jsonl');
  const rows = codexFixture('big-1', 'gpt-big', 100);
  const big = '{"timestamp":"2026-08-31T10:05:00Z","type":"event_msg","payload":{"type":"response_item:custom_tool_call_output","data":"' + 'x'.repeat(2 * 1024 * 1024) + '"}}';
  fs.writeFileSync(file, rows.map(JSON.stringify).join('\n') + '\n' + big);
  const db = openDatabase(path.join(directory, 'usage.sqlite'));
  const result = await collectCodexAsync(db, { root });
  assert.equal(result.imported, 1);
  const row = db.prepare('SELECT total_tokens, ended_at FROM sessions WHERE id=?').get('big-1');
  assert.equal(row.total_tokens, 100);
  assert.equal(row.ended_at, '2026-08-31T10:02:00Z');
  fs.writeFileSync(path.join(root, 'stamp.jsonl'), big);
  const stamped = parseCodexSession(path.join(root, 'stamp.jsonl'));
  assert.equal(stamped.startedAt, '2026-08-31T10:05:00Z');
  assert.equal(stamped.endedAt, '2026-08-31T10:05:00Z');
  assert.equal(stamped.total, 0);
  const reference = openDatabase(path.join(directory, 'reference.sqlite'));
  collectCodex(reference, { root });
  assert.deepEqual(dumpCodex(db), dumpCodex(reference));
  db.close(); reference.close(); fs.rmSync(directory, { recursive: true, force: true });
});

test('decodes multibyte characters split across read blocks', () => {
  const directory = temp(), root = path.join(directory, 'sessions');
  fs.mkdirSync(root, { recursive: true });
  const file = path.join(root, 'utf8.jsonl');
  const padding = 'é'.repeat(160000);
  const rows = [
    { timestamp: '2026-08-31T10:00:00Z', type: 'session_meta', payload: { session_id: 'utf8-1', timestamp: '2026-08-31T10:00:00Z', cwd: 'C:/travail-été', originator: 'Codex CLI', note: padding } },
    { timestamp: '2026-08-31T10:01:00Z', type: 'turn_context', payload: { model: 'gpt-été' } },
    { timestamp: '2026-08-31T10:01:30Z', type: 'event_msg', payload: { info: { total_token_usage: { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0, reasoning_output_tokens: 0, total_tokens: 0 } } } },
    { timestamp: '2026-08-31T10:02:00Z', type: 'event_msg', payload: { info: { total_token_usage: { input_tokens: 10, cached_input_tokens: 0, output_tokens: 0, reasoning_output_tokens: 0, total_tokens: 10 } } } },
  ];
  fs.writeFileSync(file, rows.map(JSON.stringify).join('\n'));
  const db = openDatabase(path.join(directory, 'usage.sqlite'));
  const result = collectCodex(db, { root });
  assert.equal(result.imported, 1);
  const row = db.prepare('SELECT model, project, total_tokens FROM sessions WHERE id=?').get('utf8-1');
  assert.equal(row.model, 'gpt-été');
  assert.equal(row.project, 'C:/travail-été');
  assert.equal(row.total_tokens, 10);
  db.close(); fs.rmSync(directory, { recursive: true, force: true });
});

test('unchanged Codex scans skip parsing but notice invalidation from another connection', async t => {
  const directory = temp(), {root} = twoFileRoot(directory);
  const filename=path.join(directory,'usage.sqlite');
  const db=openDatabase(filename), other=new DatabaseSync(filename);
  t.after(()=>{other.close(); db.close(); fs.rmSync(directory,{recursive:true,force:true});});
  await collectCodexAsync(db,{root});
  const cached=await collectCodexAsync(db,{root});
  assert.equal(cached.skipped,true);
  assert.equal(cached.sourceSessions,2);
  assert.equal(cached.filesRead,0);
  other.exec("DELETE FROM app_settings WHERE key='codex_projection_v3'");
  assert.equal((await collectCodexAsync(db,{root})).filesRead,2);
  db.exec("DELETE FROM app_settings WHERE key='codex_projection_v3'");
  assert.equal((await collectCodexAsync(db,{root})).filesRead,2);
});

test('quota cache expires at reset and recovers after a clock rollback', async t => {
  const directory=temp(), authFile=path.join(directory,'auth.json');
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  fs.writeFileSync(authFile,JSON.stringify({auth_mode:'chatgpt',tokens:{access_token:'fixture'}}));
  const now=Date.parse('2026-03-10T00:00:00Z');
  let count=0;
  const fetchImpl=async()=>({ok:true,status:200,json:async()=>({rate_limit:{
    primary_window:{used_percent:++count,reset_at:now/1000+60*count}
  }})});
  const read=(offset,cacheMs)=>collectCodexLimits({authFile,now:now+offset,fetchImpl,cacheMs});
  await read(0,0);
  await read(59000);
  assert.equal(count,1);
  await read(60000);
  assert.equal(count,2);
  await read(-1000);
  assert.equal(count,3);
});

test('reports filesRead and filesReused across incremental runs', async () => {
  const directory = temp(), { root, fileA } = twoFileRoot(directory);
  const db = openDatabase(path.join(directory, 'usage.sqlite'));
  const first = await collectCodexAsync(db, { root });
  assert.equal(first.filesRead, 2);
  assert.equal(first.filesReused, 0);
  fs.appendFileSync(fileA, '\n' + JSON.stringify(codexUsage(250, 250)));
  const second = await collectCodexAsync(db, { root });
  assert.equal(second.filesRead, 1);
  assert.equal(second.filesReused, 1);
  db.close(); fs.rmSync(directory, { recursive: true, force: true });
});

test('Codex keeps parent and child usage, even with embedded parent metadata and repeated snapshots', async (t) => {
  const directory = temp(), root = path.join(directory, 'sessions'), archive = path.join(directory, 'archived_sessions');
  fs.mkdirSync(root);
  fs.mkdirSync(archive);
  const oldHome = process.env.CODEX_HOME;
  process.env.CODEX_HOME = directory;
  const filename = path.join(directory, 'usage.sqlite');
  let db = openDatabase(filename);
  t.after(() => {
    if (oldHome == null) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = oldHome;
    db.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const rows = codexFixture('parent', 'gpt-test', 109);
  rows[0].payload.id = 'parent';
  rows[0].payload.originator = 'Codex Desktop';
  const event = rows.pop();
  event.payload.info.last_token_usage = event.payload.info.total_token_usage;
  rows.pop();
  const child = { ...rows[0], payload: { ...rows[0].payload, id: 'child', parent_thread_id: 'parent' } };
  fs.writeFileSync(path.join(root, 'parent.jsonl'), [...rows, event, event].map(JSON.stringify).join('\n'));
  fs.writeFileSync(path.join(archive, 'child.jsonl'), [child, ...rows, event].map(JSON.stringify).join('\n'));
  const result = await collectCodexAsync(db);
  assert.equal(result.sourceSessions, 1);
  assert.equal(result.filesRead, 2);
  assert.deepEqual(dumpCodex(db).map((row) => [row.id, row.agent, row.total_tokens, row.model_calls]), [
    ['parent', 'Codex Desktop', 109, 1], ['parent~child', 'Codex · sous-agent', 109, 1],
  ]);
  db.close();
  db = openDatabase(filename);
  const reopened = await collectCodexAsync(db);
  assert.equal(reopened.skipped, true);
  assert.equal(reopened.filesRead, 0);
  assert.equal(reopened.filesReused, 2);
  fs.appendFileSync(path.join(root, 'parent.jsonl'), '\n' + JSON.stringify(codexUsage(120, 120)));
  assert.equal((await collectCodexAsync(db)).filesRead, 1);
  assert.equal(db.prepare('SELECT SUM(total_tokens) total FROM sessions').get().total, 229);
  assert.equal((await collectCodexAsync(db, { root: path.join(directory, 'absent') })).status, 'not_connected');
  assert.equal(dumpCodex(db).length, 2);
});

test('a resumed Codex history charges only the last new call, never the inherited total', () => {
  const directory = temp(), file = path.join(directory, 'resume.jsonl');
  const rows = codexFixture('continued', 'gpt-test', 5000000000);
  rows[0].payload.history_base = { thread_id: 'earlier' };
  rows.splice(2, 1);
  rows[2].payload.info.last_token_usage = { input_tokens: 123, total_tokens: 123 };
  rows.push(rows[2], codexUsage(5000000042, 5000000042));
  fs.writeFileSync(file, rows.map(JSON.stringify).join('\n'));
  const [parsed] = parseCodexSession(file);
  assert.equal(parsed.total, 165);
  assert.equal(parsed.modelCalls, 2);
  fs.rmSync(directory, { recursive: true, force: true });
});

test('failed OpenCode projection preserves previous rows', async () => {
  const directory = temp(), file = path.join(directory, 'bad.db'), db = openDatabase(':memory:');
  importSessions(db, [{ id: 'opencode:previous', platform: 'opencode', agent: 'build', sourcePath: 'cached', input: 42 }]);
  fs.writeFileSync(file, 'invalid database');
  const result = await collectOpenCodeAsync(db, { file });
  assert.equal(result.status, 'not_connected');
  assert.equal(db.prepare('SELECT input_tokens FROM sessions').get().input_tokens, 42);
  db.close();
  fs.rmSync(directory, { recursive: true, force: true });
});

test('Codex does not report a null percentage as a full quota or duplicate the weekly window', () => {
  const week = { used_percent: 36, limit_window_seconds: 604800 };
  for (const primary_window of [week, { used_percent: null }]) {
    const limits = normalizeLimits({ rate_limit: { primary_window, secondary_window: week } });
    assert.equal(limits.primary, null);
    assert.equal(limits.secondary.remaining, 64);
  }
  assert.equal(normalizeLimits({ rate_limit: { secondary_window: { used_percent: 13 } } }).secondary.remaining, 87);
});

test('old Codex usage survives a rebuild until the corresponding JSONL returns', async (t) => {
  const directory = temp(), db = openDatabase(':memory:');
  t.after(() => { db.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  const { root } = twoFileRoot(directory);
  importSessions(db, [{ platform: 'codex', agent: 'Codex CLI', id: 'legacy:2026-01-01:10:model',
    sourcePath: path.join(directory, 'elsewhere', 'returned.jsonl:2026-01-01:10:model'), input: 99, total: 99 }]);
  const sum = () => db.prepare('SELECT SUM(input_tokens) n FROM sessions').get().n;
  await collectCodexAsync(db, { root });
  assert.equal(sum(), 249);
  collectCodex(db, { root, isolated: true });
  assert.equal(sum(), 249);
  await collectCodexAsync(db, { root });
  fs.writeFileSync(path.join(root, 'returned.jsonl'), codexFixture('legacy', 'model', 110).map(JSON.stringify).join('\n'));
  await collectCodexAsync(db, { root });
  assert.equal(sum(), 260);
  assert.equal(dumpCodex(db).length, 3);
});

test('forecast uses the verified cycle on first launch, without changing the quota response', (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const limits = { status: 'connected', plan: 'prolite', fetchedAt: '2026-12-26T00:00:00.000Z',
    primary: null, secondary: { remaining: 75, seconds: 604800, resetsAt: '2027-01-01T00:00:00.000Z' } };
  const result = forecastLimits(db, limits);
  assert.equal(result.primary, null);
  const f = result.secondary.forecast;
  assert.equal(f.exhaustsAt, '2026-12-29T00:00:00.000Z');
  assert.equal(f.recent, false);
  assert.equal(f.hourly * 24, 25);
  assert.equal(f.sustainableHourly * 24, 12.5);
  assert.equal(f.atReset, 0);
  assert.equal(limits.secondary.forecast, undefined);
});

test('recent quota pace excludes other plans, resets, stale responses and cached duplicates', (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const sample = (hour, remaining, plan = 'pro', reset = '05') => ({
    status: 'connected', plan, fetchedAt: '2026-12-26T0' + hour + ':00:00.000Z',
    primary: { remaining, seconds: 18000, resetsAt: '2026-12-26T' + reset + ':00:00.000Z' }, secondary: null,
  });
  const a = sample(1, 80);
  assert.equal(recordLimitsHistory(db, a), 1);
  assert.equal(recordLimitsHistory(db, a), 0);
  const current = sample(2, 70);
  const f = forecastLimits(db, current).primary.forecast;
  assert.equal(f.recent, true);
  assert.equal(f.hourly, 10);
  assert.equal(f.atReset, 40);
  assert.equal(f.exhaustsAt, null);
  assert.equal(forecastLimits(db, sample(2, 80)).primary.forecast.hourly, 0);
  assert.equal(forecastLimits(db, sample(2, 90)).primary.forecast, undefined);
  assert.equal(forecastLimits(db, sample(2, 70, 'plus')).primary.forecast.recent, false);
  assert.equal(forecastLimits(db, sample(2, 70, 'pro', '06')).primary.forecast.recent, false);
  assert.equal(forecastLimits(db, { ...current, status: 'network' }).primary.forecast, undefined);
  assert.equal(forecastLimits(db, sample(5, 0)).primary.forecast, undefined);
});

test('forecast waits for a verified duration, enough time and a valid reset', (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const base = { remaining: 98, seconds: 18000, resetsAt: '2026-12-26T05:00:00Z' };
  const predict = (primary, fetchedAt = '2026-12-26T01:00:00Z') =>
    forecastLimits(db, { status: 'connected', primary, fetchedAt }).primary.forecast;
  assert.equal(predict({ ...base, seconds: null }), undefined);
  assert.equal(predict({ ...base, resetsAt: null }), undefined);
  assert.equal(predict(base, '2026-12-26T00:03:00Z'), undefined);
  assert.equal(predict({ ...base, remaining: 100 }).exhaustsAt, null);
});

test('Zstandard and plain Codex journals share one parser and replace older evidence exactly once', async (t) => {
  const directory = temp(), db = openDatabase(':memory:'), previousHome = process.env.CODEX_HOME;
  const root = path.join(directory, 'sessions'), archive = path.join(directory, 'archived_sessions');
  fs.mkdirSync(root); fs.mkdirSync(archive);
  process.env.CODEX_HOME = directory;
  t.after(() => {
    if (previousHome == null) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previousHome;
    db.close(); fs.rmSync(directory, { recursive: true, force: true });
  });
  const a = path.join(root, 'rollout-a.jsonl'), z = path.join(archive, 'rollout-a.jsonl.zst');
  const b = path.join(root, 'rollout-b_abc.jsonl.zst');
  const write = (file, id, n) => {
    const rows = codexFixture(id, 'modele-é', n);
    rows.splice(1, 0, { type: 'response_item', payload: '01234'.repeat(150000) });
    const text = rows.map(JSON.stringify).join('\n');
    fs.writeFileSync(file, file.endsWith('.zst') ? zlib.zstdCompressSync(text) : text);
  };
  write(z, 'a', 100);
  write(b, 'b', 60);
  importSessions(db, [{ platform: 'codex', agent: 'Codex CLI', id: 'legacy:1',
    sourcePath: path.join(root,'rollout-a.jsonl:2026-08-31:10:provider/model'), total: 70, input: 70 }]);
  const sum = () => db.prepare("SELECT SUM(total_tokens) n FROM sessions WHERE platform='codex'").get().n;
  const first = await collectCodexAsync(db);
  assert.equal(first.filesRead, 2);
  assert.equal(sum(), 160);
  assert.equal(db.prepare("SELECT model FROM sessions WHERE id='b~abc'").get().model, 'modele-é');
  assert.equal((await collectCodexAsync(db)).filesReused, 2);
  write(a, 'a', 110);
  assert.equal((await collectCodexAsync(db)).filesRead, 1);
  assert.equal(sum(), 170);
  fs.unlinkSync(a);
  assert.equal((await collectCodexAsync(db)).filesRead, 1);
  assert.equal(sum(), 160);
  write(z, 'a', 230);
  await collectCodexAsync(db);
  assert.equal(sum(), 290);
  assert.equal(collectCodex(db).imported, 2);
  assert.equal(sum(), 290);
  fs.writeFileSync(z, 'invalid');
  const failed = await collectCodexAsync(db);
  assert.equal(failed.status, 'not_connected');
  assert.ok(failed.error);
  assert.equal(sum(), 290);
  write(z, 'a', 240);
  await collectCodexAsync(db);
  assert.equal(sum(), 300);
});

test('compressed journal keeps Paris dates across a change of month and a split line', async (t) => {
  const directory = temp(), db = openDatabase(':memory:');
  t.after(() => { db.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  const data = codexFixture('months', 'gpt-test', 120);
  data.at(-1).timestamp = '2026-08-31T21:59:00Z';
  data.push({ ...codexUsage(350, 350), timestamp: '2026-08-31T22:00:00Z' });
  fs.writeFileSync(path.join(directory, 'month.jsonl.zst'), zlib.zstdCompressSync(data.map(JSON.stringify).join('\n')));
  const result = await collectCodexAsync(db, { root: directory });
  assert.equal(result.imported, 2);
  const rows = db.prepare('SELECT id,total_tokens FROM sessions ORDER BY started_at').all();
  assert.match(rows[0].id, /2026-08-31/);
  assert.match(rows[1].id, /2026-09-01/);
  assert.deepEqual(rows.map((row) => row.total_tokens), [120,230]);
});

test('Codex removes only the inherited call across journals, recomputes dates and survives a restart', async (t) => {
  const directory = temp(), root = path.join(directory, 'sessions'), file = path.join(directory, 'usage.sqlite');
  fs.mkdirSync(root);
  let db = openDatabase(file);
  t.after(() => { db.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  const original = path.join(root, 'z-original.jsonl.zst'), resumed = path.join(root, 'a-resume_fork.jsonl');
  const stamp = (minute) => `2026-09-10T10:0${minute}:00.000Z`;
  const meta = (id, fork) => ({ type: 'session_meta', timestamp: stamp(0), payload: {
    id, session_id: 'main', ...(fork ? { history_base: { thread_id: id } } : {}),
  } });
  const event = (minute, cumulative, last) => ({
    type: 'event_msg', timestamp: stamp(minute), payload: { info: {
      total_token_usage: { total_tokens: cumulative, input_tokens: cumulative, cached_input_tokens: 20 },
      last_token_usage: { total_tokens: last, input_tokens: last, cached_input_tokens: 20 },
    } },
  });
  const writeOriginal = () => fs.writeFileSync(original, zlib.zstdCompressSync(
    [meta('main', false), event(1, 60, 60), event(2, 100, 40)].map(JSON.stringify).join('\n')));
  const sums = () => db.prepare('SELECT SUM(total_tokens), SUM(model_calls), SUM(cached_input_tokens) FROM sessions').get();
  const totals = () => Object.values(sums());
  writeOriginal();
  fs.writeFileSync(resumed, [meta('main', true), event(3, 100, 40), event(4, 140, 40)].map(JSON.stringify).join('\n'));
  assert.equal((await collectCodexAsync(db, { root })).replays, 1);
  assert.deepEqual(totals(), [140, 3, 20]);
  assert.equal(db.prepare("SELECT started_at FROM sessions WHERE id='main~fork'").get().started_at, stamp(4));
  db.close();
  db = openDatabase(file);
  assert.equal((await collectCodexAsync(db, { root })).filesReused, 2);
  fs.appendFileSync(resumed, '\n' + JSON.stringify(event(5, 180, 40)));
  assert.equal((await collectCodexAsync(db, { root })).filesRead, 1);
  assert.deepEqual(totals(), [180, 4, 20]);
  fs.unlinkSync(original);
  await collectCodexAsync(db, { root });
  assert.deepEqual(totals(), [120, 3, 20]);
  writeOriginal();
  await collectCodexAsync(db, { root });
  assert.deepEqual(totals(), [180, 4, 20]);
  collectCodex(db, { root });
  assert.deepEqual(totals(), [180, 4, 20]);
});

test('a replay-only fork contributes nothing and equal counters on another thread still count', async (t) => {
  const directory = temp(), db = openDatabase(':memory:');
  t.after(() => { db.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  const write = (name, id, stamp, resume, last = 35) => {
    const rows = codexFixture('main', 'model', 100);
    rows[0].payload.id = id;
    if (resume) {
      rows[0].payload.history_base = { thread_id: id };
      rows.splice(2, 1);
    }
    rows.at(-1).payload.info.last_token_usage = { total_tokens: last, input_tokens: last };
    rows.at(-1).timestamp = stamp;
    fs.writeFileSync(path.join(directory, name + '.jsonl'), rows.map(JSON.stringify).join('\n'));
  };
  write('base', 'main', '2026-08-31T10:01:00Z', false);
  write('resume_duplicate', 'main', '2026-08-31T10:04:00Z', true);
  write('resume_child', 'child', '2026-08-31T10:05:00Z', true);
  write('resume_new', 'main', '2026-08-31T10:06:00Z', true, 36);
  const result = await collectCodexAsync(db, { root: directory });
  assert.equal(result.replays, 1);
  assert.equal(result.imported, 3);
  assert.equal(db.prepare('SELECT SUM(total_tokens) n FROM sessions').get().n, 171);
});
