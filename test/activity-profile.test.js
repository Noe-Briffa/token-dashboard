import test from 'node:test';
import assert from 'node:assert/strict';
import {openDatabase,forecastLimits} from '../src/collector.js';
import {activityProfile,quotaPlan,shortForecast} from '../src/quota-plan.js';
import {forecastLabel} from '../public/dashboard.js';

const hour=3600000, day=24*hour, iso=t=>new Date(t).toISOString();
// Lundi à 23 h à Paris. Les jours de l'échantillon sont tous en heure d'hiver.
const now=Date.parse('2026-12-28T22:00:00Z');

function history(t, count=21, active=(h,weekend)=>h>=(weekend?12:8) && h<22) {
  const db=openDatabase(':memory:');
  t.after(()=>db.close());
  const insert=db.prepare(`INSERT INTO sessions(id,agent,platform,source_path,started_at,updated_at,model_calls)
    VALUES (?, 'desktop', ?, ?, ?, ?, ?)`);
  let i=0;
  function add(time, platform='codex', calls=3) {
    const id=String(++i);
    insert.run(id,platform,id,iso(time),iso(time),calls);
  }
  for (let d=1;d<=count;d++) {
    const midnight=now-d*day-23*hour;
    const weekend=[0,6].includes(new Date(midnight+12*hour).getUTCDay());
    for (let h=0;h<24;h++) if (active(h,weekend)) add(midnight+h*hour);
  }
  return {db,add};
}

const weekly = {remaining:4,resetsAt:iso(now+3*day),forecast:{hourly:1,hours:24,confidence:'moyenne'}};

test('Codex activity alone moves weekly exhaustion past a recurring quiet night', t=>{
  const {db}=history(t);
  const profile=activityProfile(db,now);
  const {forecast,raw24,budget}=quotaPlan([],weekly,now,profile);
  assert.equal(forecast.personalized,true);
  assert.equal(forecast.schedule.days,21);
  assert.deepEqual(forecast.schedule.weekday,[22,8]);
  assert.deepEqual(forecast.schedule.weekend,[22,12]);
  assert.ok(Date.parse(forecast.exhaustsAt)>now+9*hour);
  assert.ok(Date.parse(forecast.exhaustsAt)<now+13*hour);
  assert.ok(raw24>22 && raw24<26);
  assert.ok(budget>0 && budget<0.05);
  const html=forecastLabel({...weekly,forecast,seconds:604800});
  assert.match(html,/21 jours d’activité/);
  assert.match(html,/22 h à 8 h/);
  assert.match(html,/22 h à 12 h/);
});

test('the 5 h and 7 day windows share local habits, with a near-term override', t=>{
  const {db}=history(t);
  const limits=forecastLimits(db,{status:'connected',plan:'test',fetchedAt:iso(now),
    primary:{remaining:40,seconds:18000,resetsAt:iso(now+3*hour)},
    secondary:{remaining:4,seconds:604800,resetsAt:iso(now+3*day)}});
  assert.deepEqual(limits.primary.forecast.schedule,limits.secondary.forecast.schedule);
  assert.equal(limits.primary.forecast.exhaustsAt,null);
  assert.ok(limits.primary.forecast.atReset>0);
  const urgent=shortForecast({remaining:1,resetsAt:iso(now+3*hour),forecast:{hourly:10,hours:1}},now,activityProfile(db,now));
  assert.equal(urgent.exhaustsAt, iso(now+6*60000));
});

test('missing days, duplicate subagents, other platforms and future rows do not create a sleep pattern',t=>{
  const {db,add}=history(t,6);
  for(let i=0;i<200;i++) {
    add(now-day-6*hour);
    add(now-(8+i%25)*day,'opencode');
    add(now-(8+i%25)*day,'codex',0);
    add(now+i*hour);
  }
  assert.equal(activityProfile(db,now),null);
  const plan=quotaPlan([],weekly,now,null);
  assert.equal(plan.learned,false);
  assert.equal(plan.forecast,undefined);
});

test('night workers retain active nights, and an outdated profile is discarded', t=>{
  const {db,add}=history(t,21,h=>h>=22 || h<7);
  const profile=activityProfile(db,now);
  assert.ok(profile.weights[2]>1);
  assert.ok(profile.weights[13]<0.1);
  for(let i=1;i<=200;i++) add(now-day-minute(i));
  function minute(i){return i%60*60000;}
  assert.deepEqual(activityProfile(db,now),profile);
  assert.equal(activityProfile(db,now+9*day),null);
});

test('a prediction landing exactly on renewal is not an early exhaustion',()=>{
  const item={remaining:3,resetsAt:iso(now+3*hour),forecast:{hourly:1,hours:1}};
  const f=shortForecast(item,now,{days:7,weights:Array(48).fill(1)});
  assert.equal(f.atReset,0);
  assert.equal(f.exhaustsAt,null);
});
