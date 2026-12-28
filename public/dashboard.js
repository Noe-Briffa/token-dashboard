// Une case par intervalle de temps. Ne jamais inventer un relevé pendant une interruption.
export function quotaBuckets(points, key, now, days, count) {
  const span = historySpan(now,days);
  const start = now - span;
  const bins = Array.from({length: count}, (_, i) => ({ time: start + span * i / count, value: null }));
  for (const point of points) {
    const time = Date.parse(point.t);
    const value = point[key];
    if (!Number.isFinite(time) || time < start || time > now || !Number.isFinite(value)) continue;
    const bin = bins[Math.min(count - 1, Math.floor((time - start) / span * count))];
    if (time >= bin.time) {
      bin.time = time;
      bin.value = Math.max(0, Math.min(100, value));
      bin.reset = Date.parse(point[key+'r']);
    }
  }
  let prev;
  for (const bin of bins) {
    if (bin.value===null) continue;
    if (prev && bin.reset>prev.reset+60000 && bin.value>prev.value) bin.renewal=true;
    prev=bin;
  }
  return bins;
}

export function availableQuota(limits, selected) {
  if (!limits.primary && limits.secondary) return 1;
  if (!limits.secondary && limits.primary) return 0;
  return selected;
}

export function quotaWarnings(previous, current, prefs, state = {}, now = Date.now()) {
  if (current?.status !== 'connected' || !previous) return [];
  if (previous.plan !== current.plan) return [];
  const risk = item => {
    const f = item?.forecast;
    return f?.exhaustsAt && f.confidence !== 'faible' && (f.confidence == null ||
      Date.parse(item.resetsAt)-Date.parse(f.exhaustsAt) >= (item.seconds>86400?3600000:300000));
  };
  const warnings = [];
  for (const [key, name] of [['primary','5 h'],['secondary','7 j']]) {
    const before = previous[key], after = current[key];
    if (!after?.resetsAt || before?.resetsAt !== after.resetsAt) continue;
    const threshold = [5,10,20].find(n => before.remaining > n && after.remaining <= n);
    if (prefs.alerts && threshold) warnings.push(`${name} · ${Math.round(after.remaining)} % restants`);
    else if (prefs.predict && risk(after) && !risk(before) && after.remaining > 0) {
      warnings.push(`${name} · Épuisement prévisionnel le ${dateTime(after.forecast.exhaustsAt)}`);
    } else if (key==='secondary' && prefs.anomalies && after.plan?.signal?.spike &&
        !before.plan?.signal?.spike && (state.reset!==after.resetsAt || now-state.lastSpike>=3*3600000)) {
      const {spent,minutes}=after.plan.signal.spike;
      warnings.push(`Pic inhabituel · ${pct(spent)} du quota 7 jours consommés en ${minutes} min`);
      state.lastSpike=now;
      state.reset=after.resetsAt;
    }
  }
  return warnings;
}

const $ = selector => document.querySelector(selector);
const dateTime = t => new Date(t).toLocaleString('fr-FR', { day:'numeric', month:'short', hour:'2-digit', minute:'2-digit' });
const clock = t => new Date(t).toLocaleTimeString('fr-FR', { hour:'2-digit', minute:'2-digit' });
const icon = {
  strip:'M3 5h18v14H3zM3 14h18M7 16.5h4',
  pin:'M15 3l6 6-2 2-1.6-.4-4.1 4.1-.6 3.9-7.3-7.3 3.9-.6 4.1-4.1L13 5zM9 15l-6 6',
  unpin:'M3 3l18 18M9 15l-6 6M13 6l2-3 6 6-3 2-1 1m-6-3-2 2-4 1 7 7 1-4',
  open:'M9 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5M10 14 21 3m-8 0h8v8',
  close:'M5 5l14 14m0-14L5 19', back:'M20 12H4m7-7-7 7 7 7',
  side:'M4 4h16v16H4zM14 4v16', refresh:'M20 11a8 8 0 1 0-1.8 6M20 4v7h-7',
  history:'M3 19V9m6 10V4m6 15v-7m6 7V7',
  forecast:'M2 17l7-7 4 4 8-9m-6 0h6v6',
  cycle:'M4 10a8 8 0 0 1 14-3l2 3M20 5v5h-5m5 4a8 8 0 0 1-14 3l-2-3m0 5v-5h5'
};
const glyphSvg=name=>`<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${icon[name]}"/></svg>`;
function button(view, glyph, label) {
  return `<button type="button" class="icon" data-view="${view}" aria-label="${label}" title="${label}">${glyphSvg(glyph)}</button>`;
}
const logo = '<span class="logo" aria-hidden="true"><i></i><i></i><i></i></span>';
const messages = {
  auth_expired:'Session expirée. Relance Codex.', not_connected:'Connecte ton compte dans Codex.',
  not_applicable:'Quota indisponible avec une clé API.', network:'Hors ligne', rate_limited:'Limite de requêtes atteinte.',
  service:'Service indisponible', empty:'Aucun quota communiqué.', loading:'Chargement des quotas…'
};
function resetInfo(item, index) {
  if (!item?.resetsAt) return 'Échéance inconnue';
  const minutes = Math.ceil((Date.parse(item.resetsAt) - Date.now()) / 60000);
  if (minutes <= 0) return 'En attente du renouvellement';
  return 'Recharge le ' + dateTime(item.resetsAt);
}
// La largeur de la colonne peut changer, le montant reste affiché pour chaque période active.
export function barAnnotation(isTokens, tokenTotal, apiValue) {
  if (!tokenTotal) return '';
  return isTokens ? apiValue : tokenCompact.format(tokenTotal);
}
const tokenCompact = new Intl.NumberFormat('fr-FR', { notation: 'compact', maximumFractionDigits: 1 });

