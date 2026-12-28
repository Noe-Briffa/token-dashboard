import test from 'node:test';
import { unusedQuota } from '../public/dashboard.js';
import { cycleActivity } from '../src/quota-quality.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase, importSessions, forecastLimits, recordLimitsHistory } from '../src/collector.js';
import { availableQuota, forecastLabel, todayCard, quotaBuckets, quotaWarnings, tokenParts, paceLabel, barAnnotation, quotaTrack } from '../public/dashboard.js';

test('unused quota includes zero and ignores active, missing and post-reset observations', ()=>{
  const end='2026-03-29T04:00:00Z';
  const cycle=(last,remaining,activity='idle')=>({end,last,remaining,activity});
  const excluded=[cycle('2026-03-29T03:59:59Z',90,'active'),cycle(end,50),cycle('invalid',50),
    cycle('2026-03-29T03:59:59Z',90,'unknown'),
    cycle('2026-03-29T03:00:00Z',null),cycle('2026-03-29T04:01:00Z',100)];
  assert.deepEqual(unusedQuota(excluded),{count:0,average:null});
  assert.deepEqual(unusedQuota([...excluded,cycle('2026-03-28T12:00:00Z',0),
    cycle('2026-03-29T03:59:00Z',25)]),{count:2,average:12.5});
});

test('cycle activity checks both call boundaries, ignores other providers and flags gaps', ()=>{
  const db=new DatabaseSync(':memory:');
  db.exec('CREATE TABLE sessions(platform,started_at,ended_at,model_calls,total_tokens)');
  const add=(a,b,p='codex')=>db.prepare('INSERT INTO sessions VALUES(?,?,?,1,1)').run(p,a,b);
  const cycles=[{last:'2026-03-28T20:00:00Z',end:'2026-03-29T07:00:00Z',remaining:31}];
  const status=()=>cycleActivity(db,cycles)[0].activity;
  add(cycles[0].last,cycles[0].last);
  assert.equal(status(),'unknown');
  add(cycles[0].end,cycles[0].end);
  add('2026-03-29T02:00:00Z','2026-03-29T02:10:00Z','opencode');
  assert.equal(status(),'idle');
  assert.equal(cycleActivity(db,cycles,true)[0].activity,'unknown');
  add(cycles[0].last,cycles[0].end);
  assert.equal(status(),'unknown');
  add(cycles[0].last,'2026-03-29T06:59:59Z');
  assert.equal(status(),'active');
  db.close();
});

test('quota overview keeps forecasts and recharge visible without expanding confidence', ()=>{
  const item={remaining:54,seconds:604800,resetsAt:'2026-12-31T12:00:00Z',
    forecast:{atReset:7.3,confidence:'moyenne',hourly:0.5,sustainableHourly:0.56,recent:true,samples:24,hours:12},
    pace:{used:46,elapsed:43,delta:3},plan:{budget:9.3,daily:12.4,usedToday:3.1}};
  const result=forecastLabel(item);
  assert.match(result,/7,3 %/);
  assert.match(result,/12 % \/ jour/);
  assert.match(result,/13,4 % \/ jour/);
  assert.match(result,/Confiance moyenne/);
  assert.doesNotMatch(result,/ open>/);
  assert.match(forecastLabel(item,false,true),/ open>/);
  assert.doesNotMatch(forecastLabel(item,true),/Rythme actuel|Confiance/);
  item.forecast.exhaustsAt='2026-12-30T12:00:00Z';
  assert.match(forecastLabel(item),/Épuisement prévisionnel/);
  const today=todayCard({status:'connected',secondary:item});
  assert.match(today,/9,3 %/);
  assert.match(today,/Recharge le/);
  assert.match(today,/Épuisement prévisionnel le/);
  assert.doesNotMatch(todayCard({status:'network',secondary:item},'Hors ligne'),/Épuisement prévisionnel|Budget restant/);
  assert.match(forecastLabel({...item,remaining:0}),/Quota épuisé/);
  assert.match(forecastLabel({remaining:90}),/En attente/);
});

test('active chart periods always keep their prices, including small amounts and unknown rates', () => {
  for (const price of ['0,01 $', '0,00 $', '1 234,56 $*', 'N/D']) {
    assert.equal(barAnnotation(true, 1, price), price);
  }
  assert.equal(barAnnotation(true, 0, '0,00 $'), '');
  assert.equal(barAnnotation(false, 150, '0,01 $'), '150');
});

