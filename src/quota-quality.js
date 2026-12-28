const hour = 3600000;
const day = 24 * hour;

// Les lignes Codex regroupent des appels. Les deux bornes sont observées,
// mais une ligne qui traverse tout l'intervalle ne prouve pas une activité dedans.
export function cycleActivity(db, cycles, incomplete=false) {
  const activity=db.prepare(`SELECT started_at, ended_at FROM sessions
    WHERE platform='codex' AND (model_calls>0 OR total_tokens>0)`);
  const result=cycles.map(c=>({...c,activity:'unknown'}));
  if (!cycles.length) return result;
  const uncertain=new Set();
  let first, lastSeen;
  for (const {started_at:start,ended_at:end} of activity.iterate()) {
    if (!start || !end || end<start) { incomplete=true; continue; }
    if (!first || start<first) first=start;
    if (!lastSeen || end>lastSeen) lastSeen=end;
    for (const c of result) {
      if (end<=c.last || start>=c.end || c.activity==='active') continue;
      if (start>c.last || end<c.end) c.activity='active';
      else uncertain.add(c);
    }
  }
  for (const c of result) {
    if (!incomplete && first<=c.last && lastSeen>=c.end && !uncertain.has(c) && c.activity!=='active') {
      c.activity='idle';
    }
  }
  return result;
}

export function historyStart(now) {
  const cutoff = new Date(now);
  const month = cutoff.getUTCMonth();
  cutoff.setUTCFullYear(cutoff.getUTCFullYear()-1);
  if (cutoff.getUTCMonth() !== month) cutoff.setUTCDate(0);
  return cutoff.toISOString();
}

function median(values) {
  const sorted = [...values].sort((a,b) => a-b);
  const middle = Math.floor(sorted.length / 2);
  return (sorted[middle] + sorted[sorted.length - 1 - middle]) / 2;
}

// Les prévisions sont archivées au moment du relevé. Ne jamais les recalculer
// avec des données futures. Un seul contrôle par tranche de 24 h, sans chevauchement.
export function evaluateForecasts(points) {
  let index = 0, next = -Infinity, error = 0, last;
  const ratios = [];
  let count = 0;
  for (const point of points) {
    if (point.t < next || !Number.isFinite(point.predicted) || !point.reset) continue;
    const target = point.t + day;
    while (index < points.length && points[index].t < target) index++;
    const observation = points[index];
    if (!observation || observation.t-target > hour/4 || observation.reset !== point.reset ||
        observation.t >= Date.parse(point.reset) || observation.remaining > point.remaining) continue;
    next = observation.t;
    last = { at:observation.t, predicted:point.predicted, observed:observation.remaining };
    error += Math.abs(last.predicted-last.observed);
    count++;
    // Écarter les valeurs saturées. La correction est mesurée par rapport au
    // modèle brut pour ne pas additionner les corrections au fil des jours.
    if (point.raw >= 1 && point.raw < point.remaining && last.observed > 0) {
      ratios.push((point.remaining-last.observed) / point.raw);
    }
  }
  const factor = ratios.length < 4 ? 1 : Math.max(0.75, Math.min(1.25, (1+median(ratios))/2));
  return {count, last, error:count ? error/count : null, factor};
}

// Une heure de consommation récente est comparée aux heures actives précédentes.
// Ne pas interpréter une déconnexion, une recharge ou une pause comme une dépense.
export function consumptionSignal(points) {
  const end = points.at(-1);
  if (!end) return {};
  let start = end, idle = 0, flat = true;
  for (let i=points.length-2; i>=0; i--) {
    const a=points[i], b=points[i+1];
    if (a.reset !== end.reset || b.t-a.t>hour/2 || a.remaining<b.remaining) break;
    if (a.remaining !== end.remaining) flat=false;
    if (flat) idle=(end.t-a.t)/hour;
    if (end.t-a.t<=hour) start=a;
    if (!flat && end.t-a.t>=hour) break;
  }
  const active = [], dates = new Set();
  let anchor;
  for (const p of points) {
    if (p.t>end.t-hour) break;
    if (!anchor || p.reset!==anchor.reset || p.t-anchor.t>hour*1.25 || p.remaining>anchor.remaining) {
      anchor=p;
      continue;
    }
    const dt=(p.t-anchor.t)/hour;
    if (dt<0.75) continue;
    if (anchor.remaining>p.remaining) {
      active.push((anchor.remaining-p.remaining)/dt);
      dates.add(Math.floor(p.t/day));
    }
    anchor=p;
  }
  const result={idle:idle>=3 ? Math.floor(idle) : 0};
  if (dates.size<4 || active.length<12) return result;
  result.typical=median(active);
  const minutes=Math.round((end.t-start.t)/60000), spent=start.remaining-end.remaining;
  if (minutes>=30 && spent>=3) {
    const ratio=spent*60/minutes/result.typical;
    if (ratio>=3) result.spike={minutes,spent,ratio};
  }
  return result;
}
