// Une seule source de quotas pour tous les écrans, même sans fenêtre WebView2.
import { availableQuota, quotaWarnings, stripContent } from '../public/dashboard.js';

export function desktopMonitor(read, send) {
  let prefs = {}, previous, last, pending;
  const alerts = {};
  const enabled = () => prefs.strip || prefs.monitor || prefs.visible;
  function accept(limits) {
    if (!enabled() || last === limits) return;
    last = limits;
    const valid = limits.status === 'connected';
    const which = availableQuota(limits, 1);
    const item = which ? limits.secondary : limits.primary;
    const note = {
      not_connected: 'Connecte ton compte dans Codex', auth_expired: 'Session expirée',
      not_applicable: 'Quota indisponible', network: 'Hors ligne', rate_limited: 'Requête limitée',
    }[limits.status] || 'Service indisponible';
    const content = stripContent(item, which, valid, note);
    const messages = prefs.monitor || prefs.visible
      ? quotaWarnings(previous, limits, prefs, alerts) : [];
    if (valid) previous = limits;
    send({ ...content, alert:messages.join(' · ') });
  }
  async function tick() {
    if (!enabled()) return;
    // Le cache du serveur gère les changements de cycle et les tentatives après échec.
    await (pending ??= read(false).then(accept, () => accept({status:'network'}))
      .finally(() => { pending = null; }));
  }
  function configure(value) {
    prefs = value;
    if (!enabled()) { previous = last = undefined; return; }
    return tick();
  }
  return { accept, tick, configure };
}