export function tokenParts(s) {
  const parts = [
    ['Entrée', 'input', Math.max(0, Number(s.input || 0) - Number(s.codex_cached || 0)), 'var(--bar)'],
    ['Cache', 'cached', Number(s.cached || 0), 'var(--ink-muted)'],
    ['Sortie', 'output', Number(s.output || 0) + Math.max(0, Number(s.reasoning || 0) - Number(s.codex_reasoning || 0)), 'var(--accent)']
  ];
  return parts.map(([label, key, tokens, color]) => [
    label, key, tokens, color, Number(s[key + '_api_cost'] || 0) + (key === 'output' ? Number(s.reasoning_api_cost || 0) : 0)
  ]);
}

export function paceLabel(item, compact = false) {
  if (!item?.pace) return '';
  const delta = Math.round(item.pace.delta * 10) / 10;
  if (!delta) return 'Dans le rythme';
  const amount = Math.abs(delta).toLocaleString('fr-FR', {maximumFractionDigits: 1});
  const direction = delta > 0 ? 'd’avance' : 'de retard';
  return compact ? `${amount} % ${direction}` : `${amount} % du quota ${direction} sur le rythme régulier`;
}

const paceColor = item => item?.pace?.delta > 0 ? 'fast' : item?.pace?.delta < 0 ? 'slow' : '';

export function quotaTrack(item, valid) {
  const available = Number.isFinite(item?.remaining);
  const remaining = available ? Math.max(0, Math.min(100,item.remaining)) : 0;
  const pace = valid && available && item.pace;
  const target = pace ? Math.max(0, Math.min(100,100-pace.elapsed)) : remaining;
  const base = Math.min(remaining,target);
  const label = pace ? `Solde réel ${Math.round(remaining)} % · solde au rythme régulier ${Math.round(target)} % · ${paceLabel(item)}` : '';
  return `<span class="track" title="${label}">
    <i style="width:${base}%"></i>${pace ? `<i class="gap-fill ${remaining < target?'over':'under'}" style="width:${Math.abs(remaining-target)}%"></i><i class="marker" style="left:${remaining}%"></i>`:''}
  </span>`;
}

const pct = n => Number.isFinite(n) ? n.toLocaleString('fr-FR',{maximumFractionDigits:1})+' %' : 'N/D';

function quotaBalance(item,valid) {
  return `<div class="current-quota">
    <div class="q-row"><span><strong class="${item.remaining<=20?'low':''}">${pct(item.remaining)}</strong> ${valid?'restants':'au dernier relevé'}</span>
      ${valid&&item.pace?`<b class="${paceColor(item)}">${paceLabel(item,true)}</b>`:''}</div>
    ${quotaTrack(item,valid)}
    <p><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>${resetInfo(item)}</p>
  </div>`;
}

export function todayCard(limits, note) {
  const item=limits.secondary||limits.primary;
  if (!item) return '<div class="day-hero"><h2>Quota Codex</h2><p>'+note+'</p><button data-tab="quotas">Voir les quotas</button></div>';
  const valid=limits.status==='connected', plan=valid&&item.plan, f=valid&&item.forecast;
  const forecast=!valid?note:item.remaining===0?'Quota épuisé':!f?'Projection en attente'
    :f.exhaustsAt?'Épuisement prévisionnel le '+dateTime(f.exhaustsAt):pct(f.atReset)+' prévus à la recharge';
  const signal=signalNote(plan?.signal);
  return `<div class="day-hero">
    <div class="q-row quota-head"><h2>Quota sur ${limits.secondary?'7 jours':'5 heures'}</h2><button data-tab="quotas">Voir les quotas ↗</button></div>
    <div class="q-summary">
      ${quotaBalance(item,valid)}
      ${plan?`<div class="day-budget">
        <p>Budget restant aujourd’hui</p><strong>${pct(plan.budget)}</strong>
        <p>${plan.usedToday===null?'Premier relevé du jour':pct(plan.usedToday)+' consommés sur '+pct(plan.daily)+' conseillés'}</p>
      </div>`:''}
      <div class="day-forecast"><b class="${f?.exhaustsAt||item.remaining===0?'fast':''}">${forecast}</b>
        ${f?`<span>Confiance ${f.confidence}</span>`:''}</div>
    </div>
    ${signal?`<div class="q-signal">${signal}</div>`:''}
    ${plan?'<small>Budget jusqu’à minuit à Paris ou à la recharge. Le solde inutilisé est réparti sur les jours restants.</small>':''}
  </div>`;
}

function signalNote(signal) {
  const spike=signal?.spike;
  if (spike) return `<p class="fast">Pic inhabituel · ${pct(spike.spent)} du quota en ${spike.minutes} min, soit ${spike.ratio.toLocaleString('fr-FR',{maximumFractionDigits:1})} fois ton rythme actif habituel.</p>`;
  if (signal?.unusualDay) return `<p>Journée inhabituelle · ${pct(signal.unusualDay.spent)} consommés contre ${pct(signal.unusualDay.expected)} attendus sur ces horaires.</p>`;
  return signal?.idle ? `<p>Solde stable depuis ${signal.idle} h · Prévision plus incertaine</p>` : '';
}

