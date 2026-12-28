// Le profil utilise les baisses de quota mesurées, indépendamment du volume de tokens.
import { consumptionSignal, evaluateForecasts } from './quota-quality.js';

const hour = 3600000;
const clock = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', hourCycle: 'h23',
});
// Les changements d'heure à Paris tombent sur une heure UTC entière.
const slots = new Map();
function slot(time) {
  const index = Math.floor(time/hour);
  const cached = slots.get(index);
  if (cached) return cached;
  const [day, h] = clock.format(time).split(' ');
  const weekend = [0,6].includes(new Date(day).getUTCDay());
  const result = { day, key: (weekend ? 24 : 0) + Number(h) };
  if (slots.size >= 1200) slots.clear();
  slots.set(index,result);
  return result;
}

// Une heure active compte une fois, quel que soit le nombre de sessions,
// de modèles ou de sous-agents. Un jour sans aucune trace reste inconnu.
export function activityProfile(db, now) {
  const rows = db.prepare(`SELECT DISTINCT strftime('%Y-%m-%dT%H:00:00Z',started_at) AS instant
    FROM sessions WHERE started_at >= ? AND started_at < ? AND platform='codex'
    AND (model_calls>0 OR total_tokens>0)`).iterate(new Date(now-42*86400000).toISOString(), new Date(now).toISOString());
  const today = slot(now).day;
  const dates = new Map(), hits = Array(48).fill(0), counts = [0,0];
  let latest = 0, total = 0;
  for (const {instant} of rows) {
    const time = Date.parse(instant);
    if (!Number.isFinite(time)) continue;
    const {day,key} = slot(time);
    if (day >= today) continue;
    if (!dates.has(day)) {
      dates.set(day,new Set());
      counts[key<24?0:1]++;
    }
    if (dates.get(day).has(key)) continue;
    dates.get(day).add(key);
    hits[key]++;
    total++;
    latest = Math.max(latest,time);
  }
  if (dates.size<7 || total<24 || now-latest>7*86400000) return null;
  // Deux jours de référence commune stabilisent les week-ends peu documentés.
  const probabilities = hits.map((n,k) => {
    const h=k%24, common=(hits[h]+hits[h+24])/dates.size;
    return (n+2*common)/(counts[k<24?0:1]+2);
  });
  const mean = probabilities.reduce((sum,p,k)=>sum+p*(k<24?5:2),0)/(7*24);
  // Garder un faible rythme résiduel, même si ce créneau a toujours été calme.
  const weights = probabilities.map(p=>0.06+0.94*p/mean);
  return {days:dates.size,weights};
}

function quietHours(weights, offset) {
  let longest=0, end=0, length=0;
  for (let h=0;h<48;h++) {
    length = weights[offset+h%24] < 0.4 ? length+1 : 0;
    if (length>longest) {longest=length;end=h+1;}
  }
  return longest>=3 && longest<24 ? [(end-longest)%24,end%24] : null;
}

function schedule(profile) {
  return {days:profile.days,weekday:quietHours(profile.weights,0),weekend:quietHours(profile.weights,24)};
}

function exposure(start, end, weights) {
  let sum = 0;
  for (let t=start;t<end;) {
    const next=Math.min(end,(Math.floor(t/hour)+1)*hour);
    sum+=weights[slot(t).key]*(next-t)/hour;
    t=next;
  }
  return sum;
}

// Le rythme observé la journée ne doit pas être à nouveau multiplié par
// l'intensité diurne. Borner la correction pour les usages inhabituels.
function adjustedTrend(f, now, weights) {
  if (!(f.hours>0)) return f.hourly;
  const observed=exposure(now-f.hours*hour,now,weights)/f.hours;
  return f.hourly/Math.min(3,Math.max(0.75,observed));
}

function project(current, segments, rate) {
  let left=current.remaining;
  for (const {t,next,part} of segments) {
    const cost=rate*part;
    if (cost>0 && cost>=left) {
      const time=t+(next-t)*left/cost;
      return {atReset:0,exhaustsAt:time<Date.parse(current.resetsAt)?new Date(time).toISOString():null};
    }
    left-=cost;
  }
  return {atReset:Math.max(0,left),exhaustsAt:null};
}