test('quota pace compares percentage points and fits all valid observations in this cycle', t => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const at = minutes => new Date(Date.UTC(2026, 5, 1, 0, minutes)).toISOString();
  const sample = (minutes, remaining) => ({ status:'connected', fetchedAt:at(minutes),
    primary:{remaining, seconds:18000, resetsAt:at(300)} });
  const early = forecastLimits(db, sample(6, 99)).primary;
  assert.equal(early.forecast, undefined);
  assert.equal(early.pace.delta, -1);
  assert.match(paceLabel(early), /1 % du quota de retard/);
  for (const [time, remaining] of [[15,95],[30,95],[45,94]]) recordLimitsHistory(db, sample(time,remaining));
  const item = forecastLimits(db, sample(60,70)).primary;
  assert.deepEqual(item.pace, {used:30, elapsed:20, delta:10});
  assert.equal(paceLabel(item,true),'10 % d’avance');
  assert.equal(item.forecast.samples, 4);
  assert.ok(Math.abs(item.forecast.hourly - 30.4) < 1e-8);
  assert.ok(item.forecast.exhaustsAt);
  assert.equal(forecastLimits(db,sample(300,70)).primary.pace,undefined);
  assert.equal(forecastLimits(db,sample(60,99)).primary.forecast,undefined);
});

test('quota bars mark excess use in red, reserve in green and leave stale readings neutral', () => {
  const bar = remaining => quotaTrack({remaining,pace:{elapsed:40,delta:60-remaining}}, true);
  assert.match(bar(45), /gap-fill over" style="width:15%/);
  assert.match(bar(75), /gap-fill under" style="width:15%/);
  assert.match(bar(60), /gap-fill under" style="width:0%/);
  assert.doesNotMatch(quotaTrack({remaining:30,pace:{elapsed:40}},false), /gap-fill/);
});

test('three categories include Codex reasoning once and preserve OpenCode output costs', () => {
  const codex = {input:100, cached:75, codex_cached:75, output:20, reasoning:15, codex_reasoning:15, output_api_cost:2};
  assert.deepEqual(tokenParts(codex).map(part => part[2]), [25,75,20]);
  const mixed = tokenParts({...codex, input:110, cached:78, output:24, reasoning:17, reasoning_api_cost:0.5});
  assert.deepEqual(mixed.map(part => part[2]), [35,78,26]);
  assert.equal(mixed[2][4], 2.5);
});

test('current Codex project roots update archived sessions, filters and calendar months without rewriting rows', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashboard-roots-'));
  const original = {...process.env};
  Object.assign(process.env, { AI_USAGE_TRAY:'1', AI_USAGE_DATA_DIR:dir, AI_USAGE_LEGACY_DATA_DIR:dir, CODEX_HOME:dir });
  const db = openDatabase(path.join(dir,'usage.sqlite'));
  const state = new DatabaseSync(path.join(dir,'state_8.sqlite'));
  state.exec(`
    CREATE TABLE threads (id TEXT PRIMARY KEY, cwd TEXT, attached_thread_parent_id TEXT, project_id TEXT);
    CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT);
    CREATE TABLE project_roots (project_id TEXT, path TEXT);
    INSERT INTO projects VALUES ('p','Studio');
    INSERT INTO project_roots VALUES ('p','D:/new');
    INSERT INTO threads VALUES ('a','D:/new',NULL,NULL), ('b','D:/old','a',NULL), ('c','D:/tmp',NULL,'p');
  `);
  const common = {platform:'codex', project:'D:/old', model:'test', agent:'Codex',input:12,total:12,modelCalls:1};
  importSessions(db,['a~thread','b','c','unmapped'].map((id,i)=>({
    ...common,id,sourcePath:id,startedAt:['2024-02-01T10:00:00Z','2024-02-29T10:00:00Z','2024-02-29T23:00:00Z','2024-02-02T10:00:00Z'][i]
  })));
  const api = await import('../src/server.js?projectHistory');
  await api.startServer({port:0});
  t.after(async () => {
    await api.stopServer();
    db.close();
    state.close();
    for (const key of ['AI_USAGE_TRAY','AI_USAGE_DATA_DIR','AI_USAGE_LEGACY_DATA_DIR','CODEX_HOME']) {
      if (original[key] == null) delete process.env[key];
      else process.env[key] = original[key];
    }
    fs.rmSync(dir,{recursive:true,force:true});
  });
  const read = (project='', activityTo='2024-02-29') => api.data(new URLSearchParams({
    from:'2024-02-01', to:'2024-03-01', project, conversations:'1',
    activityPeriod:'month', activityFrom:'2024-02-01', activityTo
  }));
  const result = read('Studio');
  assert.equal(result.summary.total,36);
  assert.equal(result.projects[0].label,'Studio');
  assert.equal(result.projects[0].total,36);
  assert.ok(result.conversations.every(row=>row.project==='Studio'));
  assert.equal(result.activity.length,168);
  assert.equal(result.activity.reduce((n,cell)=>n+cell.total,0),24);
  assert.equal(read('old').summary.total,12);
  assert.throws(()=>read('', '2024-02-28'),/Mois invalide/);
  assert.throws(()=>read('', '2024-03-31'),/Mois invalide/);
  state.exec("UPDATE projects SET name='Atelier'");
  assert.equal(read('Atelier').summary.total,36);
  assert.equal(read().summary.total,48);
  assert.equal(db.prepare("SELECT count(*) n FROM sessions WHERE project='D:/old'").get().n,4);
});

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
