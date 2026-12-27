import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectCodexAsync, importOpenCodeSkillEvents, importSessions, openDatabase } from '../src/collector.js';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

// Une requête lente peut déclencher la collecte différée du serveur de test.
// Isoler aussi la source des journaux, même lorsque la base est déjà temporaire.
const originalCodexHome = process.env.CODEX_HOME;
const testHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dashboard-test-codex-'));
process.env.CODEX_HOME = testHome;
test.after(() => {
  if (originalCodexHome == null) delete process.env.CODEX_HOME;
  else process.env.CODEX_HOME = originalCodexHome;
  fs.rmSync(testHome, { recursive: true, force: true });
});

test('serves the dashboard before the initial collection finishes', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-usage-server-'));
  const database = openDatabase(path.join(dataDir, 'usage.sqlite'));
  importSessions(database, [
    { platform: 'opencode', agent: 'explore', id: 'opencode:session-1:gpt-test:2026-09-18:10', sourcePath: 'segment-1', startedAt: '2026-09-18T12:00:00.000Z', endedAt: '2026-09-18T12:30:00.000Z', durationSeconds: 1800, modelCalls: 1, total: 10 },
    { platform: 'opencode', agent: 'explore', id: 'opencode:session-1:gpt-test:2026-09-18:11', sourcePath: 'segment-2', startedAt: '2026-09-18T12:30:00.000Z', endedAt: '2026-09-18T13:00:00.000Z', durationSeconds: 1800, modelCalls: 2, total: 10 },
    { platform: 'opencode', agent: 'build', id: 'opencode:session-2', sourcePath: 'session-2', startedAt: '2026-09-19T12:00:00.000Z', endedAt: '2026-09-19T12:20:00.000Z', durationSeconds: 1200, modelCalls: 1, total: 10 },
    { platform: 'opencode', agent: 'general', id: 'opencode:session-3', sourcePath: 'session-3', startedAt: '2026-09-18T13:00:00.000Z', endedAt: '2026-09-18T14:00:00.000Z', durationSeconds: 3600, modelCalls: 1, total: 10 },
    { platform: 'opencode', agent: 'build', id: 'opencode:general-root', sourcePath: 'general-root', project: 'C:/Users/noebr', startedAt: '2026-09-18T14:00:00.000Z', endedAt: '2026-09-18T14:30:00.000Z', durationSeconds: 1800, modelCalls: 1, total: 10 },
    { platform: 'opencode', agent: 'build', id: 'opencode:general-child', sourcePath: 'general-child', project: 'C:\\Users\\noebr\\Documents\\Opencode\\demo', startedAt: '2026-09-18T14:15:00.000Z', endedAt: '2026-09-18T15:00:00.000Z', durationSeconds: 2700, modelCalls: 1, total: 10 },
    { platform: 'opencode', agent: 'build', id: 'opencode:build-zero', sourcePath: 'build-zero', startedAt: '2026-09-18T15:30:00.000Z', endedAt: '2026-09-18T15:30:00.000Z', durationSeconds: 1318489, modelCalls: 0, total: 10 },
  ]);
  importOpenCodeSkillEvents(database, [
    { id: 'skill-1', day: '2026-09-18', skill: 'caveman', agent: 'plan', time_created: Date.parse('2026-09-18T14:00:00.000Z') },
    { id: 'skill-2', day: '2026-09-18', skill: 'caveman', agent: 'build', time_created: Date.parse('2026-09-18T14:01:00.000Z') },
  ]);
  database.close();
  const child = spawn(process.execPath, ['src/server.js'], {
    cwd: root,
    env: { ...process.env, PORT: '0', USERPROFILE: dataDir, HOME: dataDir, CODEX_HOME: path.join(dataDir, '.codex'), AI_USAGE_DATA_DIR: dataDir, AI_USAGE_LEGACY_DATA_DIR: path.join(dataDir, 'legacy') },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  try {
    let output = '';
    const url = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('server startup timeout')), 5000);
      child.stdout.on('data', (chunk) => {
        output += chunk;
        const match = output.match(/http:\/\/127\.0\.0\.1:\d+/);
        if (match) { clearTimeout(timer); resolve(match[0]); }
      });
      child.once('error', reject);
      child.once('exit', (code) => { if (code !== null) reject(new Error(`server exited with ${code}`)); });
    });
    const response = await fetch(url, { signal: AbortSignal.timeout(1000) });
    assert.equal(response.status, 200);
    const favicon = await fetch(url + '/favicon.svg', { signal: AbortSignal.timeout(1000) });
    assert.equal(favicon.status, 200);
    assert.match(favicon.headers.get('content-type') || '', /^image\/svg\+xml/);
    assert.match(await favicon.text(), /Token Dashboard/);
    const data = await (await fetch(url + '/api/data?from=2026-09-01&to=2026-09-02&activityFrom=2026-09-14&activityTo=2026-09-20', { signal: AbortSignal.timeout(1000) })).json();
    assert.equal(data.activityVersion, 3);
    assert.equal(typeof data.skillSource.eventCount, 'number');
    assert.equal(typeof data.skillSource.cacheAvailable, 'boolean');
    assert.equal(typeof data.skillSource.status, 'string');
    assert.deepEqual(data.activityRange, { start: '2026-09-14', end: '2026-09-20' });
    assert.equal(data.activity.length, 168);
    assert.equal(data.activity.every((cell) => Number.isInteger(cell.dayIndex) && cell.dayIndex >= 0 && cell.dayIndex < 7 && cell.hour >= 0 && cell.hour < 24), true);
    const saveColor = await fetch(url + '/api/pricing', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pricing: [{ platform: 'opencode', model: 'gpt-test', input: '0', cached: '0', output: '0', reasoning: '0', color: '#12abef' }] }),
      signal: AbortSignal.timeout(1000),
    });
    assert.equal(saveColor.status, 200);
    const legacySave = await fetch(url + '/api/pricing', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pricing: [{ platform: 'opencode', model: 'gpt-test', input: '0', cached: '0', output: '0', reasoning: '0' }] }),
      signal: AbortSignal.timeout(1000),
    });
    assert.equal(legacySave.status, 200);
    const savedPricing = await (await fetch(url + '/api/data?from=2026-09-18&to=2026-09-19', { signal: AbortSignal.timeout(1000) })).json();
    assert.equal(savedPricing.pricing.find((row) => row.model === 'gpt-test').color, '#12abef');
    const agents = await (await fetch(url + '/api/data?from=2026-09-18&to=2026-09-19', { signal: AbortSignal.timeout(1000) })).json();
    assert.equal(agents.agentDaily[0].workedSeconds, 10800);
    assert.deepEqual(agents.agentDaily[0].agents, [
      { agent: 'explore', system: false, calls: 3, workedSeconds: 3600 },
      { agent: 'build', system: true, calls: 2, workedSeconds: 3600 },
      { agent: 'general', system: true, calls: 1, workedSeconds: 3600 },
    ]);
    assert.deepEqual(agents.agentDaily[1].agents, [
      { agent: 'build', system: true, calls: 1, workedSeconds: 1200 },
    ]);
    assert.equal(agents.agentDaily.reduce((sum, day) => sum + day.workedSeconds, 0), 12000);
    const agentsWeek = await (await fetch(url + '/api/data?from=2026-09-01&to=2026-09-02&agentsFrom=2026-09-14&agentsTo=2026-09-20', { signal: AbortSignal.timeout(1000) })).json();
    assert.deepEqual(agentsWeek.agentRange, { start: '2026-09-14', end: '2026-09-20' });
    assert.equal(agentsWeek.agentDaily.length, 7);
    assert.equal(agentsWeek.agentDaily.reduce((sum, day) => sum + day.workedSeconds, 0), 12000);
    assert.deepEqual(agentsWeek.agentDaily[4].agents, [
      { agent: 'explore', system: false, calls: 3, workedSeconds: 3600 },
      { agent: 'build', system: true, calls: 2, workedSeconds: 3600 },
      { agent: 'general', system: true, calls: 1, workedSeconds: 3600 },
    ]);
    assert.deepEqual(agents.skillDaily, [
      { day: '2026-09-18', skills: [{ skill: 'caveman', agent: 'build', activations: 1 }, { skill: 'caveman', agent: 'plan', activations: 1 }] },
      { day: '2026-09-19', skills: [] },
    ]);
    const general = await (await fetch(url + '/api/data?from=2026-09-18&to=2026-09-19&project=G%C3%A9n%C3%A9ral', { signal: AbortSignal.timeout(1000) })).json();
    assert.equal(general.summary.sessions, 2);
    const codexOnly = await fetch(url + '/api/refresh?platform=codex', { method: 'POST' });
    assert.equal(codexOnly.status, 202);
    const status = await (await fetch(url + '/api/refresh/status')).json();
    assert.equal(status.onlyCodex, true);
    assert.equal(status.result.opencode, null);
    assert.equal(status.result.skills, null);
  } finally {
    child.kill();
    if (child.exitCode === null) await new Promise((resolve) => child.once('exit', resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('starts and stops as an embeddable server', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-usage-monitor-'));
  process.env.AI_USAGE_DATA_DIR = dataDir;
  process.env.AI_USAGE_LEGACY_DATA_DIR = dataDir;
  const { startServer, stopServer } = await import(`../src/server.js?test=${Date.now()}`);
  try {
    const { url } = await startServer({ port: 0 });
    assert.equal((await fetch(url, { signal: AbortSignal.timeout(1000) })).status, 200);
  } finally {
    await stopServer();
    fs.rmSync(dataDir, { recursive: true, force: true });
    delete process.env.AI_USAGE_DATA_DIR;
    delete process.env.AI_USAGE_LEGACY_DATA_DIR;
  }
});

test('Paris dates, distinct sessions and calls agree with agent, project and daily totals', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dashboard-paris-'));
  process.env.AI_USAGE_DATA_DIR = directory;
  process.env.AI_USAGE_LEGACY_DATA_DIR = directory;
  const db = openDatabase(path.join(directory, 'usage.sqlite'));
  const session = { platform: 'codex', agent: 'Codex Desktop', model: 'gpt-test', project: 'D:/work/A_B', input: 20, total: 20, modelCalls: 1 };
  importSessions(db, [
    { ...session, id: 'root:day:01:gpt-test', sourcePath: 'one', startedAt: '2026-03-28T23:00:00Z' },
    { ...session, id: 'root~child', agent: 'Codex · sous-agent', sourcePath: 'two', startedAt: '2026-03-29T21:59:59Z' },
    { ...session, id: 'outside', sourcePath: 'outside', startedAt: '2026-03-29T22:00:00Z' },
    { ...session, id: 'other', sourcePath: 'other', project: 'D:/work/AXBackup', startedAt: '2026-03-29T12:00:00Z' },
  ]);
  db.close();
  const api = await import('../src/server.js?paris');
  const { url } = await api.startServer({ port: 0 });
  t.after(async () => {
    await api.stopServer();
    delete process.env.AI_USAGE_DATA_DIR;
    delete process.env.AI_USAGE_LEGACY_DATA_DIR;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const result = api.data(new URLSearchParams({ platform: 'codex', project: 'A_B', from: '2026-03-29', to: '2026-03-29' }));
  assert.equal(result.summary.sessions, 1);
  assert.equal(result.summary.calls, 2);
  assert.equal(result.summary.total, 40);
  assert.equal(result.topSessions.length, 1);
  assert.equal(result.topSessions[0].total, 40);
  assert.equal(result.agents.length, 2);
  assert.equal(result.daily[0].series[0].total, 40);
  assert.equal(result.agentDaily[0].agents.length, 2);
  assert.equal(api.data(new URLSearchParams({ project: 'nothing' })).summary.sessions, 0);
  for (const search of ['from=2026-02-31', 'from=2026-01-02&to=2026-01-01', 'period=1000000000']) {
    assert.equal((await fetch(url + '/api/data?' + search)).status, 400);
  }
  const post = (pricing, origin = url) => fetch(url + '/api/pricing', {
    method: 'POST', headers: { 'Content-Type': 'application/json', origin }, body: JSON.stringify({ pricing }),
  });
  const price = { platform: 'codex', model: 'gpt-test', input: '2,5', per_minute: 3, cache_write: 4, color: '#123456' };
  assert.equal((await post([price], 'http://localhost:3000')).status, 403);
  assert.equal((await post([price])).status, 200);
  assert.equal((await post([{ ...price, input: 111 }, { ...price, output: -1 }])).status, 400);
  const saved = api.data(new URLSearchParams()).pricing.find((row) => row.model === price.model);
  assert.equal(saved.input_usd_per_million, 2.5);
  assert.equal(saved.per_minute_usd, 3);
  assert.equal(saved.cache_writes_usd_per_million, 4);
  assert.equal(saved.color, '#123456');
});

test('conversation list expands beyond the top ten, groups child calls and respects filters', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dashboard-threads-'));
  const original = process.env.CODEX_HOME;
  process.env.CODEX_HOME = process.env.AI_USAGE_DATA_DIR = process.env.AI_USAGE_LEGACY_DATA_DIR = directory;
  const stateFile = path.join(directory, 'state_5.sqlite');
  const state = new DatabaseSync(stateFile);
  state.exec(`
    CREATE TABLE threads(id TEXT PRIMARY KEY, title TEXT, first_user_message TEXT, agent_nickname TEXT, agent_role TEXT);
    INSERT INTO threads VALUES ('root','Refonte','Private message',NULL,NULL),
      ('child','Private message','Private message','Ada','worker'),
      ('other0','Private message','Private message',NULL,NULL);
  `);
  state.close();
  const db = openDatabase(path.join(directory, 'usage.sqlite'));
  const session = { platform: 'codex', agent: 'Codex Desktop', model: 'gpt-test', project: 'D:/work/A',
    input: 20, total: 20, modelCalls: 1, startedAt: '2026-03-29T10:00:00Z' };
  const child = { ...session, agent: 'Codex · sous-agent', model: 'gpt-child' };
  importSessions(db, [
    { ...session, id: 'root:day:01:gpt-test', sourcePath: 'one' },
    { ...child, id: 'root~child:day:03:gpt-child', sourcePath: 'two' },
    { ...child, id: 'root~child:day:04:gpt-child', sourcePath: 'three' },
    { ...child, id: 'root~another', sourcePath: 'four', model: 'alt', input: 10, total: 10 },
    ...Array.from({ length: 11 }, (_, i) => ({ ...session, id: 'other' + i, sourcePath: 'x' + i })),
  ]);
  db.close();
  const api = await import('../src/server.js?threads');
  const { url } = await api.startServer({ port: 0 });
  t.after(async () => {
    await api.stopServer();
    if (original == null) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = original;
    delete process.env.AI_USAGE_DATA_DIR;
    delete process.env.AI_USAGE_LEGACY_DATA_DIR;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const read = async (extra) => (await fetch(url + '/api/data?platform=codex&from=2026-03-29&to=2026-03-29' + extra)).json();
  const overview = await read('');
  assert.equal(overview.topSessions.length, 10);
  assert.equal(overview.conversations, undefined);
  const all = await read('&conversations=1');
  assert.equal(all.conversations.length, 12);
  assert.equal(JSON.stringify(all).includes('Private message'), false);
  const row = all.conversations[0];
  assert.equal(row.title, 'Refonte');
  assert.equal(row.total, 70);
  assert.equal(row.threads.length, 3);
  assert.equal(row.threads[0].child, false);
  assert.equal(row.threads[1].nickname, 'Ada');
  assert.equal(row.threads[1].role, 'worker');
  assert.equal(row.threads[1].calls, 2);
  assert.equal(row.threads.reduce((sum, item) => sum + item.total, 0), row.total);
  const filtered = await read('&conversations=1&model=gpt-child');
  assert.equal(filtered.conversations.length, 1);
  assert.equal(filtered.conversations[0].threads.length, 1);
  assert.equal(filtered.conversations[0].total, 40);
  fs.unlinkSync(stateFile);
  const fallback = await read('&conversations=1');
  assert.equal(fallback.conversations[0].threads[1].id, 'child');
});

test('30, 90 and 365 days include the correct Codex archives exactly once', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dashboard-periods-'));
  const root = path.join(directory, 'sessions');
  fs.mkdirSync(root);
  process.env.AI_USAGE_DATA_DIR = process.env.AI_USAGE_LEGACY_DATA_DIR = directory;
  const db = openDatabase(path.join(directory, 'usage.sqlite'));
  const end = '2026-12-26';
  const samples = [
    ['current.jsonl', '2026-12-26T08:30:00Z', 10],
    ['start-30.jsonl.zst', '2026-11-26T23:00:00Z', 20],
    ['start-90.jsonl.zst', '2026-09-27T22:00:00Z', 40],
    ['start-365.jsonl.zst', '2025-12-26T23:00:00Z', 80],
    ['outside.jsonl.zst', '2025-12-26T22:59:59Z', 160],
  ];
  for (const [file, timestamp, total] of samples) {
    const usage = { input_tokens: total - 1, cached_input_tokens: total - 2, output_tokens: 1, total_tokens: total };
    const text = [
      { timestamp, type: 'session_meta', payload: { id: file.split('.')[0] } },
      { timestamp, type: 'event_msg', payload: { info: { last_token_usage: usage, total_token_usage: usage } } },
    ].map(JSON.stringify).join('\n');
    fs.writeFileSync(path.join(root, file), file.endsWith('.zst') ? zlib.zstdCompressSync(text) : text);
  }
  const collected = await collectCodexAsync(db, { root });
  db.close();
  assert.equal(collected.imported, 5);
  const api = await import('../src/server.js?periods');
  const { url } = await api.startServer({ port: 0 });
  t.after(async () => {
    await api.stopServer();
    delete process.env.AI_USAGE_DATA_DIR;
    delete process.env.AI_USAGE_LEGACY_DATA_DIR;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  for (const [period, total, cached] of [[30, 30, 26], [90, 70, 64], [365, 150, 142]]) {
    const response = await fetch(url + '/api/data?platform=codex&to=' + end + '&period=' + period);
    const data = await response.json();
    assert.equal(data.daily.length, period);
    assert.equal(data.summary.total, total);
    assert.equal(data.summary.codex_cached, cached);
    assert.equal(data.daily.flatMap((day) => day.series).reduce((sum, item) => sum + item.total, 0), total);
  }
});
