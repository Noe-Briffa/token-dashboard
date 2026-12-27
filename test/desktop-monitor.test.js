import test from 'node:test';
import assert from 'node:assert/strict';
import { desktopMonitor } from '../src/desktop-monitor.js';

const sample = remaining => ({
  status:'connected', plan:'pro',
  secondary:{ remaining, pace:{elapsed:30,delta:70-remaining}, resetsAt:'2026-12-31T12:30:00Z',
    forecast:{exhaustsAt:'2026-12-29T11:30:00Z'} },
});

test('one quota frame for all native strips, even while the dashboard is closed', async () => {
  const frames = [];
  let calls = 0;
  let latest = sample(48);
  const monitor = desktopMonitor(async () => {calls++;return latest;}, f => frames.push(f));
  await monitor.configure({});
  assert.equal(calls,0);
  await Promise.all([monitor.configure({strip:true}),monitor.tick()]);
  assert.equal(calls,1);
  assert.equal(frames[0].title,'7 j · 48 % restants');
  assert.match(frames[0].short,/Fin prévue/);
  assert.match(frames[0].reset,/Recharge/);
  assert.equal(frames[0].target,70);
  await monitor.configure({strip:true,visible:true,alerts:true});
  assert.equal(frames.length,1);
  latest = sample(18);
  monitor.accept(latest);
  await monitor.tick();
  assert.equal(frames.length,2);
  assert.match(frames[1].alert,/18 % restants/);
  await monitor.configure({});
  monitor.accept(sample(0));
  assert.equal(frames.length,2);
});

test('standalone monitoring recovers from missing quotas and falls back to the available window', async () => {
  const frames = [];
  let offline = true;
  const monitor = desktopMonitor(async () => {
    if (offline) throw Error('offline');
    return {status:'connected',primary:{remaining:62}};
  }, f => frames.push(f));
  await monitor.configure({monitor:true});
  assert.equal(frames[0].short,'Hors ligne');
  offline = false;
  await monitor.tick();
  assert.match(frames[1].title,/5 h · 62/);
  assert.equal(frames[1].target,62);
  assert.equal(frames[1].alert,'');
});