export function forecastLabel(item, compact=false, expanded=false) {
  const f=item.forecast;
  if (!item.remaining) return '<div class="pace at-risk"><strong>Quota épuisé</strong></div>';
  if (!f) return '<div class="pace">En attente de relevés suffisants</div>';
  const label=f.exhaustsAt?'Épuisement prévisionnel':'Solde prévu à la recharge';
  const value=f.exhaustsAt?dateTime(f.exhaustsAt):pct(compact?Math.round(f.atReset):f.atReset);
  const result=`<div class="pace${f.exhaustsAt?' at-risk':''}"><div><span>${label}</span><strong>${value}</strong></div></div>`;
  if (compact) return result;
  const weekly=item.seconds>86400;
  const rate=n=>pct(n*(weekly?24:1))+(weekly?' / jour':' / h');
  const sample=f.recent ? `${f.samples} relevés sur `+(weekly?`${Math.round(f.hours)} h`:`${Math.round(f.hours*60)} min`) : 'Depuis la dernière recharge';
  const pace=item.pace;
  const comparison=pace?` · ${pct(pace.used)} utilisés pour ${pct(pace.elapsed)} du cycle écoulé`:'';
  const schedule=f.schedule;
  const span=pair=>pair.map(h=>h+' h').join(' à ');
  const quiet=schedule && [
    schedule.weekday && 'en semaine de '+span(schedule.weekday),
    schedule.weekend && 'le week-end de '+span(schedule.weekend),
  ].filter(Boolean).join(', ');
  return `<div class="q-outlook">
    ${result}
    <dl class="q-rates">
      <div><dt>Rythme actuel</dt><dd>${rate(f.hourly)}</dd></div>
      <div><dt>Maximum pour tenir</dt><dd>${rate(f.sustainableHourly)}</dd></div>
    </dl>
    <details class="q-confidence" ${expanded?'open':''}>
      <summary>Confiance ${f.confidence}</summary>
      <p>${sample}${f.personalized?' · Horaires habituels':''}${comparison}</p>
      ${schedule?`<p>Profil sur ${schedule.days} jours d’activité Codex, heure de Paris.${quiet?' Heures creuses '+quiet+'.':''}</p>`:''}
    </details>
  </div>`;
}

function projectionReview(plan) {
  if (!plan?.quality) return '';
  const {count,error,last,factor}=plan.quality;
  const adjustment=Math.round((factor-1)*100);
  const forecast=Number.isFinite(plan.predicted24)?`<p class="tomorrow"><strong>${pct(plan.predicted24)}</strong> de quota restant</p>`:'';
  return `<section class="review">
    <h2>${glyphSvg('forecast')}Prévision à 24 h</h2>${forecast}
    ${last?`<p>Dernier contrôle le ${dateTime(last.at)}</p>
      <dl class="q-results">
        <div><dt>Prévu la veille</dt><dd>${pct(last.predicted)}</dd></div>
        <div><dt>Observé</dt><dd>${pct(last.observed)}</dd></div>
      </dl>
      <small>Écart moyen de ${pct(error)} du quota sur ${count} comparaison${count>1?'s':''} en six semaines.${adjustment?' Rythme ajusté de '+(adjustment>0?'+':'')+adjustment+' %.':''}</small>`
    :'<p>La première comparaison sera disponible après deux relevés à 24 h d’intervalle dans le même cycle.</p>'}
  </section>`;
}

function retained({end,last,remaining,activity}) {
  return activity==='idle' && Date.parse(end)>Date.parse(last) &&
    Number.isFinite(remaining) && remaining>=0 && remaining<=100;
}

export function unusedQuota(cycles) {
  let total=0, count=0;
  for (const cycle of cycles) {
    if (!retained(cycle)) continue;
    total+=cycle.remaining;
    count++;
  }
  return {count, average:count ? total/count : null};
}

