// Le profil utilise les baisses de quota mesurées, indépendamment du volume de tokens.
import { consumptionSignal, evaluateForecasts } from './quota-quality.js';

const hour = 3600000;
const clock = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', hourCycle: 'h23',
});
function slot(time) {
  const [day, h] = clock.format(time).split(' ');
  const weekend = [0,6].includes(new Date(day).getUTCDay());
  return { day, key: (weekend ? 24 : 0) + Number(h) };
}

export function quotaPlan(rows, current, now) {
  const reset = Date.parse(current.resetsAt);
  const today = slot(now).day;
  const points = rows.map(row=>({...row, t:new Date(row.t).getTime()}));
  const quality = evaluateForecasts(points);
  points.push({t:now,reset:current.resetsAt,remaining:current.remaining});
  const signal = consumptionSignal(points);
  const cycles = new Map(), days = new Set();
  const buckets = Array.from({length:48}, () => ({ hours:0, spent:0 }));
  let firstToday, previous, hours = 0, spent = 0;
  for (const point of points) {
    const t = point.t, end = Date.parse(point.reset);
    if (!Number.isFinite(t) || !(end > t) || t > now || !Number.isFinite(point.remaining)) continue;
    const {day} = slot(t);
    if (day === today && point.reset === current.resetsAt && t < now) firstToday ??= point;
    cycles.set(point.reset, { end, last:t, remaining:point.remaining });
    if (previous?.reset === point.reset) {
      const dt = (t - previous.t) / hour, delta = previous.remaining - point.remaining;
      // Les longues coupures ne permettent pas de situer la dépense dans la journée.
      if (dt > 0 && dt <= 1 && delta >= 0) {
        const bucket = buckets[slot((t + previous.t)/2).key];
        bucket.hours += dt;
        // Conserver les dépenses réelles, limiter seulement le poids des pics dans le profil.
        const contribution = signal.typical ? Math.min(delta, Math.max(1,3*signal.typical*dt)) : delta;
        bucket.spent += contribution;
        hours += dt;
        spent += contribution;
        days.add(day);
      }
    }
    previous = { ...point, t };
  }
  const learned = days.size >= 7 && hours >= 36 && spent > 0;
  const mean = spent / (hours || 1);
  // Deux heures de poids neutre évitent qu'un seul pic domine une tranche peu observée.
  const segments = [];
  const usedToday = firstToday && firstToday.remaining >= current.remaining
    ? firstToday.remaining-current.remaining : null;
  // Fixer l'enveloppe au premier relevé du jour. Le solde non utilisé est déjà
  // compris dans le relevé du lendemain, il ne faut jamais l'ajouter une seconde fois.
  let weight = 0, untilMidnight = 0, elapsedWeight = 0;
  for (let t = usedToday===null ? now : firstToday.t; t < reset; ) {
    const next = Math.min(t<now ? now : reset, (Math.floor(t / hour) + 1) * hour);
    const { day, key } = slot(t), b = buckets[key];
    const factor = learned ? Math.min(4, (b.spent / mean + 2) / (b.hours + 2)) : 1;
    const part = factor * (next - t) / hour;
    weight += part;
    if (day === today) untilMidnight += part;
    if (t<now) elapsedWeight+=part;
    else segments.push({ t, next, part });
    t = next;
  }
  const opening = current.remaining+(usedToday??0);
  const daily = weight ? opening * untilMidnight / weight : 0;
  const expected = elapsedWeight*mean;
  if (learned && signal.typical && usedToday>=5 && now-firstToday.t>=3*hour && expected>=1 && usedToday>=2*expected) {
    signal.unusualDay={spent:usedToday,expected};
  }
  const plan = {
    daily, budget:Math.min(current.remaining,Math.max(0,daily-(usedToday??0))), usedToday,
    learned, days:days.size, quality, signal,
    cycles:[...cycles.values()].filter(c => c.end <= now).sort((a,b) => b.end-a.end).slice(0,4)
  };
  if (current.forecast) {
    // Répartir le rythme mesuré sur les heures probables, en conservant une composante récente.
    const f = current.forecast;
    const trend = signal.typical ? Math.min(f.hourly,signal.typical*2) : f.hourly;
    const blend = signal.idle || signal.unusualDay ? 0.25 : 0.5;
    const baseline = learned ? blend*trend + (1-blend)*mean : trend;
    const rate = baseline * quality.factor;
    if (reset-now>24*hour && current.remaining>0) {
      // La dernière heure peut être partielle si le relevé ne tombe pas à l’heure pile.
      const nextDay = segments.reduce((sum,s) =>
        sum+s.part*Math.max(0,Math.min(1,(now+24*hour-s.t)/(s.next-s.t))),0);
      plan.raw24 = baseline*nextDay;
      plan.predicted24 = Math.max(0,current.remaining-rate*nextDay);
    }
    if (!learned && quality.factor===1 && !signal.typical && !signal.idle) return plan;
    let left = current.remaining, exhaustsAt = null;
    for (const { t, next, part } of segments) {
      const cost = part * rate;
      if (cost > left) {
        exhaustsAt = new Date(t + (next - t) * left / cost).toISOString();
        left = 0;
        break;
      }
      left -= cost;
    }
    const uncertain = signal.spike || signal.idle || signal.unusualDay || (quality.count>=4 && quality.error>=10);
    plan.forecast = { ...f, atReset:Math.max(0,left), exhaustsAt, personalized:learned,
      confidence:uncertain ? 'faible' : f.confidence };
  }
  return plan;
}
