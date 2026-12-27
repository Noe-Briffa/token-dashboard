import test from 'node:test';
import assert from 'node:assert/strict';
import { createDashboard } from '../public/dashboard.js';

test('a standalone strip needs no analysis controls and keeps both dates and preferences', async t => {
  const compact = { contains: () => false };
  const root = { dataset: {}, classList: { toggle() {} } };
  const actions = [];
  const window = {
    tdNative: true, tdStrip: true, addEventListener() {},
    __TAURI_INTERNALS__: { async invoke(_, {action}) {
      actions.push(action);
      return { mode: 'strip', prefs: { theme: 'dark', accent: 'orange' } };
    } },
  };
  const document = {
    documentElement: root, body: { dataset: {} }, addEventListener() {},
    querySelector: selector => selector === '#compact' ? compact : null,
  };
  const requests = [];
  const fetch = async path => {
    requests.push(path);
    return { ok:true, json:async () => ({ status:'connected', secondary:{
      remaining:48, pace:{elapsed:30,delta:22}, resetsAt:'2026-12-31T12:30:00Z',
      forecast:{exhaustsAt:'2026-12-29T11:30:00Z'}
    } }) };
  };
  const originalFetch = globalThis.fetch;
  Object.assign(globalThis, { document, window, fetch });
  t.after(() => {
    delete globalThis.window;
    delete globalThis.document;
    globalThis.fetch = originalFetch;
  });
  t.mock.method(globalThis, 'setInterval', () => 1);
  await createDashboard({onTheme: theme => {root.theme = theme;}}).start();
  await new Promise(resolve => setImmediate(resolve));
  assert.match(compact.innerHTML, /48 % restants/);
  assert.match(compact.innerHTML, /Fin prévue/);
  assert.match(compact.innerHTML, /Recharge/);
  assert.equal(root.dataset.accent, 'orange');
  window.tdStyle('light','violet',true);
  assert.equal(root.theme, 'light');
  assert.equal(root.dataset.accent, 'violet');
  assert.match(compact.innerHTML, /q-row minimal/);
  window.tdShow('hidden');
  assert.equal(compact.hidden, true);
  window.tdShow('strip');
  assert.equal(compact.hidden, false);
  assert.deepEqual(requests, ['/api/limits']);
  assert.deepEqual(actions, ['ready']);
});