function cycleHistory(cycles, expanded, reports=[]) {
  if (!cycles) return '';
  const {count,average}=unusedQuota(cycles);
  const stamp=t=>new Date(t).toLocaleString('fr-FR',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'});
  const reading=c=>new Date(c.end).toDateString()===new Date(c.last).toDateString()
    ? 'Relevé à '+clock(c.last) : 'Relevé le '+stamp(c.last);
  const row=c=>`<div class="cycle">
    <span>${stamp(c.end)}</span>
    <meter min="0" max="100" value="${c.remaining}" aria-label="Solde observé"></meter>
    <b>${pct(c.remaining)}</b>
    <small>${reading(c)} · ${retained(c)?'Inclus dans le calcul':c.activity==='active'?'Exclu, activité après le relevé':'Exclu, historique incomplet'}</small>
  </div>`;
  return `<section class="cycles"><h2>${glyphSvg('cycle')}Cycles précédents</h2>
    ${count ? `<div class="q-unused">
      <strong>${pct(average)}</strong>
      <div><b>Quota inutilisé estimé</b>
        <small>${count===1?'1 cycle retenu':'Moyenne de '+count+' cycles'} sur ${cycles.length} · 12 derniers mois</small>
      </div>
      <small>Aucune activité Codex détectée sur ce PC entre le dernier relevé et la recharge, quelle que soit la durée.</small>
    </div>` : cycles.length ? '<p>Aucun cycle avec un solde final suffisamment fiable.</p>' : ''}
    ${cycles.length?'<p>Dernier solde relevé avant chaque recharge</p>':''}
    ${cycles.slice(0,4).map(row).join('') || '<p>Le premier cycle apparaîtra après la recharge.</p>'}
    ${cycles.length>4?`<details ${expanded?'open':''}><summary>Cycles plus anciens (${cycles.length-4})</summary>${cycles.slice(4).map(row).join('')}</details>`:''}
    ${reports.length?`<div class="q-reports"><b>Consommation signalée par Codex · 7 j</b>
      ${reports.map(p=>`<p>${dateTime(p.start)} à ${dateTime(p.end)} · ${pct(p.used)} utilisés${p.approximate?' (estimation)':''}${p.partial?' · période incomplète':''}</p>`).join('')}</div>`:''}
  </section>`;
}

export function stripContent(item, which, valid, note) {
  const remaining = item ? `${Math.round(item.remaining)} % restants` : 'Indisponible';
  const f = item?.forecast;
  const estimate = !valid ? note : !item ? 'Quota indisponible' : item.remaining === 0 ? 'Quota épuisé'
    : !f ? 'Projection en attente' : f.exhaustsAt ? `Épuisement prévisionnel le ${dateTime(f.exhaustsAt)}`
    : `Solde prévu à la recharge · ${Math.round(f.atReset)} %`;
  const stamp = time => new Date(time).toLocaleString('fr-FR',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'}).replace(',', '');
  const recharge = item?.resetsAt ? 'Recharge le '+dateTime(item.resetsAt) : 'Recharge inconnue';
  const short = valid && f?.exhaustsAt && item.remaining > 0 ? 'Fin prévue '+stamp(f.exhaustsAt)
    : valid && f && item.remaining > 0 ? 'Solde prévu '+Math.round(f.atReset)+' %' : estimate;
  return {
    title:(which?'7 j':'5 h')+' · '+remaining,
    pace:valid ? paceLabel(item,true) : '',
    short, estimate, recharge, reset:item?.resetsAt?'Recharge '+stamp(item.resetsAt):'',
    remaining:item?.remaining ?? 0,
    target:valid && item?.pace ? 100-item.pace.elapsed : item?.remaining ?? 0,
  };
}

function quotaStrip(item, which, valid, note, minimal) {
  const {title, pace, short, estimate, recharge, reset}=stripContent(item, which, valid, note);
  return `<div class="strip q-row${minimal?' minimal':''}">
    <button data-view="side" class="strip-info" ${minimal ? 'title="'+estimate+' · '+recharge+'"' : ''}>
      <b>${logo}${title}</b>
      <b class="${paceColor(item)}">${pace}</b>
      ${quotaTrack(item,valid)}
      <small><span>${short}</span>${reset?'<span>'+reset+'</span>':''}</small>
    </button>${button('hidden','close','Masquer')}</div>`;
}

function meter(item, i, mini, valid) {
  const available = Number.isFinite(item?.remaining);
  const remaining = available ? Math.round(item.remaining) : 0;
  const tag = mini ? 'button' : 'div';
  const name = (mini ? ['5 h','7 j'] : ['5 heures','7 jours'])[i];
  return `<${tag} class="meter ${available && remaining <= 20 ? 'low' : ''}" ${mini ? 'data-detail="'+i+'"' : ''}>
    <span class="q-row"><b>${name}</b>${valid && !mini && item?.pace ? '<small class="'+paceColor(item)+'">'+paceLabel(item,true)+'</small>' : ''}<strong>${available ? remaining+' %'+(mini?'':' restants') : 'N/D'}</strong></span>
    ${quotaTrack(item,valid)}
    ${mini ? '' : '<small>' + (available ? resetInfo(item,i) : 'Quota indisponible') + '</small>'}</${tag}>`;
}
function selector(which, compact) {
  return '<div class="segments" role="group" aria-label="Fenêtre de quota">' + (compact ? ['5 h','7 j'] : ['5 heures','7 jours'])
    .map((label,i)=>`<button data-window="${i}" aria-pressed="${i===which}">${label}</button>`).join('') + '</div>';
}

function historySpan(now,days) {
  if (days!==365) return days*86400000;
  const start=new Date(now), month=start.getUTCMonth();
  start.setUTCFullYear(start.getUTCFullYear()-1);
  if (start.getUTCMonth()!==month) start.setUTCDate(0);
  return now-start.getTime();
}

export function chart(history, limits, which, days, compact, failed, sync={}) {
  const key = which ? 's' : 'p', current = limits[which ? 'secondary' : 'primary'];
  const points = [...history];
  if (current && limits.fetchedAt) points.push({ t:limits.fetchedAt, [key]:current.remaining, [key+'r']:current.resetsAt });
  const now = Date.now(), bins = quotaBuckets(points,key,now,days,compact?42:60);
  const measured = bins.filter(b=>b.value!==null);
  if (sync.syncing && !failed && measured.length<2) return '<div class="q-empty">Import de l’historique Codex…</div>';
  if (failed || measured.length < (days>30?1:2)) {
    const note = failed ? 'Historique indisponible. Réessaie dans un instant.' : measured.length ? 'Premier relevé disponible. Le graphique apparaîtra au prochain intervalle.' : 'Aucun relevé sur cette période.';
    return `<div class="q-empty">${note}</div>`;
  }
  const bars = bins.map(({time,value,renewal},i)=>{
    const label = dateTime(time)+' · '+(value===null?'Aucun relevé':pct(value)+' restants')+(renewal?' · Nouvelle période':'');
    return `<button tabindex="${i===bins.length-1?0:-1}" aria-label="${label}" class="${value===null?'gap':renewal?'renewal':''}"><i style="height:${value===null?100:Math.max(value,.7)}%"></i></button>`;
  }).join('');
  const axis = compact?'':[100,50,0].map((n,i)=>`<span class="tick" style="top:${i*50}%">${n} %</span>`).join('');
  const stamp = days===1 ? clock : t => new Date(t).toLocaleDateString('fr-FR',{day:'numeric',month:'short'});
  const start=now-historySpan(now,days);
  const mid=stamp((now+start)/2);
  const xLabels=compact?`<span>${days===1?'Il y a 24 h':'Il y a '+days+' j'}</span><span>${mid}</span><span>${stamp(now)}</span>`
    :[0,1,2,3,4].map(i=>`<span>${i===4?'Maintenant':stamp(start+(now-start)*i/4)}</span>`).join('');
  const gaps=measured.length<bins.length;
  const last=measured.at(-1);
  const status=sync.syncing?'Synchronisation en cours…':sync.importErrors?'Import partiel':sync.importedAt?'Synchronisé le '+dateTime(sync.importedAt):'';
  return `<div class="q-chart">
    ${compact?'':`<div class="q-balance"><div><strong>${pct(last.value)}</strong> restants</div>
      <span>Dernier relevé le ${dateTime(last.time)}</span><span>${status}</span></div>`}
    <div class="plot" role="group" aria-label="Quota restant, navigation avec les flèches">${axis}${bars}</div>
    <div class="q-axis">${xLabels}</div>
    <div class="readout" ${compact?'aria-live="polite"':'aria-hidden="true"'}>${compact?(gaps?'Hachures · aucun relevé':'Survole une barre pour voir le relevé'):''}</div>
    ${compact?'':`<div class="q-legend">${gaps?'<span class="q-gaps">Sans relevé</span>':''}${bins.some(b=>b.renewal)?'<span class="q-renewal">Nouvelle période</span>':''}</div>`}
  </div>`;
}

export function createDashboard({ onTab, onTheme }) {
  const native = Boolean(window.tdNative);
  document.documentElement.classList.toggle('native', native);
  const invoke = async (action,value=null) => native ? window.__TAURI_INTERNALS__.invoke('desktop',{action,value}) : null;
  let mode = 'hidden', tab = 'today', which = 1, days = 7;
  let limits = {status:'loading'}, history = [], historyError = false, previous, prefs = {};
  const alertState = {};
  let cycles, historyKey, historyRequest = 0, sync={}, syncTimer;
  const historyDays = () => mode==='analysis' && days>30 ? days : 30;
  const cacheKey = () => JSON.stringify([limits.plan,historyDays()]);
  let lastCheck = 0, pending, started = false;
  const status = text => { if (!window.tdStrip) $('#pref-status').textContent = text; };
  const problem = e => { console.error(e); status('Action Windows impossible. '+String(e)); };
  function renderLimits() {
    if (mode==='hidden') return;
    const mini = mode==='mini', side = mode==='side', full = mode==='analysis';
    const target = full ? $('#limits') : $('#compact');
    const active = [limits.primary,limits.secondary], selected = active[which];
    const valid = limits.status==='connected', note = valid?'':messages[limits.status]||'Service indisponible';
    if (mode==='strip') {
      const focused = target.contains(document.activeElement) && document.activeElement.dataset.view;
      target.innerHTML = quotaStrip(selected, which, valid, note, prefs.minimal);
      if (focused) target.querySelector('[data-view="'+focused+'"]')?.focus({preventScroll:true});
      return;
    }
    const time = limits.fetchedAt ? (Date.now()-Date.parse(limits.fetchedAt)>86400000 ? dateTime(limits.fetchedAt):clock(limits.fetchedAt)) : '';
    if (full && tab === 'today') {
      const day=$('#day-quota');
      const focused=day.contains(document.activeElement);
      day.innerHTML=todayCard(limits,note);
      if (focused) day.querySelector('button')?.focus({preventScroll:true});
      return;
    }
    if (full && tab !== 'quotas') return;
    const single = active.filter(Boolean).length === 1;
    const gauges = active.map((item, i) => item || !single ? meter(item,i,mini,valid) : '').join('');
    const chooseWindow = compact => single
      ? '<small class="q-window">' + (which ? 'Quota 7 jours' : 'Quota 5 heures') + '</small>'
      : selector(which,compact);
    const projection = single && !full && !mini && valid && selected
      ? '<div class="q-preview"><b>Projection</b>' + forecastLabel(selected,true) + '</div>' : '';
    const close = native ? button('hidden','close','Masquer') : '';
    const strip = native ? button('strip','strip','Afficher dans la barre des tâches') : '';
    const focus = target.contains(document.activeElement) ? document.activeElement : null;
    const oldIndex = Array.from(target.querySelectorAll('.plot button')).indexOf(focus);
    if (mini) {
      target.innerHTML = `<div class="widget"><div class="q-row drag"><b>${logo}Codex <small>${valid?'Restant':time?'Hors ligne':'Indisponible'}</small></b><div class="tools">${button('flyout','unpin','Revenir au volet')}${close}</div></div>
        <div class="pair">${gauges}</div></div>`;
    } else if (!full) {
      const pin = native ? button('mini','pin','Épingler le mini-widget') : '';
      const historyPanel = side ? `<section class="mini-history"><div class="q-row"><b>Quota restant</b>${chooseWindow(true)}</div>${chart(history,limits,which,which?7:1,true,historyError)}</section>`:'';
      target.innerHTML = `<div class="q-row caption"><b>${logo}Codex</b><div class="tools">${strip}${pin}${side?button('flyout','back','Revenir au volet'):button('side','side','Afficher le panneau latéral')}${button('analysis','open','Ouvrir l’analyse')}${close}</div></div>
        <div class="meters">${active.some(Boolean)?gauges+projection:'<p class="q-empty">'+note+'</p>'}</div>
        ${historyPanel}<div class="q-row q-foot"><button data-view="history">Voir l’historique ↗</button><small title="${note}">${time?(valid?'À ':'Hors ligne · ')+time:''}</small>${button('refresh','refresh','Actualiser les quotas')}</div>`;
    } else {
      const expanded=target.querySelector('.cycles details')?.open;
      const confidenceOpen=target.querySelector('.q-confidence')?.open;
      const loaded=historyKey===cacheKey();
      const periods=[1,7,30,90,180,365];
      const options=periods.map(d=>`<option value="${d}" ${days===d?'selected':''}>${d===1?'24 heures':d===365?'12 mois':d+' jours'}</option>`);
      const shortcuts=periods.map(d=>`<button data-period="${d}" aria-pressed="${days===d}">${d===1?'24 h':d===365?'12 mois':d+' j'}</button>`);
      const signal=which && valid ? signalNote(selected?.plan?.signal) : '';
      target.innerHTML=`<div class="q-row quota-head">
          <div class="q-title"><h2>Quota Codex</h2><span class="q-plan"></span>${time?`<small>Dernier relevé · ${time}</small>`:''}</div>
          <div class="tools">${chooseWindow(false)}${strip}</div>
        </div>
        ${note?`<p class="quota-note" role="status">${note}</p>`:''}
        ${selected?`<section class="q-summary" aria-label="Solde et projection">
          ${quotaBalance(selected,valid)}
          ${valid?forecastLabel(selected,false,confidenceOpen):''}
        </section>`:valid?'<p class="quota-note">Fenêtre indisponible</p>':''}
        ${signal?`<div class="q-signal">${signal}</div>`:''}
        <section class="q-history">
          <div class="q-row"><h2>${glyphSvg('history')}Historique du solde</h2>
            <div class="segments" role="group" aria-label="Période de l’historique">${shortcuts.join('')}</div>
            <select id="q-period" aria-label="Période de l’historique">${options.join('')}</select>
          </div>
          ${loaded||historyError?chart(history,limits,which,days,false,historyError,sync):'<div class="q-empty">Chargement…</div>'}
        </section>
        ${which?`<div class="q-extra">${valid?projectionReview(selected?.plan):''}${loaded?cycleHistory(cycles??selected?.plan?.cycles,expanded,sync.periods):''}</div>`:''}`;
      target.querySelector('.q-plan').textContent=limits.plan||'';
    }
    if (oldIndex>=0) {
      const bars=target.querySelectorAll('.plot button');
      if (bars[oldIndex]) {
        bars[bars.length-1].tabIndex=-1;
        bars[oldIndex].tabIndex=0;
        bars[oldIndex].focus({preventScroll:true});
      }
    }
    else if (focus?.matches('summary')) target.querySelector(focus.closest('.cycles')?'.cycles summary':'.q-confidence summary')?.focus({preventScroll:true});
    else if (focus?.dataset.period) target.querySelector('[data-period="'+focus.dataset.period+'"]')?.focus({preventScroll:true});
    else if (focus?.id==='q-period') $('#q-period')?.focus({preventScroll:true});
    else if (focus?.dataset.window) target.querySelector('[data-window="'+focus.dataset.window+'"]')?.focus({preventScroll:true});
    else if (focus?.dataset.view) target.querySelector('[data-view="'+focus.dataset.view+'"]')?.focus({preventScroll:true});
  }
  let lastHistory = 0;
  async function readHistory() {
    const key=cacheKey(), request=++historyRequest;
    if (key===historyKey && Date.now()>=lastHistory && Date.now()-lastHistory < 300000 && !historyError) return;
    try {
      const response = await fetch('/api/limits/history?days='+historyDays());
      if(!response.ok) throw new Error();
      const data=await response.json();
      if (request!==historyRequest || key!==cacheKey()) return;
      history=data.points;
      cycles=data.cycles;
      historyKey=key;
      sync=data;
      lastHistory=data.syncing?0:Date.now();
      clearTimeout(syncTimer);
      if(data.syncing) syncTimer=setTimeout(()=>{
        if(mode==='side'||(mode==='analysis'&&tab==='quotas')) readHistory().then(renderLimits);
      },4000);
      historyError=false;
    } catch {if (request===historyRequest) historyError=true;}
  }
  const resetDue = now => [limits.primary,limits.secondary].some(item => {
    const reset=Date.parse(item?.resetsAt);
    return reset<=now && reset>lastCheck;
  });
  async function refreshLimits(force=false) {
    if (pending) return pending;
    if (force) lastHistory = 0;
    const now = Date.now();
    const retry = ['network','service'].includes(limits.status);
    if (!force && !resetDue(now) && now>=lastCheck && now-lastCheck < (retry?30000:60000)) {return {ok:limits.status==='connected'};}
    pending = (async()=>{
      try {
        const response = await fetch('/api/limits'+(force?'?force=1':''));
        if (!response.ok) throw new Error('Quotas indisponibles');
        limits = await response.json();
        if (limits.status==='connected') {
          const warnings = window.tdStrip || window.tdWin32 ? [] : quotaWarnings(previous,limits,prefs,alertState);
          if (warnings.length) invoke('alert',warnings.join(' · ')).catch(problem);
          previous=limits;
        }
      } catch {
        limits={...limits,status:'network'};
      }
      const nextWindow = availableQuota(limits, window.tdStrip ? 1 : which);
      if (nextWindow !== which) { which = nextWindow; days = which ? 7 : 1; }
      lastCheck=Date.now();
      if (window.tdStrip) {
        renderLimits();
        return {ok:limits.status==='connected',limits};
      }
      const label = [limits.primary,limits.secondary]
        .map((item,i) => item ? `${i?'7 j':'5 h'} · ${Math.round(item.remaining)} % restants` : '')
        .filter(Boolean).join(' | ');
      const selected = limits[which ? 'secondary' : 'primary'];
      const f = selected?.forecast;
      const trend = !f || limits.status!=='connected' ? '' : ' · '+paceLabel(selected,true)
        + (f.exhaustsAt?' · Épuisement prévisionnel le '+dateTime(f.exhaustsAt):' · Solde prévu '+Math.round(f.atReset)+' %');
      const time = limits.fetchedAt ? ' · '+dateTime(limits.fetchedAt) : '';
      invoke('tooltip',`Codex · ${label}${trend}${time}${limits.status==='connected'?'':' · Indisponible'}`).catch(problem);
      renderLimits();
      if (mode==='side' || (mode==='analysis' && tab==='quotas')) {
        await readHistory();
        renderLimits();
      }
      return {ok:limits.status==='connected',limits};
    })().finally(()=>{pending=null;});
    return pending;
  }

  function setTab(key) {
    tab=key;
    if (key==='settings') syncScreens().catch(problem);
    document.body.dataset.tab=key;
    for (const b of document.querySelectorAll('#views button')) b.setAttribute('aria-pressed',String(b.dataset.tab===key));
    $('#shared').hidden=!['activity','conversations'].includes(key);
    $('#today').hidden=key!=='today';
    $('#limits').hidden=key!=='quotas';
    $('#activity-view').hidden=key!=='activity';
    $('#conversation-view').hidden=key!=='conversations';
    $('#settings-view').hidden=key!=='settings';
    $('#sessions-panel').open=key==='conversations';
    $('#status').hidden=key==='quotas' && $('#update').hidden;
    $('#metric').parentElement.hidden=key==='conversations';
    $('#min-tokens').parentElement.hidden=key==='conversations';
    window.scrollTo(0,0);
    if (key==='quotas' || key==='today') renderLimits();
    if (key==='quotas') readHistory().then(renderLimits);
    else onTab(key);
  }

  function display(next) {
    mode=next;
    window.tdVisibility?.(mode);
    document.body.dataset.view=next;
    $('#compact').hidden=next==='analysis'||next==='hidden';
    if (!window.tdStrip) $('#tooltip').hidden=true;
    if (mode==='hidden') return;
    if (mode==='analysis') setTab(tab);
    else renderLimits();
    if (mode==='side' && !pending && lastCheck) readHistory().then(renderLimits);
    refreshLimits();
  }
  async function show(next) {
    if (next==='refresh') {
      const currentStatus = $('#compact .q-foot small');
      if (currentStatus) currentStatus.textContent='Actualisation…';
      return refreshLimits(true);
    }
    if (next==='history') {tab='quotas';next='analysis';}
    if (native) await invoke('show',next);
    else display(next);
  }
  function markBar(el) {
    const plot=el.closest('.q-chart');
    const label=plot.querySelector('.readout');
    label.textContent=el.getAttribute('aria-label');
    if (!plot.closest('#limits')) return;
    const x=el.offsetLeft+el.offsetWidth/2;
    label.style.left=Math.max(0,Math.min(x-label.offsetWidth/2,plot.clientWidth-label.offsetWidth))+'px';
    label.style.top=(el.offsetTop+el.clientHeight-el.firstElementChild.offsetHeight-6)+'px';
  }
  for(const name of ['pointerover','focusin']) document.addEventListener(name,e=>{
    const bar=e.target.closest('.plot button');
    if(bar)markBar(bar);
  });
  for (const name of ['pointerout','focusout']) document.addEventListener(name,e=>{
    if (e.target.matches('#limits .plot button')) e.target.closest('.q-chart').querySelector('.readout').textContent='';
  });
  document.addEventListener('keydown',e=>{
    if (e.key==='Escape') {
      const label=$('#limits .readout');
      if (label) label.textContent='';
    }
    if(e.key==='Escape' && mode!=='analysis' && native) show('hidden').catch(problem);
    if (!e.target.matches('.plot button')) return;
    const bars=Array.from(e.target.parentNode.querySelectorAll('button')),i=bars.indexOf(e.target);
    const target={ArrowLeft:i-1,ArrowRight:i+1,Home:0,End:bars.length-1}[e.key];
    if(target===undefined)return;
    e.preventDefault();
    if(bars[target]){e.target.tabIndex=-1; bars[target].tabIndex=0;bars[target].focus();}
  });
  document.addEventListener('click',e=>{
    const b=e.target.closest('button');
    if (!b) return;
    const d=b.dataset;
    if (d.view) show(d.view).catch(problem);
    if (d.tab) setTab(d.tab);
    if (d.period) changePeriod(Number(d.period));
    if (d.window!==undefined || d.detail!==undefined) {
      which=Number(d.window??d.detail);
      days=which?7:1;
      if(d.detail!==undefined) show('side').catch(problem);
      else {
        renderLimits();
        readHistory().then(renderLimits);
        $(`${mode==='analysis'?'#limits':'#compact'} [data-window="${which}"]`)?.focus({preventScroll:true});
      }
    }
    if (d.rank) {
      for (const el of document.querySelectorAll('[data-rank]')) el.setAttribute('aria-pressed',String(el===b));
      for(const [i,panel] of document.querySelectorAll('.donuts article').entries()) panel.hidden=['model','agent','project'][i]!==d.rank;
    }
  });
  const accent = $('#accent');
  const applyAccent = value => {
    const color = ['blue','orange','violet'].includes(value) ? value : 'blue';
    if (accent) accent.value = color;
    document.documentElement.dataset.accent = color;
  };
  let lastTick = Date.now();
  setInterval(tick,30000);
  window.addEventListener('online',tick);
  window.addEventListener('pageshow',tick);
  if (window.tdStrip) return { start };

  $('#more-filters').onclick=()=>{
    $('#advanced').hidden=!$('#advanced').hidden;
    $('#more-filters').setAttribute('aria-expanded',String(!$('#advanced').hidden));
  };
  function changePeriod(period) {
    if (period===days) return;
    days=period;
    renderLimits();
    readHistory().then(renderLimits);
  }
  document.addEventListener('change',e=>{
    if(e.target.id==='q-period') changePeriod(Number(e.target.value));
  });
  $('#compact').addEventListener('pointerdown',e=>{
    if(native && e.button===0 && e.target.closest('.drag') && !e.target.closest('button')){
      invoke('drag').then(()=>invoke('save')).catch(problem);
    }
  });
  $('#rank-switch button').click();
  if (!native) {
    try { applyAccent(localStorage.getItem('usage-monitor-accent')); } catch {}
  }
  accent.addEventListener('change',()=>{
    applyAccent(accent.value);
    if (!native) try { localStorage.setItem('usage-monitor-accent', accent.value); } catch {}
  });
  async function syncScreens() {
    if (!native || window.tdStrip) return;
    const count = await invoke('screens');
    const select = $('#screens');
    const selected = prefs.screens || 'all';
    if (select.dataset.count === String(count) && select.value === selected) return;
    select.replaceChildren(new Option('Tous les écrans','all'));
    for (let i=0;i<count;i++) select.add(new Option(i?'Écran '+(i+1):'Écran principal',String(i)));
    if (selected !== 'all' && Number(selected)>=count) select.add(new Option('Écran déconnecté · repli sur le principal',selected));
    select.value = selected;
    select.dataset.count = String(count);
  }
  async function start(){
    if(native){
      try {
        let requestedMode;
        if(window.tdStrip) window.tdShow = next => { requestedMode=next; };
        const state=await invoke('ready');
        prefs={...state.prefs,autostart:state.autostart};
        onTheme(prefs.theme);
        applyAccent(prefs.accent);
        if(window.tdStrip){
          window.tdStyle=(theme,accent,minimal)=>{onTheme(theme);applyAccent(accent);prefs.minimal=minimal;renderLimits();};
          window.tdShow=display;
          prefs.monitor=false;
          display(requestedMode ?? state.mode);
          started=true;
          return;
        }
        $('#windows-prefs').hidden=false;
        await syncScreens().catch(problem);
        for(const el of document.querySelectorAll('#windows-prefs input,#windows-prefs select,#theme,#accent')){
          const key=el.id,field=el.type==='checkbox'?'checked':'value';
          el[field]=prefs[key];
          el.addEventListener('change',async()=>{
            const value=el[field];
            try {
              await invoke('preference',{key,value});
              prefs[key]=value;
              status('Préférence enregistrée.');
            } catch(error) {
              el[field]=prefs[key];
              if(key==='theme')onTheme(prefs.theme);
              if(key==='accent')applyAccent(prefs.accent);
              problem(error);
            }
          });
        }
        // Le focus de la fenêtre native passe à WebView2 pendant le démarrage.
        // Seule une perte de focus durable du document ferme le volet.
        window.addEventListener('blur', () => {
          setTimeout(() => {
            if (['flyout','side'].includes(mode) && !document.hasFocus()) show('hidden').catch(problem);
          }, 120);
        });
        window.tdShow = display;
        display(state.mode);
      } catch(error) {
        problem(error);
        if (window.tdStrip) {
          $('#compact').hidden=false;
          $('#compact').textContent='Connexion à Windows indisponible';
          return;
        }
        display('analysis');
        $('#status').hidden=false;
        $('#status').textContent='Connexion à Windows indisponible';
      }
    } else display('analysis');
    started=true;
  }
  function tick() {
    if (!started) return;
    const now = Date.now(), age = now-lastCheck;
    const resumed = now-lastTick>90000 || now<lastTick;
    lastTick = now;
    const hidden = mode==='hidden' || document.hidden;
    if (window.tdWin32 && mode==='hidden') return;
    if (mode==='analysis' && tab==='settings' && !hidden) syncScreens().catch(problem);
    if (hidden && (!prefs.monitor || ['auth_expired','not_connected','not_applicable'].includes(limits.status))) return;
    const retry = limits.status==='network' || limits.status==='service';
    if (resumed || retry || age>=300000 || (!hidden && !window.tdStrip) || resetDue(now)) {
      refreshLimits();
    }
  }
  return { start, setTab, refreshLimits, active:()=>mode==='analysis' && tab!=='quotas', visible:()=>mode!=='hidden' };
}

if (globalThis.window?.tdNative && window.tdStrip && location.pathname === '/strip.html') {
  createDashboard({
    onTheme(theme) {
      document.documentElement.style.colorScheme = theme === 'system' ? 'light dark' : theme;
    }
  }).start();
}
