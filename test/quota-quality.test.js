import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase, recordLimitsHistory, forecastLimits } from '../src/collector.js';
import { quotaPlan } from '../src/quota-plan.js';
import { historyStart, consumptionSignal, evaluateForecasts } from '../src/quota-quality.js';
import { quotaBuckets, quotaWarnings } from '../public/dashboard.js';

const hour=3600000, day=24*hour, now=Date.parse('2026-12-27T11:00:00Z');
const iso=t=>new Date(t).toISOString();
const reset=iso(now+3*day);

test('one calendar year, including leap day, is retained and displayed', t=>{
  assert.equal(historyStart('2024-02-29T10:00:00Z'),'2023-02-28T10:00:00.000Z');
  const end=Date.parse('2024-03-01T10:00:00Z');
  const db=openDatabase(':memory:');
  t.after(()=>db.close());
  for(const time of [end-366*day-hour,end-366*day,end]) {
    recordLimitsHistory(db,{status:'connected',secondary:{remaining:45}},time);
  }
  const points=db.prepare('SELECT taken_at t, secondary_remaining s FROM limits_history ORDER BY t').all();
  assert.equal(points.length,2);
  assert.equal(quotaBuckets(points,'s',end,365,60)[0].value,45);
});

test('recorded 24 h forecast is immutable and only evaluated against a saved observation', t=>{
  const db=openDatabase(':memory:');
  t.after(()=>db.close());
  const sample=(when,remaining)=>forecastLimits(db,{status:'connected',plan:'plus',fetchedAt:iso(when),
    secondary:{remaining,seconds:604800,resetsAt:reset}});
  const first=sample(now,80);
  assert.equal(first.secondary.plan.predicted24,75);
  assert.equal(first.secondary.plan.quality.error,null);
  assert.equal(recordLimitsHistory(db,first),1);
  assert.equal(recordLimitsHistory(db,sample(now+60000,79)),0);
  assert.equal(sample(now+day,72).secondary.plan.quality.count,0);
  recordLimitsHistory(db,sample(now+day,72));
  const result=sample(now+day+hour,71).secondary.plan.quality;
  assert.equal(result.count,1);
  assert.equal(result.error,3);
  assert.deepEqual(result.last,{at:now+day,predicted:75,observed:72});
  assert.equal(result.factor,1);
  assert.equal(sample(now+2*day,61).secondary.plan.predicted24,undefined);
});

test('no hindsight, overlaps, refunds, missed observations or cross-cycle comparisons', ()=>{
  const p={t:now,remaining:72,reset,predicted:60,raw:12};
  const real={t:now+day,remaining:59,reset};
  for (const change of [{remaining:73},{t:real.t+hour/4+1},{reset:iso(now+7*day)}]) {
    assert.equal(evaluateForecasts([p,{...real,...change}]).count,0);
  }
  assert.equal(evaluateForecasts([{...p,predicted:null},real]).count,0);
  assert.equal(evaluateForecasts([p,{...p,t:now+hour},real,{...real,t:real.t+hour}]).count,1);
});

test('correction uses four independent non-saturated observations and stays within 25 percent', ()=>{
  const rows=(spent,count)=>Array.from({length:count},(_,i)=>{
    const t=now-(count-i)*day*2, reset=iso(t+1.5*day);
    return [{t,reset,predicted:70,remaining:80,raw:10},{t:t+day,reset,remaining:80-spent}];
  }).flat();
  assert.equal(evaluateForecasts(rows(30,3)).factor,1);
  assert.equal(evaluateForecasts(rows(30,4)).factor,1.25);
  assert.equal(evaluateForecasts(rows(2,4)).factor,0.75);
  assert.equal(evaluateForecasts(rows(80,4)).factor,1);
  const item={resetsAt:reset,remaining:70,forecast:{hourly:0.5}};
  const plan=quotaPlan(rows(30,4),item,now);
  assert.equal(plan.raw24,12);
  assert.equal(plan.predicted24,55);
  assert.equal(plan.forecast.atReset,25);
});

test('an intact idle period is distinct from missing readings or a recharge', ()=>{
  const stable=Array.from({length:13},(_,i)=>({t:now+(i-12)*hour/4,reset,remaining:60}));
  assert.equal(consumptionSignal(stable).idle,3);
  assert.equal(consumptionSignal([stable[0],stable.at(-1)]).idle,0);
  assert.equal(consumptionSignal([...stable,{t:now+hour/4,reset:iso(now+day),remaining:60}]).idle,0);
  const plan=quotaPlan(stable.slice(0,-1),{resetsAt:reset,remaining:60,forecast:{hourly:0.3,confidence:'élevée'}},now);
  assert.equal(plan.forecast.confidence,'faible');
});

function activeHistory(n) {
  return Array.from({length:n},(_,i)=>{
    const start=now-(n-i)*day-6*hour;
    return Array.from({length:7},(_,h)=>({t:start+h*hour,reset:iso(start+day),remaining:95-h}));
  }).flat();
}

test('spikes require four observed days, a recent drop and a continuous observation window', ()=>{
  const recent=[0,1,2,3,4].map(i=>({t:now+(i-4)*hour/4,reset,remaining:70-i}));
  assert.deepEqual(consumptionSignal([...activeHistory(4),...recent]).spike,{spent:4,ratio:4,minutes:60});
  assert.equal(consumptionSignal([...activeHistory(3),...recent]).spike,undefined);
  assert.equal(consumptionSignal([...activeHistory(4),recent[0],recent[4]]).spike,undefined);
});

test('sustained unusual day lowers confidence even without a spike in the last hour', ()=>{
  const rows=activeHistory(9);
  for(let i=0;i<6;i++) rows.push({t:now+(i-6)*hour,reset,remaining:90-3*i});
  const plan=quotaPlan(rows,{resetsAt:reset,remaining:72,forecast:{hourly:3,confidence:'élevée'}},now);
  assert.equal(plan.signal.spike,undefined);
  assert.equal(plan.signal.unusualDay.spent,18);
  assert.equal(plan.forecast.confidence,'faible');
});

test('opt-in anomaly notifications fire once per spike with a three-hour cooldown', ()=>{
  const snapshot=spike=>({status:'connected',plan:'plus',secondary:{remaining:40,resetsAt:reset,
    plan:{signal:{spike}}}});
  const before=snapshot(), after=snapshot({minutes:45,spent:4});
  const state={}, prefs={anomalies:true};
  assert.deepEqual(quotaWarnings(before,after,{},state,now),[]);
  assert.equal(quotaWarnings(before,after,prefs,state,now).length,1);
  assert.deepEqual(quotaWarnings(before,after,prefs,state,now+hour),[]);
  assert.deepEqual(quotaWarnings(after,after,prefs,state,now+4*hour),[]);
  assert.equal(quotaWarnings(before,after,prefs,state,now+4*hour).length,1);
});

test('unused allowance stays available until midnight, then redistributes once', ()=>{
  const start=Date.parse('2026-12-26T23:00:00Z');
  const end=iso(start+3*day);
  const rows=[{t:start,remaining:60,reset:end}];
  const budget=(when,remaining)=>quotaPlan(rows,{remaining,resetsAt:end},when).budget;
  assert.equal(budget(start+8*hour,60),20);
  assert.equal(budget(start+18*hour,50),10);
  assert.equal(budget(start+day,50),25);
  assert.equal(budget(start+18*hour,35),0);
  assert.equal(budget(start+day,35),17.5);
});
