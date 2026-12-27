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
    }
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
  side:'M4 4h16v16H4zM14 4v16', refresh:'M20 11a8 8 0 1 0-1.8 6M20 4v7h-7'
};
function button(view, glyph, label) {
  return `<button type="button" class="icon" data-view="${view}" aria-label="${label}" title="${label}"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${icon[glyph]}"/></svg></button>`;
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

function todayCard(limits, note) {
  const item = limits.secondary || limits.primary;
  if (!item) return '<div class="day-hero"><h2>Quota Codex</h2><p>'+note+'</p><button data-tab="quotas">Voir les quotas</button></div>';
  const valid = limits.status === 'connected';
  const f = valid && item.forecast, plan = valid && item.plan;
  const forecast = !valid ? note : item.remaining===0 ? 'Quota épuisé' : !f ? 'Projection en attente'
    : f.exhaustsAt ? 'Épuisement prévisionnel le '+dateTime(f.exhaustsAt) : pct(f.atReset)+' prévus à la recharge';
  return `<div class="day-hero">
    <div class="q-row"><h2>Quota ${limits.secondary?'7 jours':'5 heures'}</h2><button data-tab="quotas">Historique ↗</button></div>
    <div class="day-main"><div><strong>${pct(item.remaining)}</strong> ${valid?'restants':'au dernier relevé'}</div>
    ${plan ? '<div><strong>'+pct(plan.budget)+'</strong> encore utilisables aujourd’hui</div>':''}</div>
    ${quotaTrack(item,valid)}
    <div class="q-row"><span class="${valid?paceColor(item):''}">${valid?paceLabel(item,true):''}</span>
    <span>${item.resetsAt?'Recharge le '+dateTime(item.resetsAt):'Recharge inconnue'}</span></div>
    <p class="${f?.exhaustsAt?'fast':''}">${forecast}${f?' · Confiance '+f.confidence:''}</p>
    ${plan?`<small>${plan.usedToday===null?'Premier relevé du jour':pct(plan.usedToday)+' consommés sur '+pct(plan.daily)+' prévus depuis le premier relevé'} · Jusqu’à minuit à Paris ou à la recharge. Le solde inutilisé est réparti sur les jours restants.</small>`:''}
    ${signalNote(plan?.signal)}
  </div>`;
}

function signalNote(signal) {
  const spike=signal?.spike;
  if (spike) return `<p class="fast">Pic inhabituel · ${pct(spike.spent)} du quota en ${spike.minutes} min, soit ${spike.ratio.toLocaleString('fr-FR',{maximumFractionDigits:1})} fois ton rythme actif habituel.</p>`;
  if (signal?.unusualDay) return `<p>Journée inhabituelle · ${pct(signal.unusualDay.spent)} consommés contre ${pct(signal.unusualDay.expected)} attendus sur ces horaires.</p>`;
  return signal?.idle ? `<p>Solde stable depuis ${signal.idle} h · Prévision plus incertaine</p>` : '';
}

function projectionReview(plan) {
  if (!plan?.quality) return '';
  const {count,error,last,factor} = plan.quality;
  const adjustment=Math.round((factor-1)*100);
  const forecast=Number.isFinite(plan.predicted24)?`<b>${pct(plan.predicted24)} prévus dans 24 h</b>`:'';
  return `<section class="cycles review"><div class="q-row"><h2>Suivi des prévisions</h2>${forecast}</div>
    ${signalNote(plan.signal)}
    ${last?`<p>Le ${dateTime(last.at)} · ${pct(last.predicted)} prévus la veille, <b>${pct(last.observed)} observés</b></p>
      <small>Écart absolu moyen de ${pct(error)} du quota sur ${count} comparaison${count>1?'s':''} en six semaines${adjustment?' · Rythme ajusté de '+(adjustment>0?'+':'')+adjustment+' %':''}</small>`
    :'<small>La première comparaison apparaîtra après deux relevés à 24 h d’intervalle dans le même cycle, avec une prévision enregistrée.</small>'}
  </section>`;
}

function cycleHistory(cycles, expanded) {
  if (!cycles) return '';
  const stamp=t=>new Date(t).toLocaleString('fr-FR',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'});
  const row=c=>`<div class="cycle"><span>Fin le ${stamp(c.end)}</span><meter min="0" max="100" value="${c.remaining}" aria-label="Solde observé"></meter><b>${pct(c.remaining)}</b><small>Relevé le ${stamp(c.last)}</small></div>`;
  return `<section class="cycles"><h2>Cycles précédents</h2>
    <small>Dernier solde observé avant chaque recharge · Jusqu’à 12 mois d’historique</small>
    ${cycles.slice(0,4).map(row).join('') || '<p>Le premier cycle apparaîtra après la recharge.</p>'}
    ${cycles.length>4?`<details ${expanded?'open':''}><summary>Cycles plus anciens (${cycles.length-4})</summary>${cycles.slice(4).map(row).join('')}</details>`:''}
  </section>`;
}

function quotaStrip(item, which, valid, note, minimal) {
  const remaining = item ? `${Math.round(item.remaining)} % restants` : 'Indisponible';
  const f = item?.forecast;
  const estimate = !valid ? note : item.remaining === 0 ? 'Quota épuisé'
    : !f ? 'Projection en attente' : f.exhaustsAt ? `Épuisement prévisionnel le ${dateTime(f.exhaustsAt)}`
    : `Solde prévu à la recharge · ${Math.round(f.atReset)} %`;
  const stamp = time => new Date(time).toLocaleString('fr-FR',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'}).replace(',', '');
  const recharge = item?.resetsAt ? 'Recharge le '+dateTime(item.resetsAt) : 'Recharge inconnue';
  const short = valid && f?.exhaustsAt && item.remaining > 0 ? 'Fin prévue '+stamp(f.exhaustsAt)
    : valid && f && item.remaining > 0 ? 'Solde prévu '+Math.round(f.atReset)+' %' : estimate;
  return `<div class="strip q-row${minimal?' minimal':''}">
    <button data-view="side" class="strip-info" ${minimal ? 'title="'+estimate+' · '+recharge+'"' : ''}>
      <b>${logo}${which?'7 j':'5 h'} · ${remaining}</b>
      <b class="${paceColor(item)}">${valid ? paceLabel(item,true) : ''}</b>
      ${quotaTrack(item,valid)}
      <small><span>${short}</span>${item?.resetsAt?'<span>Recharge '+stamp(item.resetsAt)+'</span>':''}</small>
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

function chart(history, limits, which, days, compact, failed) {
  const key = which ? 's' : 'p', current = limits[which ? 'secondary' : 'primary'];
  const points = [...history];
  if (current && limits.fetchedAt) points.push({ t:limits.fetchedAt, [key]:current.remaining });
  const now = Date.now(), bins = quotaBuckets(points,key,now,days,compact?42:60);
  const measured = bins.filter(b=>b.value!==null);
  if (failed || measured.length < (days>30?1:2)) {
    const note = failed ? 'Historique indisponible. Réessaie dans un instant.' : measured.length ? 'Premier relevé disponible. Le graphique apparaîtra au prochain intervalle.' : 'Aucun relevé sur cette période.';
    return `<div class="q-empty">${note}</div>`;
  }
  const bars = bins.map(({time,value},i)=>{
    const label = dateTime(time)+' · '+(value===null?'Aucun relevé':Math.round(value)+' % restants');
    return `<button tabindex="${i===bins.length-1?0:-1}" aria-label="${label}" class="${value===null?'gap':''}"><i style="height:${value===null?100:Math.max(value,.7)}%"></i></button>`;
  }).join('');
  const axis = compact?'':[100,50,0].map((n,i)=>`<span class="tick" style="top:${i*50}%">${n} %</span>`).join('');
  const stamp = days===1 ? clock : t => new Date(t).toLocaleDateString('fr-FR',{day:'numeric',month:'short'});
  return `<div class="q-chart"><div class="plot" role="group" aria-label="Quota restant, navigation avec les flèches">${axis}${bars}</div>
    <div class="q-axis"><span>${days===1?'Il y a 24 h':days===365?'Il y a un an':'Il y a '+days+' j'}</span><span>${stamp(now-historySpan(now,days)/2)}</span><span>${stamp(now)}</span></div>
    <div class="readout" aria-live="polite">${measured.length<bins.length?'Hachures · aucun relevé':'Survole une barre pour voir le relevé'}</div></div>`;
}

export function createDashboard({ forecastLabel, onTab, onTheme }) {
  const native = Boolean(window.tdNative);
  document.documentElement.classList.toggle('native', native);
  const invoke = async (action,value=null) => native ? window.__TAURI_INTERNALS__.invoke('desktop',{action,value}) : null;
  let mode = 'hidden', tab = 'today', which = 1, days = 7;
  let limits = {status:'loading'}, history = [], historyError = false, previous, prefs = {};
  const alertState = {};
  let cycles, historyKey, historyRequest = 0;
  const historyDays = () => mode==='analysis' && days>30 ? days : 30;
  const cacheKey = () => JSON.stringify([limits.plan,historyDays()]);
  let lastCheck = 0, pending, started = false;
  const status = text => { $('#pref-status').textContent = text; };
  const problem = e => { console.error(e); status('Action Windows impossible. '+String(e)); };
  function renderLimits() {
    if (mode==='hidden') return;
    const mini = mode==='mini', side = mode==='side', full = mode==='analysis';
    const target = full ? $('#limits') : $('#compact');
    const active = [limits.primary,limits.secondary], selected = active[which];
    const valid = limits.status==='connected', note = valid?'':messages[limits.status]||'Service indisponible';
    const time = limits.fetchedAt ? (Date.now()-Date.parse(limits.fetchedAt)>86400000 ? dateTime(limits.fetchedAt):clock(limits.fetchedAt)) : '';
    if (full && tab === 'today') {
      $('#day-quota').innerHTML = todayCard(limits,note);
      return;
    }
    if (full && tab !== 'quotas') return;
    const single = active.filter(Boolean).length === 1;
    const gauges = active.map((item, i) => item || !single ? meter(item,i,mini,valid) : '').join('');
    const chooseWindow = compact => single
      ? '<small class="q-window">' + (which ? 'Quota 7 jours' : 'Quota 5 heures') + '</small>'
      : selector(which,compact);
    const projection = single && !mini && valid && selected
      ? '<div class="q-preview"><b>Projection</b>' + forecastLabel(selected) + '</div>' : '';
    const close = native ? button('hidden','close','Masquer') : '';
    const strip = native ? button('strip','strip','Afficher dans la barre des tâches') : '';
    const focus = target.contains(document.activeElement) ? document.activeElement : null;
    const oldIndex = Array.from(target.querySelectorAll('.plot button')).indexOf(focus);
    if (mode==='strip') {
      target.innerHTML = quotaStrip(selected, which, valid, note, prefs.minimal);
    } else if (mini) {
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
      const loaded=historyKey===cacheKey();
      target.innerHTML = `<div class="q-row quota-head"><div><h2>Quota restant</h2><p>Codex · ${days===1?'Dernières 24 heures':days===365?'12 derniers mois':days+' derniers jours'}</p></div><div class="tools">${chooseWindow(false)}${strip}</div></div>
        <div class="q-row current-quota"><div><strong class="${selected?.remaining<=20?'low':''}">${selected?Math.round(selected.remaining)+' %':'N/D'}</strong>
        <p>${selected?resetInfo(selected,which):valid?'Fenêtre indisponible':''}</p></div>
        <select id="q-period" aria-label="Période de l’historique">${[1,7,30,90,180,365].map(d=>'<option value="'+d+'" '+(days===d?'selected':'')+'>'+(d===1?'24 heures':d===365?'12 mois':d+' jours')+'</option>').join('')}</select></div>
        ${valid&&selected?'<div class="q-row balance-row"><b>'+paceLabel(selected,true)+'</b></div>'+quotaTrack(selected,true):''}
        ${note?'<p class="quota-note">'+note+'</p>':''}
        ${loaded||historyError?chart(history,limits,which,days,false,historyError):'<div class="q-empty">Chargement…</div>'}
        <div class="q-summary">${valid&&selected?forecastLabel(selected):''}<small>${time?'Dernier relevé à '+time:'Aucun relevé récent'}</small></div>
        ${which&&valid?projectionReview(selected?.plan):''}
        ${which&&loaded?cycleHistory(cycles??selected?.plan?.cycles,expanded):''}`;
    }
    if (full && limits.plan) {
      const caption = target.querySelector('.quota-head p');
      caption.textContent = caption.textContent.replace('Codex ·', 'Codex ' + limits.plan + ' ·');
    }
    if (oldIndex>=0) target.querySelectorAll('.plot button')[oldIndex]?.focus({preventScroll:true});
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
      lastHistory=Date.now();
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
          const warnings = window.tdStrip ? [] : quotaWarnings(previous,limits,prefs,alertState);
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
    document.body.dataset.view=next;
    $('#compact').hidden=next==='analysis'||next==='hidden';
    $('#tooltip').hidden=true;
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
    plot.querySelector('.readout').textContent=el.getAttribute('aria-label');
  }
  for(const name of ['pointerover','focusin']) document.addEventListener(name,e=>{
    const bar=e.target.closest('.plot button');
    if(bar)markBar(bar);
  });
  document.addEventListener('keydown',e=>{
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
  $('#more-filters').onclick=()=>{
    $('#advanced').hidden=!$('#advanced').hidden;
    $('#more-filters').setAttribute('aria-expanded',String(!$('#advanced').hidden));
  };
  document.addEventListener('change',e=>{
    if(e.target.id==='q-period'){
      days=Number(e.target.value);
      renderLimits();
      readHistory().then(renderLimits);
      $('#q-period').focus({preventScroll:true});
    }
  });
  $('#compact').addEventListener('pointerdown',e=>{
    if(native && e.button===0 && e.target.closest('.drag') && !e.target.closest('button')){
      invoke('drag').then(()=>invoke('save')).catch(problem);
    }
  });
  $('#rank-switch button').click();
  const accent = $('#accent');
  const applyAccent = value => {
    accent.value = ['blue','orange','violet'].includes(value) ? value : 'blue';
    document.documentElement.dataset.accent = accent.value;
  };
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
        display('analysis');
        $('#status').hidden=false;
        $('#status').textContent='Connexion à Windows indisponible';
      }
    } else display('analysis');
    started=true;
  }
  let lastTick = Date.now();
  function tick() {
    if (!started) return;
    const now = Date.now(), age = now-lastCheck;
    const resumed = now-lastTick>90000 || now<lastTick;
    lastTick = now;
    const hidden = mode==='hidden' || document.hidden;
    if (mode==='analysis' && tab==='settings' && !hidden) syncScreens().catch(problem);
    if (hidden && (!prefs.monitor || ['auth_expired','not_connected','not_applicable'].includes(limits.status))) return;
    const retry = limits.status==='network' || limits.status==='service';
    if (resumed || retry || age>=300000 || (!hidden && !window.tdStrip) || resetDue(now)) {
      refreshLimits();
    }
  }
  setInterval(tick,30000);
  window.addEventListener('online',tick);
  window.addEventListener('pageshow',tick);
  return { start, setTab, refreshLimits, active:()=>mode==='analysis' && tab!=='quotas', visible:()=>mode!=='hidden' };
}
