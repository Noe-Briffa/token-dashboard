// Le profil utilise les baisses de quota mesurées, indépendamment du volume de tokens.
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
  const cycles = new Map(), days = new Set();
  const buckets = Array.from({length:48}, () => ({ hours:0, spent:0 }));
  let firstToday, previous, hours = 0, spent = 0;
  for (const point of [...rows, { t:now, reset:current.resetsAt, remaining:current.remaining }]) {
    const t = new Date(point.t).getTime(), end = Date.parse(point.reset);
    if (!Number.isFinite(t) || !(end > t) || t > now || !Number.isFinite(point.remaining)) continue;
    const {day} = slot(t);
    if (day === today && point.reset === current.resetsAt && t < now) firstToday ??= point.remaining;
    cycles.set(point.reset, { end, last:t, remaining:point.remaining });
    if (previous?.reset === point.reset) {
      const dt = (t - previous.t) / hour, delta = previous.remaining - point.remaining;
      // Les longues coupures ne permettent pas de situer la dépense dans la journée.
      if (dt > 0 && dt <= 1 && delta >= 0) {
        const bucket = buckets[slot((t + previous.t)/2).key];
        bucket.hours += dt;
        bucket.spent += delta;
        hours += dt;
        spent += delta;
        days.add(day);
      }
    }
    previous = { ...point, t };
  }
  const learned = days.size >= 7 && hours >= 36 && spent > 0;
  const mean = spent / (hours || 1);
  // Deux heures de poids neutre évitent qu'un seul pic domine une tranche peu observée.
  const segments = [];
  let weight = 0, untilMidnight = 0;
  for (let t = now; t < reset; ) {
    const next = Math.min(reset, (Math.floor(t / hour) + 1) * hour);
    const { day, key } = slot(t), b = buckets[key];
    const factor = learned ? Math.min(4, (b.spent / mean + 2) / (b.hours + 2)) : 1;
    const part = factor * (next - t) / hour;
    weight += part;
    if (day === today) untilMidnight += part;
    segments.push({ t, next, part });
    t = next;
  }
  const plan = {
    budget: weight ? current.remaining * untilMidnight / weight : 0,
    usedToday: firstToday == null || firstToday < current.remaining ? null : firstToday - current.remaining,
    learned, days:days.size,
    cycles:[...cycles.values()].filter(c => c.end <= now).sort((a,b) => b.end-a.end).slice(0,4)
  };
  if (current.forecast && learned) {
    // Répartir le rythme mesuré sur les heures probables, en conservant une composante récente.
    const f = current.forecast;
    const rate = (f.hourly + mean) / 2;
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
    plan.forecast = { ...f, atReset:left, exhaustsAt, personalized:true };
  }
  return plan;
}
