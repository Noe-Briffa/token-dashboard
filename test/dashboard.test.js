import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase, importSessions } from '../src/collector.js';
import { availableQuota, quotaBuckets, quotaWarnings } from '../public/dashboard.js';

test('quota bars use the last measurement per interval and leave actual gaps', () => {
  const end = Date.parse('2026-12-27T20:00:00Z');
  const point = (hours, p, s = null) => ({t: new Date(end - hours * 3600000).toISOString(), p, s});
  const points = [point(24.1, 70), point(24, 80), point(19, 62), point(20, 74),
    point(9, 0), point(3, 100, 54), point(0, 81, 42), point(-1, 20)];
  assert.deepEqual(quotaBuckets(points, 'p', end, 1, 4).map(b=>b.value), [62, null, 0, 81]);
  assert.deepEqual(quotaBuckets(points, 's', end, 1, 4).map(b=>b.value), [null, null, null, 42]);
});

test('notifications require an actual crossing in the same window and respect preferences', () => {
  const snapshot = (remaining, resetsAt='A') => ({status:'connected', primary:{remaining, resetsAt}});
  const prefs = { alerts:true };
  assert.deepEqual(quotaWarnings(null, snapshot(10), prefs), []);
  assert.deepEqual(quotaWarnings(snapshot(23), snapshot(20), {}), []);
  assert.equal(quotaWarnings(snapshot(23), snapshot(20), prefs).length, 1);
  assert.deepEqual(quotaWarnings(snapshot(20), snapshot(19), prefs), []);
  assert.equal(quotaWarnings(snapshot(19), snapshot(4), prefs).length, 1);
  assert.deepEqual(quotaWarnings(snapshot(19), snapshot(4,'B'), prefs), []);
  assert.deepEqual(quotaWarnings(snapshot(19), {...snapshot(4),status:'network'}, prefs), []);
  const risk=snapshot(32);
  risk.primary.forecast={exhaustsAt:'2026-12-27T20:00:00Z'};
  assert.equal(quotaWarnings(snapshot(50), risk, {predict:true}).length, 1);
  assert.deepEqual(quotaWarnings(risk, risk, {predict:true}), []);
});

test('tray mode defers journal collection and all breakdowns agree with uncached totals', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dashboard-compact-'));
  const original = { ...process.env };
  Object.assign(process.env, { AI_USAGE_TRAY:'1', AI_USAGE_DATA_DIR:root, AI_USAGE_LEGACY_DATA_DIR:root, CODEX_HOME:root });
  const db = openDatabase(path.join(root, 'usage.sqlite'));
  const session = { platform:'codex', agent:'Codex', model:'test', startedAt:'2026-03-29T10:00:00Z', input:40, output:3, cached:30, total:43, modelCalls:1 };
  importSessions(db, [
    {...session, id:'a', project:'D:/demo/Studio', sourcePath:'a'},
    {...session, id:'b', project:'D:/demo/Web', sourcePath:'b'},
  ]);
  db.close();
  const api = await import('../src/server.js?compact');
  const { url } = await api.startServer({port:0});
  t.after(async () => {
    await api.stopServer();
    for (const key of ['AI_USAGE_TRAY','AI_USAGE_DATA_DIR','AI_USAGE_LEGACY_DATA_DIR','CODEX_HOME']) {
      if (original[key] == null) delete process.env[key];
      else process.env[key] = original[key];
    }
    fs.rmSync(root, {recursive:true, force:true});
  });
  const dashboard = await fetch(url+'/dashboard.js');
  assert.equal(dashboard.status, 200);
  assert.match(dashboard.headers.get('content-type'), /javascript/);
  const read = suffix => api.data(new URLSearchParams('platform=codex&to=2026-03-29&period=7'+suffix));
  const result = read('');
  assert.equal(result.summary.total - result.summary.cached, 26);
  for (const collection of [result.models, result.projects, result.agents, result.platforms, result.daily.flatMap(d=>d.series)]) {
    assert.equal(collection.reduce((sum,row) => sum + row.total - row.cache_tokens, 0), 26);
  }
  assert.equal(read('&project=Studio').summary.total, 43);
  await new Promise(resolve => setTimeout(resolve,1100));
  const state = await (await fetch(url+'/api/refresh/status')).json();
  assert.equal(state.startedAt, null);
});

test('opens the only available quota and preserves a valid user selection', () => {
  const weekly = { remaining:0 };
  assert.equal(availableQuota({primary:null, secondary:weekly}, 0), 1);
  assert.equal(availableQuota({primary:weekly, secondary:null}, 1), 0);
  assert.equal(availableQuota({primary:weekly, secondary:weekly}, 1), 1);
  assert.equal(availableQuota({primary:weekly, secondary:weekly}, 0), 0);
  assert.equal(availableQuota({}, 1), 1);
});
