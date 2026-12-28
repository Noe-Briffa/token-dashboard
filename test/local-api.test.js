import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

test('local dashboard isolates requests and serves the lightweight home view', async t => {
  const dir = mkdtempSync(join(tmpdir(),'dashboard-local-'));
  process.env.AI_USAGE_TRAY='1';
  process.env.AI_USAGE_DATA_DIR=process.env.AI_USAGE_LEGACY_DATA_DIR=process.env.CODEX_HOME=dir;
  const {startServer,stopServer}=await import('../src/server.js');
  const {url}=await startServer({port:0});
  t.after(async()=>{ await stopServer(); rmSync(dir,{recursive:true,force:true}); });
  const strip = await fetch(url+'/strip.html');
  assert.equal(strip.status,200);
  const html = await strip.text();
  assert.match(html,/<script type="module" src="\/dashboard\.js"><\/script>/);
  assert.doesNotMatch(html,/<script(?![^>]*\bsrc=)/);
  assert.doesNotMatch(html,/app\.js|activity-view|settings-view/);
  const result=await fetch(url+'/api/today');
  assert.equal(result.status,200);
  assert.equal(result.headers.get('cross-origin-resource-policy'),'same-origin');
  const stats=await result.json();
  assert.equal(stats.sessions,0);
  assert.equal(stats.tokens,0);
  assert.equal(stats.workedSeconds,0);
  assert.equal((await fetch(url+'/api/today',{headers:{'Sec-Fetch-Site':'cross-site'}})).status,403);
  assert.equal((await fetch(url+'/api/today',{method:'PUT'})).status,405);
  assert.equal((await fetch(url+'/api/update',{method:'POST'})).status,403);
  const save = n => fetch(url+'/api/settings',{method:'POST',body:JSON.stringify({monthly_usd:n})});
  assert.equal((await save(-1)).status,400);
  assert.equal((await save(20)).status,200);
  const {summary}=await (await fetch(url+'/api/data?period=7&to=2026-03-30')).json();
  assert.equal(summary.monthly,'20');
  assert.equal(summary.previous.from,'2026-03-17');
  assert.equal(summary.previous.to,'2026-03-23');

  const db=new DatabaseSync(join(dir,'usage.sqlite'));
  try {
    const insert=db.prepare('INSERT INTO limits_history (taken_at,plan,secondary_reset,secondary_remaining) VALUES (?,?,?,?)');
    const midnight=new Date();
    midnight.setUTCHours(0,0,0,0);
    const date=(days,hours=0)=>new Date(midnight.getTime()-days*86400000+hours*3600000).toISOString();
    insert.run(date(400),'plus',date(399),17);
    insert.run(date(200),'pro',date(199),22);
    insert.run(date(100,1),'plus',date(99),60);
    insert.run(date(100,4),'plus',date(99),45);
    insert.run(date(3,1),'plus',date(-1),90);
    insert.run(date(3,2),'plus',date(-1),85);
    const history=async days=>(await fetch(url+'/api/limits/history?days='+days)).json();
    assert.deepEqual((await history(30)).points.map(p=>p.s),[90,85]);
    assert.deepEqual((await history(90)).points.map(p=>p.s),[85]);
    const yearly=await history(365);
    assert.deepEqual(yearly.points.map(p=>p.s),[45,85]);
    assert.deepEqual(yearly.cycles,[{end:date(99),last:date(100,4),remaining:45,activity:'unknown'}]);
  } finally {db.close();}
});