export function shortForecast(current, now, profile) {
  const f=current.forecast, reset=Date.parse(current.resetsAt), segments=[];
  const rate=adjustedTrend(f, now, profile.weights);
  // Sur cinq heures, conserver le rythme réel des trente prochaines minutes.
  for (let t=now;t<reset;) {
    const next=Math.min(reset,t===now?now+hour/2:(Math.floor(t/hour)+1)*hour);
    const factor=t===now ? 1 : Math.min(1,profile.weights[slot(t).key]*rate/(f.hourly||1));
    segments.push({t,next,part:factor*(next-t)/hour});
    t=next;
  }
  return {...f,...project(current,segments,f.hourly),personalized:true,schedule:schedule(profile)};
}

export function quotaPlan(rows, current, now, profile=null) {
  const reset = Date.parse(current.resetsAt);
  const today = slot(now).day;
  const points = Array.from(rows, ({t,reset,remaining,predicted,raw}) =>
    ({t:typeof t==='number'?t:Date.parse(t), reset,remaining,predicted,raw}));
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
  const measured = days.size >= 7 && hours >= 36 && spent > 0;
  const learned = measured || Boolean(profile);
  const mean = spent / (hours || 1);
  const weights = buckets.map((b,key) => {
    const prior=profile?.weights[key] ?? 1;
    return measured ? Math.min(4,(b.spent/mean+2*prior)/(b.hours+2)) : prior;
  });
  const observedWeight=profile && measured ? buckets.reduce((sum,b,i)=>sum+b.hours*weights[i],0) : hours;
  const usual=spent/(observedWeight || 1);
  const segments = [];
  const usedToday = firstToday && firstToday.remaining >= current.remaining
    ? firstToday.remaining-current.remaining : null;
  // Fixer l'enveloppe au premier relevé du jour. Le solde non utilisé est déjà
  // compris dans le relevé du lendemain, il ne faut jamais l'ajouter une seconde fois.
  let weight = 0, untilMidnight = 0, elapsedWeight = 0;
  for (let t = usedToday===null ? now : firstToday.t; t < reset; ) {
    const next = Math.min(t<now ? now : reset, (Math.floor(t / hour) + 1) * hour);
    const { day, key } = slot(t);
    const factor = weights[key];
    const part = factor * (next - t) / hour;
    weight += part;
    if (day === today) untilMidnight += part;
    if (t<now) elapsedWeight+=part;
    else segments.push({ t, next, part });
    t = next;
  }
  const opening = current.remaining+(usedToday??0);
  const daily = weight ? opening * untilMidnight / weight : 0;
  const expected = elapsedWeight*usual;
  if (measured && signal.typical && usedToday>=5 && now-firstToday.t>=3*hour && expected>=1 && usedToday>=2*expected) {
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
    const recent = profile ? adjustedTrend(f,now,weights) : f.hourly;
    const trend = signal.typical ? Math.min(recent,signal.typical*2) : recent;
    const blend = signal.idle || signal.unusualDay ? 0.25 : 0.5;
    const baseline = measured ? blend*trend + (1-blend)*usual : trend;
    const rate = baseline * quality.factor;
    if (reset-now>24*hour && current.remaining>0) {
      // La dernière heure peut être partielle si le relevé ne tombe pas à l’heure pile.
      const nextDay = segments.reduce((sum,s) =>
        sum+s.part*Math.max(0,Math.min(1,(now+24*hour-s.t)/(s.next-s.t))),0);
      plan.raw24 = baseline*nextDay;
      plan.predicted24 = Math.max(0,current.remaining-rate*nextDay);
    }
    if (!learned && quality.factor===1 && !signal.typical && !signal.idle) return plan;
    const uncertain = signal.spike || signal.idle || signal.unusualDay || (quality.count>=4 && quality.error>=10);
    plan.forecast = { ...f, ...project(current,segments,rate), personalized:learned,
      ...(profile ? {schedule:schedule(profile)} : {}),
      confidence:uncertain ? 'faible' : f.confidence };
  }
  return plan;
}
