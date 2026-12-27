import test from 'node:test';
import assert from 'node:assert/strict';
import { quotaPlan } from '../src/quota-plan.js';
import { quotaWarnings } from '../public/dashboard.js';
import { openDatabase, forecastLimits } from '../src/collector.js';

const hour = 3600000;
const iso = t => new Date(t).toISOString();
const now = Date.parse('2026-12-27T11:00:00Z');

test('Paris noon, remaining allowance is weighted until local midnight and bounded by recharge', () => {
  const item = {remaining:60, resetsAt:iso(now+36*hour)};
  const result = quotaPlan([{t:now-hour, remaining:65,reset:item.resetsAt}],item,now);
  assert.equal(result.daily,65*13/37);
  assert.equal(result.budget,result.daily-5);
  assert.equal(result.usedToday,5);
  assert.equal(result.learned,false);
  assert.equal(quotaPlan([],{...item,resetsAt:iso(now+hour)},now).budget,60);
});

test('Paris spring clock change uses a 23-hour day', () => {
  const start = Date.parse('2026-03-28T23:00:00Z');
  assert.equal(quotaPlan([],{remaining:47,resetsAt:iso(start+47*hour)},start).budget,23);
});

test('cycles are separated by plan and reset, sparse histories keep linear projection', () => {
  const db = openDatabase(':memory:');
  try {
    const insert = db.prepare('INSERT INTO limits_history(taken_at,plan,secondary_remaining,secondary_reset) VALUES (?,?,?,?)');
    insert.run(iso(now-50*hour),'plus',33,iso(now-49*hour));
    insert.run(iso(now-48*hour),'pro',11,iso(now-47*hour));
    const {secondary} = forecastLimits(db,{status:'connected',fetchedAt:iso(now),plan:'plus',
      secondary:{remaining:40,seconds:604800,resetsAt:iso(now+120*hour)}});
    assert.deepEqual(secondary.plan.cycles.map(c=>c.remaining),[33]);
    assert.equal(secondary.forecast.confidence,'faible');
    assert.equal(secondary.plan.learned,false);
  } finally {db.close();}
});

test('observed weekday and weekend slots shape the projection without extrapolating across gaps', () => {
  const item = {remaining:55,resetsAt:iso(now+36*hour),forecast:{hourly:0.5}};
  const rows = [];
  for(let day=1;day<=14;day++) {
    const start=now-day*24*hour, reset=iso(start+10*hour);
    const weekend=[0,6].includes(new Date(start).getUTCDay());
    for(let i=0;i<9;i++) rows.push({t:start+i*hour,reset,remaining:100-i*(weekend?0:1)});
  }
  const plan=quotaPlan(rows,item,now);
  assert.equal(plan.learned,true);
  assert.equal(plan.forecast.personalized,true);
  assert.ok(plan.budget < 55/3);
  assert.equal(plan.cycles.length,4);
  assert.equal(quotaPlan(rows.filter((_,i)=>i%9===0),item,now).learned,false);
});

test('no risk notification on weak evidence, plan change or marginal crossing', () => {
  const snapshot=(confidence,lead)=>({status:'connected',plan:'pro',secondary:{seconds:604800,remaining:30,
    resetsAt:iso(now+24*hour),forecast:{confidence,exhaustsAt:iso(now+(24-lead)*hour)}}});
  const prior=snapshot('faible',5), prefs={predict:true};
  assert.deepEqual(quotaWarnings(prior,snapshot('faible',5),prefs),[]);
  assert.deepEqual(quotaWarnings(prior,snapshot('élevée',0.3),prefs),[]);
  const risk=snapshot('moyenne',4);
  assert.equal(quotaWarnings(prior,risk,prefs).length,1);
  assert.deepEqual(quotaWarnings(risk,risk,prefs),[]);
  assert.deepEqual(quotaWarnings({...prior,plan:'plus'},risk,prefs),[]);
});
