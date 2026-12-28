import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, appendFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zstdCompressSync } from 'node:zlib';
import { openDatabase, planPeriods, recordLimitsHistory } from '../src/collector.js';
import { importQuotas, quotaEvent } from '../src/quota-import.js';
import { quotaBuckets, chart } from '../public/dashboard.js';

const now=Date.parse('2026-12-28T15:00:00Z');
const iso=t=>new Date(t).toISOString();
function event(t,used,plan='test') {
  return JSON.stringify({timestamp:iso(t),type:'event_msg',payload:{type:'token_count',
    rate_limits:{plan_type:plan,limit_id:'codex',primary:{window_minutes:10080,used_percent:used,resets_at:now/1000+3600}}}});
}
function fixture(t) {
  const root=mkdtempSync(join(tmpdir(),'td-quota-'));
  const db=openDatabase(':memory:');
  t.after(()=>{db.close();rmSync(root,{recursive:true,force:true});});
  return {root,db};
}
test('plain and compressed logs merge by time and plan, preserve live samples and resume partial lines',async t=>{
  const {root,db}=fixture(t);
  const a=now-3600000, b=now-1800000;
  const file=join(root,'active.jsonl');
  const next=event(b,40);
  writeFileSync(file,'x'.repeat(300000)+'\n'+event(a,10)+'\n'+next.slice(0,40));
  writeFileSync(join(root,'archive.jsonl.zst'),zstdCompressSync(Buffer.from(event(a+1000,20)+'\n'+event(a,12,'other'))));
  const read=()=>db.prepare("SELECT secondary_remaining FROM quota_samples WHERE plan='test' ORDER BY taken_at").all().map(p=>p.secondary_remaining);
  const first=await importQuotas(db,root,now);
  assert.equal(first.read,2);
  assert.deepEqual(read(),[80]);
  assert.equal((await importQuotas(db,root,now)).bytes,0);
  appendFileSync(file,next.slice(40)+'\n');
  const delta=await importQuotas(db,root,now);
  assert.equal(delta.read,1);
  assert.equal(delta.bytes,next.length+1);
  assert.deepEqual(read(),[80,60]);
  recordLimitsHistory(db,{status:'connected',plan:'test',fetchedAt:iso(b),secondary:{remaining:61,resetsAt:iso(now+3600000),plan:{predicted24:10}}});
  assert.deepEqual(read(),[80,61]);
  assert.equal(db.prepare('SELECT predicted_24h FROM limits_history').get().predicted_24h,10);
  writeFileSync(join(root,'broken.jsonl.zst'),'not compressed');
  assert.equal((await importQuotas(db,root,now)).errors,1);
  assert.deepEqual(read(),[80,61]);
});
test('unknown, future, unrelated and expired readings never become quota observations',()=>{
  for(const raw of [event(now,null),event(now,101),event(now+1,2),event(now-100000,5),
    event(now,10).replace('codex','other'),event(now,10).replace('10080','1234'),'{']) {
    assert.equal(quotaEvent(raw,now-90000,now),undefined);
  }
  assert.equal(quotaEvent(event(now,100),now-90000,now)[4],0);
});
test('remote plan periods remain separate and retain incomplete coverage',async t=>{
  const {root}=fixture(t);
  const file=join(root,'fixture.json');
  writeFileSync(file,JSON.stringify({auth_mode:'chatgpt',tokens:{access_token:'test'}}));
  const p={plan_type:'test',window_minutes:10080,starts_at:iso(now-10000),ends_at:iso(now),used_basis_points:1550};
  const rows=await planPeriods('test',file,async(url,opts)=>{
    assert.match(url,/plan_limit_history\?days=7$/);
    assert.equal(opts.redirect,'error');
    return Response.json({coverage_complete:false,periods:[p,{...p,plan_type:'other'},{...p,used_basis_points:null}]});
  });
  assert.equal(rows.length,1);
  assert.ok(rows[0].partial&&rows[0].approximate);
  assert.equal(rows[0].used,15.5);
  assert.deepEqual(await planPeriods('test',file,async()=>new Response(null,{status:404})),[]);
});
test('renewal requires an increase and a new deadline, gaps stay visible',()=>{
  const end=Date.now();
  const data=[10,11,80].map((s,i)=>({s,t:iso(end-(3-i)*3600000),sr:iso(end+(i===2?3600000:i*1000))}));
  const bars=quotaBuckets(data,'s',end,1,24);
  assert.equal(bars.filter(b=>b.renewal).length,1);
  assert.equal(bars.filter(b=>b.value===null).length,21);
  const html=chart(data,{},1,1,false,false,{importedAt:end});
  assert.match(html,/80 %/);
  assert.match(html,/Synchronisé/);
  assert.match(html,/Nouvelle période/);
});
