import { createDashboard, paceLabel, tokenParts, barAnnotation } from './dashboard.js';
const number = new Intl.NumberFormat('fr-FR');
const compact = new Intl.NumberFormat('fr-FR', { notation: 'compact', maximumFractionDigits: 1 });
const money = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 });
const shortMoney = (amount) => money.format(amount).replace(/US$/, '').trimEnd();
let modelColors = new Map();
let platformColors = new Map();
let projectColors = new Map();
const generalProjectRoot = /^[a-z]:\/users\/[^/]+(?:\/documents\/opencode(?:\/.*)?)?$/i;
const shortProject = (label) => {
  if (!label || label === 'Projet inconnu') return 'Projet inconnu';
  const normalized = String(label).replaceAll('\\', '/').replace(/\/+$/, ''), lower = normalized.toLowerCase();
  if (generalProjectRoot.test(lower)) return 'Général';
  const parts = normalized.split('/').filter(Boolean);
  return parts.length ? parts[parts.length - 1] : 'Projet inconnu';
};
const $ = (selector) => document.querySelector(selector);
const escape = (value) => String(value ?? '').replace(/[&<>'"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[char]);
const duration = (seconds) => seconds ? `${Math.floor(seconds / 3600)}h ${Math.floor(seconds % 3600 / 60)}m` : '-';
const metric = (label, value, note = '', title = '') => `<article class="metric"${title ? ` data-tip="${escape(title)}"` : ''}><label>${label}</label><strong>${value}</strong>${note ? `<small class="muted">${note}</small>` : ''}</article>`;
const readOpenPreference = (key, fallback = false) => {
  try {
    const value = localStorage.getItem(key);
    return value == null ? fallback : value === 'open';
  } catch { return fallback; }
};
const saveOpenPreference = (key, open) => { try { localStorage.setItem(key, open ? 'open' : 'closed'); } catch { /* preference remains session-only */ } };
function bindOpenPreference(selector, key, fallback = false) {
  const element = $(selector);
  if (!element) return;
  element.open = readOpenPreference(key, fallback);
  element.addEventListener('toggle', () => saveOpenPreference(key, element.open));
}
const agentsPanelPreferenceKey = 'usage-monitor-panel-agents';
const skillsPanelPreferenceKey = 'usage-monitor-panel-skills';
const systemAgentsPreferenceKey = 'usage-monitor-panel-system-agents';
let barTips = [];
function watchTips() {
  const tooltip = $('#tooltip');
  const moveTip = (event) => {
    const pad = 14, rect = tooltip.getBoundingClientRect();
    tooltip.style.left = `${Math.max(8, Math.min(event.clientX + pad, window.innerWidth - rect.width - 8))}px`;
    tooltip.style.top = `${Math.max(8, Math.min(event.clientY + pad, window.innerHeight - rect.height - 8))}px`;
  };
  document.addEventListener('mouseover', (event) => {
    const bar = event.target.closest('[data-bar]');
    const simple = event.target.closest('[data-tip]');
    if (!bar && !simple) return;
    if (bar) tooltip.innerHTML = barTips[Number(bar.dataset.bar)];
    else tooltip.textContent = simple.dataset.tip;
    tooltip.hidden = false;
    moveTip(event);
  });
  document.addEventListener('mousemove', (event) => { if (!tooltip.hidden) moveTip(event); });
  document.addEventListener('mouseout', (event) => {
    if (!event.relatedTarget || !event.relatedTarget.closest?.('[data-bar],[data-tip]')) tooltip.hidden = true;
  });
}
const themeMedia = window.matchMedia('(prefers-color-scheme: dark)');
const readTheme = () => {
  try { return ['light', 'dark', 'system'].includes(localStorage.getItem('usage-monitor-theme')) ? localStorage.getItem('usage-monitor-theme') : 'system'; } catch { return 'system'; }
};
let themePreference = readTheme();
function applyTheme(preference) {
  const dark = preference === 'dark' || (preference === 'system' && themeMedia.matches);
  if (preference === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = preference;
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = dark ? '#26342f' : '#f2f0e9';
  $('#theme').value = preference;
}
const modeLabel = () => 'Estimation API';
const value = (row) => {
  if ($('#metric').value === 'net') return Math.max(0, Number(row.total) - Number(row.cache_tokens || 0));
  return Number(row[$('#metric').value === 'cost' ? $('#cost-mode').value : 'total'] ?? 0);
};
const formatted = (amount) => $('#metric').value === 'cost' ? money.format(amount) : compact.format(amount);
const tokenThreshold = () => $('#metric').value === 'total' ? Math.max(0, Number($('#min-tokens')?.value) || 0) * 1e6 : 0;

const modelPalette = ['#217ce0', '#52a3fa', '#589cb3', '#6290c7', '#4271b2', '#91bdfa', '#3e969f', '#5680aa', '#517ddb', '#7da8d9', '#519bc7', '#445e97'];
const canonicalModel = (model) => String(model || 'Modèle inconnu').trim().toLowerCase().replace(/\s+/g, ' ');
const knownModelColors = new Map([
  ['codex-auto-review', modelPalette[0]],
  ['gpt-6.3-astra', '#328ef0'],
  ['gpt-6.2-sol', '#7ebdfb'],
  ['gpt-5.3-codex', modelPalette[1]],
  ['gpt-5.4', modelPalette[2]],
  ['gpt-5.4-mini', modelPalette[3]],
  ['gpt-5.5', modelPalette[4]],
  ['gpt-5.6-luna', modelPalette[5]],
  ['gpt-5.6-sol', modelPalette[6]],
  ['gpt-5.6-terra', modelPalette[7]],
  ['mimo-v2.5-free', modelPalette[8]],
  ['muse-spark-1.2-contributor-free', modelPalette[9]],
  ['muse-spark-1.3-contributor-free', modelPalette[10]],
  ['nemotron-3-ultra-free', modelPalette[11]],
]);
function stableColorIndex(value, size) {
  let hash = 2166136261;
  for (const character of canonicalModel(value)) { hash ^= character.charCodeAt(0); hash = Math.imul(hash, 16777619); }
  return (hash >>> 0) % size;
}
function modelColor(model) {
  const key = canonicalModel(model);
  return knownModelColors.get(key) || modelPalette[stableColorIndex(key, modelPalette.length)];
}
function hue(index, count, offset) { return `hsl(${Math.round((offset + index * 360 / Math.max(count, 1)) % 360)} 68% 62%)`; }
function makeColors(data) {
  const models = [...new Set(data.options.filter((row) => row.model).map((row) => row.model))].sort();
  const platforms = [...new Set(data.options.map((row) => row.platform))].filter(Boolean).sort();
  const projects = [...new Set(data.projects.map((row) => shortProject(row.label)))].sort();
  const savedColors = new Map((data.pricing || []).filter((row) => row.color).map((row) => [canonicalModel(row.model), row.color]));
  modelColors = new Map(models.map((key) => [canonicalModel(key), savedColors.get(canonicalModel(key)) || modelColor(key)]));
  platformColors = new Map(platforms.map((key, index) => [key, hue(index, platforms.length, 210)]));
  projectColors = new Map(projects.map((key, index) => [key, hue(index, projects.length, 280)]));
}
function colorFor(row, kind = 'model') {
  if (kind === 'agent') return row.label === 'Codex Desktop' ? 'var(--accent)' : row.label === 'Codex · sous-agent' ? 'var(--violet)' : modelColor(row.label);
  if (kind === 'platform') return platformColors.get(row.label || row.platform) || '#70e1c8';
  if (kind === 'project') return projectColors.get(row.label) || '#70e1c8';
  return modelColors.get(canonicalModel(row.model || row.label)) || '#70e1c8';
}
function colorInputValue(color) {
  const match = String(color || '').match(/^hsl\(\s*(\d+)\s+([\d.]+)%\s+([\d.]+)%\s*\)$/i);
  if (!match) return /^#[\da-f]{6}$/i.test(color) ? color : '#70e1c8';
  const h = Number(match[1]) / 360, s = Number(match[2]) / 100, l = Number(match[3]) / 100;
  const hue = (n) => { const k = (n + h * 12) % 12; return l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)); };
  return `#${[hue(0), hue(8), hue(4)].map((channel) => Math.round(channel * 255).toString(16).padStart(2, '0')).join('')}`;
}
function mergeByModel(rows) {
  const merged = new Map();
  for (const row of rows) {
    const label = row.label || row.model || 'Modèle inconnu';
    const current = merged.get(label) || { ...row, label, total: 0, cache_tokens: 0, missing: 0, api_cost: 0, paid_cost: 0 };
    current.total += Number(row.total) || 0;
    current.cache_tokens += Number(row.cache_tokens) || 0;
    current.missing += Number(row.missing) || 0;
    current.api_cost += Number(row.api_cost) || 0;
    current.paid_cost += Number(row.paid_cost) || 0;
    merged.set(label, current);
  }
  return [...merged.values()].sort((a, b) => value(b) - value(a));
}
function setPeriod() {
  const custom = $('#period').value === 'custom';
  for (const input of [$('#from'), $('#to')]) {
    input.disabled = !custom;
    input.parentElement.hidden = !custom;
  }
  if (!custom) { $('#from').value = ''; $('#to').value = ''; }
}
function filterQuery() {
  const query = new URLSearchParams();
  if ($('#sessions-panel').open) query.set('conversations', '1');
  for (const key of ['platform', 'agent', 'model', 'project', 'from', 'to']) if ($(`#${key}`).value) query.set(key, $(`#${key}`).value);
  if ($('#period').value !== 'custom') query.set('period', $('#period').value);
  const activityRange = selectedActivityRange();
  query.set('activityPeriod', activityUnit);
  query.set('activityFrom', activityRange.start); query.set('activityTo', activityRange.end);
  const agentsRange = selectedAgentsRange();
  query.set('agentsFrom', agentsRange.start); query.set('agentsTo', agentsRange.end);
  return query;
}
const dateOnly = (date) => date.toISOString().slice(0, 10);
const addDays = (value, days) => { const date = new Date(`${value}T00:00:00Z`); date.setUTCDate(date.getUTCDate() + days); return dateOnly(date); };
const mondayOf = (date) => { const value = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate())); value.setUTCDate(value.getUTCDate() - (value.getUTCDay() + 6) % 7); return dateOnly(value); };
const currentActivityWeek = () => { const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(new Date()); const start = mondayOf(new Date(today + 'T12:00:00')); return { start, end: addDays(start, 6) }; };
const activityPreferenceKey = 'usage-monitor-activity-week';
const skillsLimitPreferenceKey = 'usage-monitor-skills-limit';
const modelLimitPreferenceKey = 'usage-monitor-models-limit';
const projectLimitPreferenceKey = 'usage-monitor-projects-limit';
const normalizeDisplayLimit = (value, fallback = 5) => Math.min(100, Math.max(1, Math.round(Number(value) || fallback)));
const readDisplayLimit = (key, fallback = 5) => { try { return normalizeDisplayLimit(localStorage.getItem(key), fallback); } catch { return fallback; } };
let skillsLimit = readDisplayLimit(skillsLimitPreferenceKey);
let modelLimit = readDisplayLimit(modelLimitPreferenceKey);
let projectLimit = readDisplayLimit(projectLimitPreferenceKey, 4);
const readActivityWeek = () => { try { const value = sessionStorage.getItem(activityPreferenceKey); return /^\d{4}-\d{2}-\d{2}$/.test(value || '') ? value : null; } catch { return null; } };
let activityWeekStart = readActivityWeek() || currentActivityWeek().start;
let activityFollowsCurrent = !readActivityWeek();
function saveActivityWeek() { try { activityFollowsCurrent ? sessionStorage.removeItem(activityPreferenceKey) : sessionStorage.setItem(activityPreferenceKey, activityWeekStart); } catch {} }
let activityUnit = 'week';
let activityMonth = null;
function parisToday() {
  return new Intl.DateTimeFormat('en-CA', {timeZone:'Europe/Paris'}).format(new Date());
}
function monthStart(day, offset = 0) {
  const d = new Date(day.slice(0, 7) + '-01T12:00:00Z');
  d.setUTCMonth(d.getUTCMonth() + offset);
  return dateOnly(d);
}
function selectedActivityRange() {
  if (activityUnit === 'month') {
    const start = activityMonth || monthStart(parisToday());
    return {start, end: addDays(monthStart(start, 1), -1)};
  }
  return { start: activityWeekStart, end: addDays(activityWeekStart, 6) };
}
function formatActivityDate(value) { return new Date(`${value}T00:00:00Z`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }); }
function renderActivityControls(range) {
  const monthly = activityUnit === 'month';
  const selected = range || selectedActivityRange();
  const current = monthly ? monthStart(parisToday()) : currentActivityWeek().start;
  $('#activity-range').textContent = monthly
    ? new Date(`${selected.start}T12:00:00Z`).toLocaleDateString('fr-FR',{month:'long',year:'numeric',timeZone:'UTC'}) + ' · jours de la semaine cumulés'
    : `${formatActivityDate(selected.start)} au ${formatActivityDate(selected.end)}`;
  $('#activity-next').disabled = selected.start >= current;
  $('#activity-current').disabled = selected.start === current;
  $('#activity-current').textContent = monthly ? 'Ce mois' : 'Cette semaine';
  $('#activity-prev').setAttribute('aria-label', monthly ? 'Mois précédent' : 'Semaine précédente');
  $('#activity-next').setAttribute('aria-label', monthly ? 'Mois suivant' : 'Semaine suivante');
  for (const button of document.querySelectorAll('[data-period]')) button.setAttribute('aria-pressed',String(button.dataset.period === activityUnit));
}
const agentsPreferenceKey = 'usage-monitor-agents-week';
const readAgentsWeek = () => { try { const value = sessionStorage.getItem(agentsPreferenceKey); return /^\d{4}-\d{2}-\d{2}$/.test(value || '') ? value : null; } catch { return null; } };
let agentsWeekStart = readAgentsWeek() || currentActivityWeek().start;
let agentsFollowCurrent = !readAgentsWeek();
function saveAgentsWeek() { try { agentsFollowCurrent ? sessionStorage.removeItem(agentsPreferenceKey) : sessionStorage.setItem(agentsPreferenceKey, agentsWeekStart); } catch {} }
function selectedAgentsRange() { return { start: agentsWeekStart, end: addDays(agentsWeekStart, 6) }; }
function renderAgentsControls(range) {
  const current = currentActivityWeek(), selected = range || selectedAgentsRange();
  if ($('#agents-range')) $('#agents-range').textContent = `${formatActivityDate(selected.start)} → ${formatActivityDate(selected.end)}`;
  if ($('#agents-next')) $('#agents-next').disabled = selected.start >= current.start;
  if ($('#agents-current')) $('#agents-current').disabled = selected.start === current.start;
}
function renderDonut(id, totalId, rows, target) {
  const minimum = tokenThreshold();
  const overallTotal = rows.reduce((sum, row) => sum + value(row), 0);
  const positive = rows.filter((row) => value(row) > 0).sort((a, b) => value(b) - value(a));
  const usable = positive.filter((row) => (Number(row.total) || 0) >= minimum);
  const limit = target === 'model' ? modelLimit : target === 'project' ? projectLimit : null;
  const visible = limit ? usable.slice(0, limit) : usable;
  const remainder = positive.filter((row) => !visible.includes(row));
  const chartRows = [...visible];
  if (remainder.length) chartRows.push({ label: 'Autres', other: true,
    [$('#metric').value === 'cost' ? $('#cost-mode').value : 'total']: remainder.reduce((sum, row) => sum + value(row), 0) });
  const total = overallTotal;
  const totalEl = $(`#${totalId}`);
  if (totalEl) totalEl.textContent = formatted(overallTotal);
  const limitSummary = $(`#${target}-limit-summary`);
  if (limitSummary) limitSummary.textContent = `${number.format(Math.min(limit || usable.length, usable.length))}/${number.format(usable.length)}`;
  if (!total) {
    const empty = $('#metric').value === 'net' ? 'Aucun token hors cache.' : rows.some((row) => row.total > 0) ? 'Aucun coût chiffré sur la période.' : 'Aucune activité sur la période.';
    $(`#${id}`).innerHTML = `<span class="muted">${empty}</span>`;
    return;
  }
  const current = $(`#${target}`)?.value || '';
  const legend = chartRows.map((row) => {
    const share = value(row) / total * 100;
    const label = target === 'project' && !row.other ? shortProject(row.label) : row.label;
    const active = current && current === row.label;
    const title = active ? 'Retirer le filtre' : `Filtrer par ${row.label}`;
    const attrs = row.other ? 'class="legend-other"' : `data-filter="${target}" data-value="${escape(row.label)}" aria-pressed="${Boolean(active)}" class="${active?'active':''}" data-tip="${escape(title)}"`;
    const tag = row.other ? 'div' : 'button';
    return `<${tag} ${attrs}><label>${escape(label)}</label><div class="rank-line"><i style="width:${share}%;${target==='model'&&!row.other?'background:'+colorFor(row):''}"></i></div><small>${formatted(value(row))}</small><b>${share.toLocaleString('fr-FR',{maximumFractionDigits:1})} %</b></${tag}>`;
  }).join('');
  const clearHint = current && usable.length === 1 && usable[0].label === current ? `<button class="legend-clear" data-clear="${target}" data-tip="Revenir à tous les ${target === 'model' ? 'modèles' : target === 'project' ? 'projets' : target === 'agent' ? 'agents' : 'plateformes'}">↺ Tous</button>` : '';
  $(`#${id}`).innerHTML = `<div class="legend">${legend}${clearHint}</div>`;
  $(`#${id}`).querySelectorAll('button[data-filter]').forEach((button) => button.onclick = () => {
    const isActive = button.classList.contains('active');
    const input = $(`#${button.dataset.filter}`);
    input.value = isActive ? '' : button.dataset.value;
    if (target === 'platform') input.dispatchEvent(new Event('input'));
    else load();
  });
  const clearBtn = $(`#${id}`).querySelector('[data-clear]');
  if (clearBtn) clearBtn.onclick = () => { if (target === 'platform') $('#agent').value = ''; $(`#${clearBtn.dataset.clear}`).value = ''; load(); };
}
function chartBucket(day, granularity) {
  if (granularity === 'month') return day.slice(0, 7);
  if (granularity !== 'week') return day;
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
  return date.toISOString().slice(0, 10);
}
function groupChartDays(days, granularity) {
  const grouped = new Map();
  for (const day of days) {
    const key = chartBucket(day.day, granularity);
    const current = grouped.get(key) || { day: key, series: [] };
    current.series.push(...day.series);
    grouped.set(key, current);
  }
  return [...grouped.values()].map((day) => ({ ...day, series: mergeByModel(day.series) }));
}
function renderChart(days, range, pricing = []) {
  const selected = $('#chart-granularity').value;
  const granularity = selected !== 'auto' ? selected : days.length > 100 ? 'month' : days.length > 31 ? 'week' : 'day';
  days = groupChartDays(days, granularity);
  const isTokens = $('#metric').value !== 'cost';
  // bougies tokens : moins chers en bas (column-reverse => premier segment en bas)
  const inputPrice = new Map(pricing.map((row) => [row.model, Number(row.input_usd_per_million) || 0]));
  const outputPrice = new Map(pricing.map((row) => [row.model, Number(row.output_usd_per_million) || 0]));
  const cachedPrice = new Map(pricing.map((row) => [row.model, Number(row.cached_input_usd_per_million) || 0]));
  const priceOf = (row) => inputPrice.get(row.model || row.label) ?? 0;
  const outputOf = (row) => outputPrice.get(row.model || row.label) ?? 0;
  const cachedOf = (row) => cachedPrice.get(row.model || row.label) ?? 0;
  const chartName = (row) => String(row.model || row.label || '');
  if (isTokens) days = days.map((day) => ({ ...day, series: [...day.series].sort((a, b) => priceOf(a) - priceOf(b) || cachedOf(a) - cachedOf(b) || outputOf(a) - outputOf(b) || chartName(a).localeCompare(chartName(b))) }));
  const totals = days.map((day) => day.series.reduce((sum, row) => sum + value(row), 0));
  const rawMax = Math.max(...totals, 0), magnitude = 10 ** Math.floor(Math.log10(rawMax || 1));
  const max = Math.ceil(rawMax / magnitude * 4) / 4 * magnitude || 1;
  const ticks = [max, max * .75, max * .5, max * .25, 0];
  const granularityLabel = { day: 'jour', week: 'semaine', month: 'mois' }[granularity];
  $('#daily-title').textContent = `${$('#metric').value === 'cost' ? modeLabel() : $('#metric').value === 'net' ? 'Tokens hors cache' : 'Tokens'} par ${granularityLabel}`;
  $('#chart-annotation').textContent = days.some((day) => day.series.some((row) => row.missing)) ? '* Tarifs incomplets' : isTokens ? 'Coût API au-dessus' : 'Tokens au-dessus';
  $('#daily-range').textContent = `${range.start} au ${range.end}`;
  const plot = $('#chart .chart-plot');
  const rangeKey = [range.start, range.end, granularity].join('/');
  const scroll = plot?.dataset.range === rangeKey && plot.scrollWidth > plot.clientWidth + 1
    ? plot.scrollWidth - plot.clientWidth - plot.scrollLeft : 0;
  let columnWidth = 52;
  const models = new Map();
  barTips = [];
  const bars = days.map((day, index) => {
    const rows = day.series.filter((row) => value(row) > 0);
     const apiRows = day.series.filter((row) => row.api_cost != null), apiTotal = apiRows.reduce((sum, row) => sum + Number(row.api_cost), 0);
     const tokenTotal = isTokens ? totals[index] : day.series.reduce((sum, row) => sum + Number(row.total || 0), 0);
     const missing = day.series.some((row) => row.missing > 0);
     const apiValue = missing && !apiTotal ? 'N/D' : shortMoney(apiTotal) + (missing ? '*' : '');
     const tipName = (row) => String(row.model || row.label || '');
      const tipOrdered = [...rows].sort((a, b) => priceOf(b) - priceOf(a) || cachedOf(b) - cachedOf(a) || outputOf(b) - outputOf(a) || tipName(a).localeCompare(tipName(b)));
     const tipText = tipOrdered.map((row) => `${row.model}: ${formatted(value(row))}`).join('\n') || 'Aucune activité';
     const tipRows = tipOrdered.map((row) => `<span class="tip-row"><i class="dot" style="background:${colorFor(row)}"></i><label>${escape(row.model || row.label)}</label><small>${escape(formatted(value(row)))}</small></span>`).join('') || '<span class="muted">Aucune activité</span>';
     const tipFoot = `${isTokens && tokenTotal ? `<span class="tip-foot">Total : ${escape(compact.format(tokenTotal))}</span>` : ''}${isTokens && apiRows.length ? `<span class="tip-foot">Estimation API : ${escape(apiValue)}${missing ? ' (tarifs incomplets)' : ''}</span>` : ''}`;
     barTips.push(`<b class="tip-day">${escape(day.day)}</b>${tipRows}${tipFoot}`);
     for (const row of rows) models.set(row.model || row.label, colorFor(row));
     const height = totals[index] / max * 100;
     const label = granularity === 'month' ? day.day : day.day.slice(5).split('-').reverse().join('/');
     const topLabel = barAnnotation(isTokens, tokenTotal, apiValue);
     columnWidth = Math.max(columnWidth, 16 + topLabel.length * 5.5);
      return `<div class="bar${rows.length ? '' : ' empty'}" style="--bar-height:${height}%" aria-label="${escape(`${day.day}\n${tipText}`)}" data-bar="${index}">${topLabel ? `<b class="bar-api">${topLabel}</b>` : ''}${rows.map((row) => `<i class="bar-segment" style="height:${value(row) / max * 100}%;background:${colorFor(row)}"></i>`).join('')}<span>${label}</span></div>`;
  }).join('');
  $('#chart').innerHTML = `<div class="chart-axis">${ticks.map((tick) => `<span>${isTokens ? compact.format(tick) : money.format(tick)}</span>`).join('')}</div>
    <div class="chart-plot" tabindex="0" aria-label="Historique par ${granularityLabel}">
    <div class="chart-canvas" style="min-width:${Math.ceil(columnWidth * days.length)}px">
    <div class="chart-grid">${ticks.map(() => '<i></i>').join('')}</div><div class="chart-bars">${bars}</div></div></div>`;
  const viewport = $('#chart .chart-plot');
  viewport.dataset.range = rangeKey;
  viewport.scrollLeft = viewport.scrollWidth - viewport.clientWidth - scroll;
  $('#chart-models').innerHTML = [...models].map(([label,color]) =>
    `<span><i class="dot" style="background:${color}"></i>${escape(label)}</span>`).join('');
}
function renderAgentDaily(days = [], range = null) {
  const el = $('#agent-daily');
  if (!el) return;
  if ($('#agents-range') && range) $('#agents-range').textContent = `${range.start} au ${range.end}`;
  const totals = new Map(), cells = new Map();
  for (const day of days) for (const row of day.agents || []) {
    const current = totals.get(row.agent) || { calls: 0, workedSeconds: 0, system: Boolean(row.system) };
    current.calls += Number(row.calls || 0);
    current.workedSeconds += Number(row.workedSeconds || 0);
    current.system ||= Boolean(row.system);
    totals.set(row.agent, current);
    cells.set(`${day.day}\u0000${row.agent}`, row);
  }
  const totalWorkedSeconds = days.reduce((sum, day) => sum + Number(day.workedSeconds || 0), 0);
  const totalInvocations = [...totals.values()].reduce((sum, value) => sum + value.calls, 0);
  const allAgents = [...totals.keys()].sort((a, b) => totals.get(b).workedSeconds - totals.get(a).workedSeconds || totals.get(b).calls - totals.get(a).calls || a.localeCompare(b));
  if ($('#agents-summary')) $('#agents-summary').textContent = `Temps actif estimé : ${duration(totalWorkedSeconds)} · ${number.format(totalInvocations)} appel${totalInvocations === 1 ? '' : 's'} · ${number.format(allAgents.length)} agent${allAgents.length === 1 ? '' : 's'}`;
  $('#agents-unit').disabled = !allAgents.length;
  if (!allAgents.length) { el.innerHTML = '<p class="muted agent-empty">Aucune activité sur la période.</p>'; return; }
  function paintAgentRows() {
    const calls = $('#agents-unit').value === 'calls';
    const amount = row => (calls ? row?.calls : row?.workedSeconds) || 0;
    const value = row => {
      if (calls) return number.format(amount(row));
      const minutes = Math.floor(amount(row)/60);
      if (minutes < 60) return minutes ? minutes + ' min' : amount(row) ? '< 1 min' : '·';
      return Math.floor(minutes/60) + ' h ' + String(minutes%60).padStart(2,'0');
    };
    const overall = days.map(day => ({
      workedSeconds: day.workedSeconds,
      calls: day.agents.reduce((sum, row) => sum + Number(row.calls || 0), 0)
    }));
    const max = Math.max(1, ...overall.map(amount), ...[...cells.values()].map(amount));
    const dayLabel = day => new Date(`${day}T12:00:00Z`).toLocaleDateString('fr-FR', {weekday:'short',day:'numeric',timeZone:'UTC'}).replace('.', '');
    const header = days.map(day => `<th scope="col">${dayLabel(day.day)}</th>`).join('');
    const row = (agent, total, series, color) => {
      const blocks = series.map((item, i) => {
        const description = `${agent} · ${dayLabel(days[i].day)} · ${duration(item?.workedSeconds)} · ${number.format(item?.calls||0)} appel${item?.calls===1?'':'s'}`;
        return `<td data-tip="${escape(description)}" aria-label="${escape(description)}">${item ? value(item) : '·'}
          <span class="agent-track"><i style="width:${Math.min(100,amount(item)*100/max)}%"></i></span></td>`;
      }).join('');
      return `<tr style="--agent-color:${color}"><th scope="row">${escape(agent)}</th>${blocks}<td class="agent-sum">${value(total)}</td></tr>`;
    };
    const agentRow = agent => row(agent, totals.get(agent), days.map(day => cells.get(`${day.day}\u0000${agent}`)), colorFor({label:agent}, 'agent'));
    const system = allAgents.filter(agent => totals.get(agent).system);
    const systemOpen = readOpenPreference(systemAgentsPreferenceKey);
    const systemBlock = system.length ? `<tbody><tr><th colspan="${days.length+2}"><button type="button" aria-expanded="${systemOpen}" aria-controls="system-rows" id="toggle-system">Agents système · ${system.length}</button></th></tr></tbody>
      <tbody id="system-rows" ${systemOpen?'':'hidden'}>${system.map(agentRow).join('')}</tbody>` : '';
    el.innerHTML = `<div class="agent-table-wrap"><table class="agent-week" aria-label="${calls?'Appels par agent':'Durée active estimée par agent'}">
      <thead><tr><th scope="col">Agent</th>${header}<th scope="col">Total</th></tr></thead>
      <tbody>${allAgents.filter(agent => !totals.get(agent).system).map(agentRow).join('')}</tbody>
      ${systemBlock}<tfoot>${row(calls?'Tous les appels':'Temps actif', {workedSeconds:totalWorkedSeconds, calls:totalInvocations}, overall, 'var(--accent)')}</tfoot></table></div>
      ${calls?'':'<p class="muted agent-note">Le temps actif compte une seule fois les périodes où plusieurs agents travaillent en parallèle.</p>'}`;
    if (system.length) $('#toggle-system').onclick = () => {
      const open = $('#system-rows').hidden;
      $('#system-rows').hidden = !open;
      $('#toggle-system').setAttribute('aria-expanded', String(open));
      saveOpenPreference(systemAgentsPreferenceKey, open);
    };
  }
  $('#agents-unit').onchange = paintAgentRows;
  paintAgentRows();
}
const relative = (value) => {
  if (!value) return null;
  const seconds = Math.max(0, Math.round((Date.now() - new Date(value).getTime()) / 1000));
  if (seconds < 60) return 'à l’instant';
  if (seconds < 3600) return `il y a ${Math.floor(seconds / 60)} min`;
  if (seconds < 86400) return `il y a ${Math.floor(seconds / 3600)} h`;
  return `il y a ${Math.floor(seconds / 86400)} j`;
};
function renderSkillDaily(days = [], range = null, source = { status: 'loading' }) {
  const el = $('#skill-daily');
  if (!el) return;
  if (typeof source === 'string') source = { status: source };
  if ($('#skills-range') && range) $('#skills-range').textContent = `${range.start} au ${range.end}`;
  const cacheLabel = source.cacheAvailable ? `Cache local · ${number.format(source.eventCount || 0)} événements` : 'Aucun cache local';
  const freshness = relative(source.lastImportedAt);
  if ($('#skills-source-meta')) {
    const state = source.status === 'loading' ? 'Actualisation en cours' : source.status === 'stale' ? 'Actualisation à vérifier' : source.status === 'error' ? 'Dernière actualisation échouée' : source.status === 'connected' ? 'Source OpenCode connectée' : 'Source OpenCode indisponible';
    $('#skills-source-meta').textContent = `${state} · ${cacheLabel}${freshness ? ` · ${freshness}` : ''}`;
  }
  if (source.status === 'loading' && !source.cacheAvailable) {
    if ($('#skills-summary')) $('#skills-summary').textContent = 'Actualisation OpenCode en cours';
    el.innerHTML = '<p class="muted agent-empty">Collecte des appels skills OpenCode en cours…</p>';
    return;
  }
  if (!['connected', 'loading', 'stale'].includes(source.status)) {
    if ($('#skills-summary')) $('#skills-summary').textContent = 'Source OpenCode indisponible';
    el.innerHTML = '<p class="muted agent-empty">Source OpenCode indisponible pour le moment.</p>';
    return;
  }
  const totals = new Map(), counts = new Map(), byAgent = new Map();
  for (const day of days) for (const row of day.skills || []) {
    totals.set(row.skill, (totals.get(row.skill) || 0) + Number(row.activations || 0));
    const key = `${day.day}\u0000${row.skill}`;
    counts.set(key, (counts.get(key) || 0) + Number(row.activations || 0));
    const agents = byAgent.get(row.skill) || new Map();
    agents.set(row.agent, (agents.get(row.agent) || 0) + Number(row.activations || 0));
    byAgent.set(row.skill, agents);
  }
  const skills = [...totals.keys()].sort((a, b) => totals.get(b) - totals.get(a) || a.localeCompare(b));
  const totalActivations = [...totals.values()].reduce((sum, value) => sum + value, 0);
  const visibleSkills = skills.slice(0, skillsLimit);
  if ($('#skills-limit')) $('#skills-limit').value = String(skillsLimit);
  if ($('#skills-summary')) $('#skills-summary').textContent = `${number.format(totalActivations)} appel${totalActivations === 1 ? '' : 's'} explicite${totalActivations === 1 ? '' : 's'} · ${number.format(skills.length)} skill${skills.length === 1 ? '' : 's'} · affichage ${number.format(visibleSkills.length)}`;
  if (!skills.length) { el.innerHTML = '<p class="muted agent-empty">Aucun appel explicite au tool skill sur cette période.</p>'; return; }
  const dayLabel = (day) => new Date(`${day}T00:00:00Z`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', timeZone: 'UTC' }).replace('.', '');
  const header = days.map((day) => `<th scope="col">${escape(dayLabel(day.day))}</th>`).join('');
  const rows = visibleSkills.map((skill) => { const agents = [...(byAgent.get(skill)?.entries() || [])].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])); const breakdown = agents.map(([agent, count]) => `<span class="skill-agent"><b>${escape(agent)}</b> ${number.format(count)}</span>`).join(''); return `<tr><th scope="row"><span class="skill-name">${escape(skill)}</span><span class="skill-agents">${breakdown}</span></th>${days.map((day) => { const count = counts.get(`${day.day}\u0000${skill}`) || 0; return `<td>${count ? number.format(count) : '<span class="agent-zero">-</span>'}</td>`; }).join('')}<td class="agent-total">${number.format(totals.get(skill))}</td></tr>`; }).join('');
  el.innerHTML = `<div class="agent-table-wrap"><table class="agent-table skill-table"><thead><tr><th scope="col">Skill · agent</th>${header}<th scope="col">Total</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}
const activityDayNames = ['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi', 'Dimanche'];
function heatRoundUnit(value) { return 10 ** Math.max(0, Math.floor(Math.log10(Math.max(value, 1))) - 1); }
function heatRoundCeil(value) { const unit = heatRoundUnit(value); return Math.ceil(value / unit) * unit; }
function heatThresholds(cells) {
  const values = cells.map((cell) => Number(cell.total) || 0).filter((value) => value > 0).sort((a, b) => a - b);
  if (!values.length) return [1, 2, 3, 4];
  const raw = [0.2, 0.4, 0.6, 0.8].map((percentile) => values[Math.min(values.length - 1, Math.ceil(values.length * percentile) - 1)]);
  const thresholds = [];
  for (const value of raw) {
    let threshold = heatRoundCeil(value), previous = thresholds.at(-1) || 0;
    if (threshold <= previous) threshold = heatRoundCeil(previous + heatRoundUnit(previous));
    thresholds.push(threshold);
  }
  return thresholds;
}
function formatHeatValue(value) {
  if (value >= 1e9) return `${value / 1e9} Md`;
  if (value >= 1e6) return `${value / 1e6} M`;
  if (value >= 1e3) return `${value / 1e3} k`;
  return number.format(value);
}
function renderActivityHeatmap(cells = [], activityVersion = 0, activityRange = null) {
  const el = $('#activity-heatmap'), summary = $('#activity-summary'), legend = $('#activity-legend');
  if (!el) return;
  renderActivityControls(activityRange);
  if (activityVersion !== 3 || !Array.isArray(cells) || cells.length !== 168) {
    el.innerHTML = '<p class="muted activity-empty">Redémarre l’application pour actualiser l’historique horaire.</p>';
    if (summary) summary.textContent = 'Version serveur à actualiser';
    return;
  }
  const values = cells.map((cell) => Number(cell.total) || 0), max = Math.max(...values, 0);
  if (legend) legend.innerHTML = '';
  if (!max) { el.innerHTML = '<p class="muted activity-empty">Aucune activité sur la période.</p>'; if (summary) summary.textContent = 'Tokens utilisés · Europe/Paris'; return; }
  const thresholds = heatThresholds(cells);
  const peakIndex = values.indexOf(max), peak = cells[peakIndex];
  const hourTotals = Array.from({ length: 24 }, (_, hour) => ({ hour, total: 0, sessions: 0 }));
  for (const cell of cells) { hourTotals[cell.hour].total += Number(cell.total) || 0; hourTotals[cell.hour].sessions += Number(cell.sessions) || 0; }
  const hourPeak = hourTotals.reduce((best, cell) => cell.total > best.total ? cell : best, hourTotals[0]);
  const dayTotals = activityDayNames.map((day, dayIndex) => cells.slice(dayIndex * 24, dayIndex * 24 + 24).reduce((total, cell) => ({
    day,
    dayIndex,
    total: total.total + (Number(cell.total) || 0),
    sessions: total.sessions + (Number(cell.sessions) || 0),
  }), { day, dayIndex, total: 0, sessions: 0 }));
  const periodTotal = dayTotals.reduce((total, day) => ({ total: total.total + day.total, sessions: total.sessions + day.sessions }), { total: 0, sessions: 0 });
  const dayTotalThresholds = heatThresholds(dayTotals);
  const hourTotalThresholds = heatThresholds(hourTotals);
  const heatLegend = (label, scale) => `<strong class="activity-legend-section">${label}</strong><i class="heat-empty"></i><span>0</span>${scale.map((threshold, index) => `<i class="heat-level-${index + 1}"></i><span>≤ ${formatHeatValue(threshold)}</span>`).join('')}<i class="heat-level-5"></i><span>> ${formatHeatValue(scale[scale.length - 1])}</span>`;
  if (legend) legend.innerHTML = heatLegend('Cellules', thresholds);
  if (summary) summary.textContent = `Pic jour : ${activityDayNames[peak.dayIndex]} ${String(peak.hour).padStart(2, '0')} h · ${compact.format(max)} tokens · Pic horaire : ${String(hourPeak.hour).padStart(2, '0')} h · ${compact.format(hourPeak.total)} tokens`;
  const hourLabels = Array.from({ length: 24 }, (_, hour) => `<span class="activity-hour">${hour % 6 === 0 ? `${String(hour).padStart(2, '0')} h` : ''}</span>`).join('');
  const renderCell = (cell, label, scale, extraClass = '') => {
    const value = Number(cell.total) || 0, level = value ? Math.min(5, scale.findIndex((threshold) => value <= threshold) + 1 || 5) : 0;
    return `<span class="heat-cell heat-level-${level}${extraClass}" role="img" aria-label="${escape(label)}" data-tip="${escape(label)}"></span>`;
  };
  const rows = activityDayNames.map((day, dayIndex) => {
    const dayTotal = dayTotals[dayIndex];
    const row = cells.slice(dayIndex * 24, dayIndex * 24 + 24).map((cell) => {
      const label = `${day} ${String(cell.hour).padStart(2, '0')} h : ${compact.format(Number(cell.total) || 0)} tokens · ${number.format(cell.sessions)} session${cell.sessions === 1 ? '' : 's'}`;
      return renderCell(cell, label, thresholds);
    }).join('');
    const label = `${day} · total : ${compact.format(dayTotal.total)} tokens`;
    return `<span class="activity-day">${day}</span>${row}${renderCell(dayTotal, label, dayTotalThresholds, ' activity-day-total-cell')}`;
  }).join('');
  const totalRow = hourTotals.map((cell) => renderCell(cell, `${String(cell.hour).padStart(2, '0')} h · total : ${compact.format(cell.total)} tokens`, hourTotalThresholds, ' activity-total-cell')).join('');
  const periodLabel = `Total période : ${compact.format(periodTotal.total)} tokens`;
  el.innerHTML = `<div class="activity-grid"><span class="activity-corner"></span>${hourLabels}<span class="activity-total-hour">Total</span>${rows}<span class="activity-total-day">Total</span>${totalRow}${renderCell(periodTotal, periodLabel, hourTotalThresholds, ' activity-total-cell')}</div>`;
}
function renderAdtention(balance) {
  const el = $('#adtention-earnings');
  if (!el || !balance?.available) { if (el) el.hidden = true; return; }
  el.hidden = false;
  const note = balance.billableImpressions == null ? '' : `${number.format(balance.billableImpressions)} impressions rémunérées`;
  el.innerHTML = `<span><b>Gains ADtention</b>${note ? `<small>${note}</small>` : ''}</span><strong>${money.format(Number(balance.balanceUsd) || 0)}</strong>`;
}
function renderPricing(rows) {
  $('#pricing-rows').innerHTML = rows.map((row) => `<tr data-platform="${escape(row.platform)}" data-model="${escape(row.model)}"><td class="muted">${escape(row.platform)}</td><td><input class="model-color" type="color" name="color" value="${colorInputValue(row.color || modelColor(row.model))}" aria-label="Couleur de ${escape(row.model)}"></td><td>${escape(row.model)}</td>${[['input_usd_per_million', 'input'], ['cached_input_usd_per_million', 'cached'], ['output_usd_per_million', 'output'], ['reasoning_usd_per_million', 'reasoning']].map(([field, name]) => `<td><input class="rate" type="text" inputmode="decimal" name="${name}"${name === 'reasoning' && row.platform === 'codex' ? ' disabled title="Raisonnement inclus dans la sortie pour Codex"' : ''} aria-label="${escape(row.platform)} · ${escape(row.model)} · ${name}" value="${escape(row[field])}" placeholder="-"></td>`).join('')}</tr>`).join('');
}
const quotaDate = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
function forecastLabel(window) {
  const f = window.forecast;
  if (!window.remaining) return '<div class="pace at-risk"><strong>Quota épuisé</strong></div>';
  if (!f) return '<div class="pace">En attente de relevés suffisants</div>';
  const weekly = window.seconds > 86400;
  const rate = n => (n * (weekly ? 24 : 1)).toLocaleString('fr-FR', {maximumFractionDigits:1}) + (weekly?' % / jour':' % / h');
  const sample = f.recent ? `${f.samples} relevés sur ` + (weekly ? `${Math.round(f.hours)} h` : `${Math.round(f.hours * 60)} min`) : 'Depuis la dernière recharge';
  const label = f.exhaustsAt ? 'Épuisement prévisionnel' : 'Solde prévu à la recharge';
  const value = f.exhaustsAt ? quotaDate.format(new Date(f.exhaustsAt)) : `${Math.round(f.atReset)} %`;
  const pace = window.pace;
  const comparison = pace ? `${Math.round(pace.used)} % utilisés · ${Math.round(pace.elapsed)} % du cycle écoulé` : '';
  return `<div class="pace${f.exhaustsAt?' at-risk':''}">
    <div><span>${label}</span><strong>${value}</strong></div>
    <div><span>Rythme actuel</span><strong>${rate(f.hourly)}</strong></div>
    <div><span>Maximum pour tenir</span><strong>${rate(f.sustainableHourly)}</strong></div>
    <small>Confiance ${f.confidence}${f.personalized?' · Horaires habituels':''} · ${sample}${comparison?' · '+comparison:''}</small>
  </div>`;
}
function renderSplit(s) {
  const parts = tokenParts(s);
  const total = parts.reduce((sum, [, , value]) => sum + value, 0);
  const pct = (value, of) => value && of ? `${(value / of * 100).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} %` : '0 %';
  if (!total) { $('#split-bar').innerHTML = ''; $('#split-costbar').innerHTML = ''; $('#split-legend').innerHTML = '<span class="muted">Aucune donnée.</span>'; return; }
  const track = (items, tip) => `<div class="split-track">${items.map(([label, value, color, denom]) => value > 0 ? `<i style="width:${value / denom * 100}%;background:${color}" data-tip="${escape(tip(label, value, denom))}"></i>` : '').join('')}</div>`;
  const costParts = parts.map(([label, , , color, cost]) => [label, cost, color]);
  const unpriced = s.missing_price_tokens > 0 && !s.api_cost;
  const costTotal = costParts.reduce((sum, [, value]) => sum + value, 0);
  $('#split-bar').innerHTML = `<div class="split-row"><span class="split-rowlabel">Tokens</span>${track(parts.map(([label, , value, color]) => [label, value, color, total]), (label, value, denom) => `${label} : ${compact.format(value)} (${pct(value, denom)})`)}</div>`;
  $('#split-costbar').innerHTML = costTotal
    ? `<div class="split-row"><span class="split-rowlabel">${escape(modeLabel())}</span>${track(costParts.map(([label, value, color]) => [label, value, color, costTotal]), (label, value, denom) => `${label} : ${money.format(value)} (${pct(value, denom)})`)}</div>`
    : unpriced ? '<span class="muted">Tarifs manquants sur la période.</span>' : '<span class="muted">Aucun coût sur la période.</span>';
  $('#split-legend').innerHTML = parts.map(([label, , value, color, cost]) => `<span class="split-key"><i class="dot" style="background:${color}"></i><span class="split-keycol"><span><label>${escape(label)}</label> <small>${compact.format(value)} · ${pct(value, total)}</small></span><small class="split-cost">${unpriced ? '' : money.format(cost)}</small></span></span>`).join('');
}
function renderSources(sources) { $('#sources').innerHTML = sources.map((source) => `<span class="source"><i class="status-dot ${source.status === 'connected' ? 'connected' : ''}"></i><b>${escape(source.platform)}</b><span class="muted">${source.status === 'connected' ? `${number.format(source.sessions)} sessions` : source.status === 'idle' ? 'collecte à la demande' : 'non connecté'}${source.lastRefreshAt ? ` · actualisé ${relative(source.lastRefreshAt)}` : ''}</span></span>`).join(''); }
let pricingDirty = false;
function renderFilters(options) {
  const platform = $('#platform').value;
  const agent = $('#agent');
  const current = agent.value;
  const agents = [...new Set(options.filter((row) => !platform || row.platform === platform).map((row) => row.agent))].sort();
  agent.replaceChildren(new Option('Tous les agents', ''), ...agents.map((name) => new Option(name, name)));
  if (agents.includes(current)) agent.value = current;
  const filters = $('#active-filters');
  filters.replaceChildren();
  for (const key of ['model', 'project']) {
    const input = $(`#${key}`);
    if (!input.value) continue;
    const button = document.createElement('button');
    button.textContent = `${key === 'model' ? 'Modèle' : 'Projet'} · ${input.value}  ×`;
    button.setAttribute('aria-label', `Retirer le filtre ${input.value}`);
    button.onclick = () => { input.value = ''; load(); };
    filters.append(button);
  }
  $('#skills-panel').hidden = platform === 'codex' || Boolean($('#model').value || $('#project').value);
  $('[data-rank="agent"]').textContent = platform ? 'Agents' : 'Plateformes';
  $('#more-filters').textContent = agent.value || Number($('#min-tokens').value) ? 'Filtres actifs' : 'Filtres';
}
const sessionDate = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'short', timeStyle: 'short' });
let conversationRows = [], sessionPage = 0;
const openConversations = new Set();
const threadPages = new Map();
const pageSize = 10;
function renderSessions(rows, count) {
  conversationRows = rows;
  $('#session-summary').textContent = `${number.format(count)} sur la période`;
  paintConversations();
}

function sessionMetrics(row, share = '') {
  const amount = row.missing && !row.api_cost ? 'Tarif manquant' : money.format(row.api_cost) + (row.missing ? ' (partiel)' : '');
  const calls = row.historical ? (row.calls ? `≥ ${number.format(row.calls)}` : 'Inconnu') : number.format(row.calls);
  return `<td>${escape(row.models?.replaceAll(',', ', ') || 'Modèle inconnu')}</td>
    <td>${calls}</td><td>${number.format(row.total)}${share ? `<small>${share} %</small>` : ''}</td><td>${amount}</td>`;
}

function threadMatches(thread, search) {
  return [thread.id, thread.nickname, thread.role, thread.agent, thread.models].join(' ').toLocaleLowerCase('fr-FR').includes(search);
}

function threadRows(row, search, parentMatches) {
  const visible = parentMatches ? row.threads : row.threads.filter((thread) => threadMatches(thread, search));
  const page = Math.min(threadPages.get(row.session) || 0, Math.ceil(visible.length / pageSize) - 1);
  const start = page * pageSize, end = Math.min(visible.length, start + pageSize);
  const lines = visible.slice(start, end).map((thread) => {
    const name = thread.child ? thread.nickname || 'Sous-agent' : 'Principal';
    const role = thread.child ? thread.role || 'Sous-agent' : thread.agent;
    const share = (100 * thread.total / row.total).toLocaleString('fr-FR', { maximumFractionDigits: 1 });
    return `<tr class="conversation-thread"><td title="${escape(thread.id)}">${escape(name)}<small>${escape(role)} · ${escape(thread.id.slice(-8))}</small></td>
      <td class="project">${escape(shortProject(thread.project))}</td><td>${sessionDate.format(new Date(thread.lastAt))}</td>${sessionMetrics(thread, share)}</tr>`;
  }).join('');
  if (visible.length <= pageSize && parentMatches) return lines;
  const button = (label, index, disabled) => `<button data-parent="${escape(row.session)}" data-page="${index}" ${disabled ? 'disabled' : ''}>${label}</button>`;
  return lines + `<tr class="conversation-thread thread-navigation"><td colspan="7"><div class="conversation-controls session-pages">
    <span>${parentMatches ? 'Agents' : 'Agents trouvés'} · ${start + 1} à ${end} sur ${visible.length}</span>
    ${visible.length > pageSize ? button('Précédents', page - 1, start === 0) + button('Suivants', page + 1, end === visible.length) : ''}
    </div></td></tr>`;
}

function paintConversations() {
  const search = $('#session-search').value.trim().toLocaleLowerCase('fr-FR');
  const childrenOnly = $('#session-children').checked;
  const parentMatches = (row) => !search || [row.title, row.session, shortProject(row.project), row.models]
    .join(' ').toLocaleLowerCase('fr-FR').includes(search);
  const rows = conversationRows.filter((row) => {
    if (childrenOnly && !row.threads?.some((thread) => thread.child)) return false;
    return parentMatches(row) || row.threads?.some((thread) => threadMatches(thread, search));
  });
  const sort = $('#session-sort').value;
  const priced = conversationRows.filter(r=>!r.missing && r.api_cost>0).map(r=>r.api_cost).sort((a,b)=>a-b);
  const expensive = priced.length >= 5 ? 3*priced[Math.floor(priced.length/2)] : Infinity;
  if (sort === 'cost') rows.sort((a,b)=>(b.api_cost||0)-(a.api_cost||0));
  if (sort === 'recent') rows.sort((a, b) => Date.parse(b.lastAt) - Date.parse(a.lastAt));
  if (sort === 'calls') rows.sort((a, b) => b.calls - a.calls);
  sessionPage = Math.max(0, Math.min(sessionPage, Math.ceil(rows.length / pageSize) - 1));
  const start = sessionPage * pageSize, end = Math.min(start + pageSize, rows.length);
  $('#session-prev').disabled = !start;
  $('#session-next').disabled = end >= rows.length;
  $('#session-count').textContent = rows.length ? `${start + 1} à ${end} sur ${number.format(rows.length)}` : 'Aucun résultat';
  const focused = document.activeElement?.dataset.conversation;
  $('#session-rows').innerHTML = rows.slice(start, end).map((row) => {
    const threads = row.threads || [];
    const expanded = openConversations.has(row.session);
    const children = threads.filter((thread) => thread.child);
    const n = children.length, share = children.reduce((sum, t) => sum + t.total, 0) * 100 / row.total;
    const label = escape(row.title || `${row.platform === 'codex' ? 'Codex' : 'OpenCode'} · ${row.session.split(':').at(-1).slice(-8)}`);
    const caption = [!row.missing && row.api_cost>expensive?'Coût élevé (> 3 × médiane)':'',row.title ? row.session.slice(-8) : '', n ? `${n} sous-agent${n > 1 ? 's' : ''} · ${share.toLocaleString('fr-FR', { maximumFractionDigits: 1 })} %` : '', row.historical ? 'Historique incomplet' : ''].filter(Boolean).join(' · ');
    const title = threads.length
      ? `<button class="conversation" data-conversation="${escape(row.session)}" aria-expanded="${expanded}">${label}</button>`
      : label;
    const main = `<tr><td class="conversation-title" title="${escape(row.session)}">${title}<small>${escape(caption)}</small></td>
      <td class="project" title="${escape(row.project)}">${escape(shortProject(row.project))}</td>
      <td>${sessionDate.format(new Date(row.lastAt || row.firstAt))}</td>${sessionMetrics(row)}</tr>`;
    return expanded && threads.length ? main + threadRows(row, search, parentMatches(row)) : main;
  }).join('') || '<tr><td colspan="7">Aucune conversation ne correspond aux filtres.</td></tr>';
  if (focused) [...$('#session-rows').querySelectorAll('button')].find((b) => b.dataset.conversation === focused)?.focus({ preventScroll: true });
}
$('#session-rows').onclick = (event) => {
  const button = event.target.closest('button');
  if (button?.dataset.parent) {
    threadPages.set(button.dataset.parent, Number(button.dataset.page));
    paintConversations();
    const parent = [...$('#session-rows').querySelectorAll('button')].find((item) => item.dataset.conversation === button.dataset.parent);
    parent?.focus({ preventScroll: true });
    parent?.scrollIntoView({ block: 'nearest' });
    return;
  }
  const id = button?.dataset.conversation;
  if (!id) return;
  if (openConversations.has(id)) openConversations.delete(id);
  else openConversations.add(id);
  paintConversations();
};
for (const selector of ['#session-search', '#session-children', '#session-sort']) {
  $(selector).oninput = () => { sessionPage = 0; threadPages.clear(); paintConversations(); };
}
$('#session-prev').onclick = () => { sessionPage--; paintConversations(); };
$('#session-next').onclick = () => { sessionPage++; paintConversations(); };
function renderInsights(data) {
  const { summary:s, agents, range } = data;
  const before = s.previous;
  const delta = (n, old) => old > 0 ? ((n/old-1)*100).toLocaleString('fr-FR',{signDisplay:'exceptZero',maximumFractionDigits:1})+' %' : 'N/D';
  const sub = agents.find(a=>a.label==='Codex · sous-agent')?.total || 0;
  const period = range.days.length;
  const fee = s.monthly !== '' ? Number(s.monthly) * 12 * period / 365 : null;
  const amount = s.codexApi.amount;
  const filtered = ['agent','model','project'].some(k=>$('#'+k).value);
  const net = fee !== null && amount!=null && !filtered && !s.codexApi.missing;
  const comparison = new Intl.DateTimeFormat('fr-FR',{day:'numeric',month:'short',year:'2-digit',timeZone:'UTC'});
  const dates = [before.from,before.to].map(d=>comparison.format(new Date(d))).join(' au ');
  $('#insights').innerHTML = `<div class="q-row"><h2>Évolution</h2><small>Par rapport au ${dates}</small></div>
    <div class="day-grid">
      ${metric('Tokens',delta(s.total,before.total),'Période précédente · '+(before.total==null?'N/D':compact.format(before.total)))}
      ${metric('Coût API',delta(s.api_cost,before.api_cost),'Estimation · tarifs connus')}
      ${metric('Sous-agents Codex',s.total?(100*sub/s.total).toLocaleString('fr-FR',{maximumFractionDigits:1})+' %':'N/D',compact.format(sub)+' tokens déjà inclus')}
      ${metric(net?'Écart estimé avec abonnement':'Équivalent API Codex',amount==null?'N/D':shortMoney(net?amount-fee:amount),
        net?'API moins '+shortMoney(fee)+' au prorata':s.codexApi.missing?'Tarifs incomplets':filtered?'Sélection filtrée':'Abonnement à saisir dans Réglages')}
    </div>`;
  if (document.activeElement !== $('#monthly-cost')) $('#monthly-cost').value=s.monthly;
}

$('#monthly-cost').addEventListener('change',async e=>{
  const field=e.target;
  if (!field.reportValidity()) return;
  try {
    const response=await fetch('/api/settings',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({monthly_usd:field.value===''?'':field.valueAsNumber})});
    if(!response.ok) throw new Error();
    $('#status').textContent='Montant enregistré localement';
  } catch { $('#status').textContent='Montant non enregistré'; }
});

function renderToday(data) {
  const minutes = Math.round(data.workedSeconds/60);
  $('#day-usage').innerHTML = [
    metric('Temps actif',Math.floor(minutes/60)+' h '+String(minutes%60).padStart(2,'0'),'Estimation sans chevauchement'),
    metric('Conversations',number.format(data.sessions),'Sous-agents regroupés'),
    metric('Projets',number.format(data.projects),'Dossiers identifiés'),
    metric('Tokens',compact.format(data.tokens),'Cache inclus'),
  ].join('');
  $('#status').textContent = data.refreshed?'Activité à '+new Date(data.refreshed).toLocaleTimeString('fr-FR'):'Activité locale · '+data.day;
}

function render(data) {
  renderInsights(data);
  const s = data.summary, cost = s[$('#cost-mode').value];
  renderFilters(data.options);
  renderSessions(data.conversations ?? data.topSessions, data.summary.sessions);
  const models = mergeByModel(data.models);
  const projects = mergeByModel(data.projects.map((row) => ({ ...row, label: shortProject(row.label) })));
  const daily = data.daily.map((day) => ({ ...day, series: mergeByModel(day.series) }));
  const topModel = models.find((row) => row.label !== 'Modèle incertain') || models[0];
  const codexFloat = s.codex_input ? Math.min(1, Number(s.codex_cached) / Number(s.codex_input)) * 100 : null;
  const openTotal = (Number(s.opencode_input)||0) + (Number(s.opencode_cached)||0);
  const openFloat = openTotal ? Math.min(1, Number(s.opencode_cached)/openTotal) * 100 : null;
  const fmt = (v) => {
    if (v == null || Number.isNaN(v)) return '-';
    if (v >= 99.5 && v < 100) return `${v.toFixed(1)}%`;
    if (v > 99.95) return '100%';
    return `${Math.round(v)}%`;
  };
  const cacheValue = $('#platform').value
    ? fmt($('#platform').value === 'codex' ? codexFloat : openFloat)
    : `<span class="cache-breakdown"><span><small>Codex</small><b>${fmt(codexFloat)}</b></span><span><small>OpenCode</small><b>${fmt(openFloat)}</b></span></span>`;
  const saved = Number(s.cache_saved) || 0;
  const missing = Number(s.missing_price_tokens) || 0;
  const missingModels = Number(s.missing_price_models) || 0;
  const cacheNote = saved > 0 ? `${money.format(saved)} de remise API estimée` : 'Part des entrées en cache';
  const cacheTitle = 'Entrées en cache divisées par le total des entrées, cache compris. La remise dépend des tarifs renseignés.';
  const unpriced = missing > 0 && !cost;
  const priceNote = missing ? `<a href="#prices-panel">${compact.format(missing)} tokens sans tarif · ${missingModels} modèle${missingModels > 1 ? 's' : ''}</a>` : 'Hors abonnement';
  const codexTotal = $('#platform').value === 'codex' && s.total > 0;
  const uncached = Math.max(0, s.total - s.codex_cached);
  const tokenNote = codexTotal ? `${compact.format(uncached)} hors cache · ${compact.format(s.codex_cached)} en cache` : `${number.format(s.total)} tokens`;
  const tokenDetail = codexTotal
    ? `${number.format(s.total)} tokens au total, dont ${number.format(s.codex_cached)} entrées relues en cache. Les entrées hors cache et les sorties représentent ${number.format(uncached)} tokens.`
    : number.format(s.total);
  $('#metrics').innerHTML = [
    metric('Sessions', number.format(s.sessions), s.historical_tokens ? `${number.format(s.calls)} appels recensés · historique partiel` : `${number.format(s.calls)} appels modèle`),
    $('#metric').value === 'net' ? metric('Tokens hors cache', compact.format(Math.max(0, s.total - s.cached)), `${compact.format(s.total)} au total`, tokenDetail) :
    metric('Tokens totaux', compact.format(s.total), s.historical_tokens ? `dont ${compact.format(s.historical_tokens)} sans fichier source` : tokenNote, tokenDetail),
    metric('Cache des prompts', cacheValue, cacheNote, cacheTitle),
    metric('Modèle principal', escape(topModel?.label || '-'), '', topModel?.label || ''),
    metric(missing && cost ? 'Estimation API partielle' : modeLabel(), unpriced || cost == null ? 'Indisponible' : money.format(cost), priceNote),
  ].join('');
  const editPrice = $('#metrics a');
  if (editPrice) editPrice.onclick = () => { dashboard.setTab('settings'); $('#prices-panel').open = true; };
  const onePlatform = Boolean($('#platform').value);
  $('#breakdown-title').textContent = onePlatform ? 'Utilisation par agent' : 'Utilisation par plateforme';
  renderDonut('model-donut', 'model-total', models, 'model');
  renderDonut('platform-donut', 'platform-total', onePlatform ? data.agents : data.platforms, onePlatform ? 'agent' : 'platform');
  renderDonut('project-donut', 'project-total', projects, 'project');
  renderSplit(s);
  renderChart(daily, data.range, data.pricing);
  renderAgentDaily(data.agentDaily, data.agentRange || data.range);
  renderAgentsControls(data.agentRange);
  renderSkillDaily(data.skillDaily, data.range, data.skillSource || data.skillStatus);
  renderActivityHeatmap(data.activity, data.activityVersion, data.activityRange);
  renderAdtention(data.adtention);
  if (!pricingDirty && !$('#pricing').contains(document.activeElement)) renderPricing(data.pricing);
  renderSources(data.sources);
}
let loadVersion = 0;
let refreshPromise = null;
const lastScan = {codex:0, all:0};
const scanScope = () => document.body.dataset.tab!=='today' && $('#platform').value==='codex' ? 'codex' : 'all';
let manualRefreshPromise = null;
let scrolling = false;
let pendingData = null;
let refreshQueued = false;
let scrollTimer = 0;
let visibilityTimer = 0;
let skillStatusTimer = 0;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function startRefresh() {
  const scope = scanScope();
  const url = scope==='codex' ? '/api/refresh?platform=codex' : '/api/refresh';
  const response = await fetch(url, { method: 'POST' });
  const started = await response.json();
  if (!response.ok) throw new Error(started.error || 'Refresh impossible');
  const deadline = Date.now() + 610000;
  while (Date.now() < deadline) {
    const statusResponse = await fetch('/api/refresh/status');
    const status = await statusResponse.json();
    if (!statusResponse.ok) throw new Error(status.error || 'Statut du refresh indisponible');
    if (!status.running) {
      if (status.error) throw new Error(status.error);
      if (status.result?.codex && !status.result.codex.error) {
        lastScan.codex=Date.now();
        if (scope==='all' && status.result.opencode && !status.result.opencode.error) lastScan.all=lastScan.codex;
      }
      return status.result;
    }
    await sleep(250);
  }
  throw new Error('Refresh trop long');
}
function paint(data, version) {
  if (version !== loadVersion) return;
  makeColors(data);
  render(data);
  const platform = $('#platform').value;
  const source = data.sources.find((row) => row.platform === platform);
  const status = data.refreshing || source?.status === 'idle' ? 'Collecte en cours…' : source?.status === 'not_connected' ? 'Source indisponible · données locales' : `Actualisé à ${new Date(source?.lastRefreshAt || Date.now()).toLocaleTimeString('fr-FR')}`;
  $('#status').textContent = `${status} · ${data.range.start} au ${data.range.end}`;
  clearTimeout(skillStatusTimer);
  if (data.refreshing && dashboard.active() && document.body.dataset.tab!=='settings') skillStatusTimer = setTimeout(() => { if (!refreshPromise && dashboard.active()) load(); }, 1000);
  if ($('#platform').value === 'codex') return;
  fetch('/api/adtention/balance')
    .then((response) => response.ok ? response.json() : null)
    .then((balance) => { if (version === loadVersion) renderAdtention(balance); })
    .catch(() => { if (version === loadVersion) renderAdtention(null); });
}
function flushPendingData() {
  if (scrolling || !pendingData) return;
  const { data, version } = pendingData;
  pendingData = null;
  paint(data, version);
}
function requestRefresh() {
  if (!dashboard.active() || document.body.dataset.tab==='settings') return;
  if (manualRefreshPromise) { refreshQueued = true; return; }
  if (document.hidden || scrolling) { refreshQueued = true; return; }
  refreshQueued = false;
  const age = Date.now()-lastScan[scanScope()];
  if (age >= 0 && age < 30000) return;
  load(true);
}
async function load(refresh = false) {
  if (!dashboard.active()) return { ok: true, skipped: true };
  // La collecte peut durer plusieurs secondes. Les filtres restent utilisables sur le cache.
  if (refresh) {
    try {
      refreshPromise ||= startRefresh().finally(() => { refreshPromise = null; });
      const result = await refreshPromise;
      return { ...await load(), refresh: result };
    } catch (error) {
      $('#status').textContent = 'Collecte indisponible · données locales conservées';
      return { ok: false, error };
    }
  }
  const version = ++loadVersion;
  const today = document.body.dataset.tab==='today';
  if (!today && $('#from').value && $('#to').value && $('#from').value > $('#to').value) {
    $('#status').textContent = 'La date de début doit précéder la date de fin.';
    return { ok: false, error: new Error($('#status').textContent) };
  }
  if (activityFollowsCurrent) activityWeekStart = currentActivityWeek().start;
  if (agentsFollowCurrent) agentsWeekStart = currentActivityWeek().start;
  try {
    const dataResponse = await fetch(today?'/api/today':`/api/data?${filterQuery()}`);
    const data = await dataResponse.json();
    if (!dataResponse.ok) {
      const error = new Error(data.error || 'Données indisponibles');
      if (version === loadVersion) $('#status').textContent = error.message;
      return { ok: false, error };
    }
    if (version !== loadVersion) return { ok: true, superseded: true };
    if (today) {
      if (document.body.dataset.tab==='today') renderToday(data);
      return {ok:true};
    }
    if (scrolling) pendingData = { data, version };
    else paint(data, version);
    return { ok: true };
  } catch (error) {
    if (version === loadVersion) $('#status').textContent = 'Connexion impossible · nouvelle tentative automatique';
    return { ok: false, error };
  }
}
function loadActivityWeek() { return load(); }
$('#refresh').onclick = () => {
  if (manualRefreshPromise) return;
  const button = $('#refresh'), feedback = $('#refresh-feedback');
  button.disabled = true; button.textContent = 'Actualisation…'; button.classList.add('is-refreshing');
  feedback.textContent = 'Mise à jour en cours'; feedback.classList.add('visible');
  manualRefreshPromise = Promise.all([load(true), dashboard.refreshLimits(true)]).then(([dataResult, limitsResult]) => {
    if (dataResult.skipped) {
      button.textContent = limitsResult.ok ? 'Actualisé ✓' : 'Réessayer';
      feedback.textContent = limitsResult.ok ? 'Quotas actualisés' : 'Quotas indisponibles';
      return;
    }
    if (!dataResult.ok) throw dataResult.error;
    const codex = dataResult.refresh?.codex;
    const opencode = dataResult.refresh?.opencode;
    const selected = $('#platform').value;
    const sources = selected ? [selected === 'codex' ? codex : opencode] : [codex, opencode];
    const available = sources.filter((source) => source && !source.error && source.status !== 'not_connected');
    if (!available.length) throw new Error('Source indisponible · données locales conservées');
    button.textContent = 'Actualisé ✓';
    feedback.textContent = available.length < sources.length ? 'Une source indisponible'
      : !limitsResult.ok && selected !== 'opencode' ? 'Données à jour · quotas indisponibles' : 'Données à jour';
  }).catch((error) => {
    button.textContent = 'Réessayer'; feedback.textContent = error?.message || 'Actualisation impossible';
    if (error?.message) $('#status').textContent = error.message;
  }).finally(() => {
    manualRefreshPromise = null;
    if (refreshQueued) requestRefresh();
    setTimeout(() => { button.disabled = false; button.textContent = 'Actualiser'; button.classList.remove('is-refreshing'); feedback.classList.remove('visible'); }, 1800);
  });
};
function moveActivity(step) {
  if (activityUnit === 'month') {
    const current = monthStart(parisToday());
    const target = step ? monthStart(activityMonth || current, step) : current;
    activityMonth = target < current ? target : null;
  } else {
    const current = currentActivityWeek().start;
    activityWeekStart = step ? addDays(activityWeekStart, 7 * step) : current;
    activityFollowsCurrent = activityWeekStart >= current;
    saveActivityWeek();
  }
  loadActivityWeek();
}
for (const button of document.querySelectorAll('[data-period]')) button.onclick = () => {
  if (button.dataset.period === activityUnit) return;
  activityUnit = button.dataset.period;
  loadActivityWeek();
};
$('#activity-prev').onclick = () => moveActivity(-1);
$('#activity-next').onclick = () => moveActivity(1);
$('#activity-current').onclick = () => moveActivity(0);
$('#agents-prev').onclick = () => { agentsWeekStart = addDays(agentsWeekStart, -7); agentsFollowCurrent = false; saveAgentsWeek(); loadActivityWeek(); };
$('#agents-next').onclick = () => { const current = currentActivityWeek(); const next = addDays(agentsWeekStart, 7); if (next <= current.start) { agentsWeekStart = next; agentsFollowCurrent = next === current.start; saveAgentsWeek(); loadActivityWeek(); } };
$('#agents-current').onclick = () => { agentsWeekStart = currentActivityWeek().start; agentsFollowCurrent = true; saveAgentsWeek(); loadActivityWeek(); };
window.addEventListener('scroll', () => {
  scrolling = true;
  clearTimeout(scrollTimer);
  scrollTimer = setTimeout(() => {
    scrolling = false;
    flushPendingData();
    if (refreshQueued && !document.hidden) requestRefresh();
  }, 180);
}, { passive: true });
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  if (!dashboard.visible()) return;
  dashboard.refreshLimits();
  if (!dashboard.active()) return;
  loadActivityWeek();
  clearTimeout(visibilityTimer);
  visibilityTimer = setTimeout(requestRefresh, 300);
});
window.addEventListener('focus', () => { if (dashboard.visible()) dashboard.refreshLimits(); });
applyTheme(themePreference);
$('#theme').addEventListener('change', () => {
  themePreference = $('#theme').value;
  try { themePreference === 'system' ? localStorage.removeItem('usage-monitor-theme') : localStorage.setItem('usage-monitor-theme', themePreference); } catch { /* preference remains session-only */ }
  applyTheme(themePreference);
});
themeMedia.addEventListener('change', () => { if (themePreference === 'system') applyTheme('system'); });
const updateTokenThresholdState = () => { $('#min-tokens').disabled = $('#metric').value !== 'total'; };
['#metric', '#platform', '#agent', '#from', '#to', '#chart-granularity', '#min-tokens'].forEach((id) => $(id).addEventListener('input', () => {
  if (id === '#metric') updateTokenThresholdState();
  if (id === '#platform') {
    $('#agent').value = '';
    load().then(() => {
      if ($('#platform').value === 'codex') return;
      if (refreshPromise) refreshPromise.then(requestRefresh, requestRefresh);
      else requestRefresh();
    });
    return;
  }
  load();
}));
$('#period').addEventListener('input', () => { setPeriod(); load(); });
const bindDisplayLimit = (id, key, assign, fallback = 5) => {
  $(id).value = String(readDisplayLimit(key, fallback));
  $(id).addEventListener('change', () => {
    const limit = normalizeDisplayLimit($(id).value);
    assign(limit); $(id).value = String(limit);
    try { localStorage.setItem(key, String(limit)); } catch { /* preference remains session-only */ }
    load();
  });
};
bindDisplayLimit('#skills-limit', skillsLimitPreferenceKey, (value) => { skillsLimit = value; });
bindDisplayLimit('#model-limit', modelLimitPreferenceKey, (value) => { modelLimit = value; });
bindDisplayLimit('#project-limit', projectLimitPreferenceKey, (value) => { projectLimit = value; }, 4);


bindOpenPreference('#agents-panel', agentsPanelPreferenceKey);
bindOpenPreference('#skills-panel', skillsPanelPreferenceKey);
const normalizeRate = (input) => {
  const num = Number(input.value.trim().replace(',', '.'));
  if (input.value.trim() !== '' && Number.isFinite(num) && num >= 0) input.value = String(num).replace('.', ',');
};

$('#pricing-rows').addEventListener('input', () => { pricingDirty = true; });
$('#pricing-rows').addEventListener('focusout', (event) => { if (event.target.matches('.rate')) normalizeRate(event.target); });
$('#pricing').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = event.submitter || $('#pricing button'), feedback = $('#pricing-feedback');
  const pricing = [...$('#pricing-rows').rows].map((row) => ({ platform: row.dataset.platform, model: row.dataset.model, color: row.querySelector('[name="color"]').value, ...Object.fromEntries(['input', 'cached', 'output', 'reasoning'].map((name) => [name, (row.querySelector(`[name="${name}"]`).value || '0').replace(',', '.')])) }));
  button.disabled = true; button.textContent = 'Enregistrement…'; feedback.textContent = 'Mise à jour en cours'; feedback.classList.add('visible');
  try {
    const response = await fetch('/api/pricing', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pricing }) });
    if (!response.ok) throw new Error((await response.json()).error || 'Enregistrement impossible');
    pricingDirty = false;
    await load();
    button.textContent = 'Prix enregistrés ✓'; feedback.textContent = 'Tarifs mis à jour';
  } catch (error) {
    button.textContent = 'Réessayer'; feedback.textContent = error.message;
  } finally {
    setTimeout(() => { button.disabled = false; button.textContent = 'Enregistrer prix'; feedback.classList.remove('visible'); }, 1800);
  }
});
let assetStamp = 0, localCommit = null, availableRelease = null;
const updater = (action,value=null)=>window.__TAURI_INTERNALS__.invoke('desktop',{action,value});
async function checkVersion() {
  try {
    const info = await (await fetch('/api/version')).json();
    localCommit = info.commit || null;
    if (!assetStamp) assetStamp = info.stamp;
    else if (info.stamp !== assetStamp && !pricingDirty) location.reload();
  } catch { /* garde la page telle quelle */ }
}
async function checkUpdate(startup=false) {
  if (window.tdNative) {
    if (window.tdStrip || $('#check-release').disabled || $('#update').disabled) return;
    $('#check-release').disabled=true;
    const label=$('#release-status');
    label.textContent='Recherche de mise à jour…';
    $('#update').hidden=true;
    availableRelease=null;
    try {
      const release=await updater('check-update');
      availableRelease=release?.version;
      if (startup===true && release?.automatic && !dashboard.visible() && !pricingDirty && !refreshPromise) {
        const status=await (await fetch('/api/refresh/status')).json();
        if (status.running===false && !dashboard.visible() && !refreshPromise && !pricingDirty) {
          label.textContent='Vérification de la mise à jour signée…';
          try {
            await updater('install-update',availableRelease);
            label.textContent='Vérification terminée';
          } catch {
            label.textContent='Installation automatique interrompue. Réessaie manuellement.';
            $('#update').textContent='Installer '+availableRelease;
            $('#update').hidden=false;
          }
          return;
        }
      }
      $('#update').hidden=!availableRelease;
      if (availableRelease) $('#status').hidden=false;
      $('#update').textContent='Installer '+availableRelease;
      label.textContent=availableRelease?'Version '+availableRelease+' disponible':'Version à jour';
    } catch { label.textContent='Aucun manifeste accessible. Réessaie plus tard.'; }
    finally { $('#check-release').disabled=false; }
    return;
  }
  if (!localCommit) return;
  try {
    const remote = (await (await fetch('https://api.github.com/Noe-Briffa/token-dashboard/commits/main')).json()).sha;
    $('#update').hidden = !remote || remote === localCommit;
  } catch { /* garde l'état actuel du bouton */ }
}
$('#check-release').onclick=checkUpdate;
$('#update').onclick = async () => {
  if (window.tdNative) {
    if ($('#check-release').disabled) return;
    if (!availableRelease || pricingDirty || refreshPromise) {
      $('#status').textContent='Termine la collecte et enregistre tes tarifs avant la mise à jour.';
      return;
    }
    if (!confirm('Installer la version '+availableRelease+' ? Token Dashboard va se fermer.')) return;
    $('#update').disabled=true;
    $('#status').textContent='Téléchargement et vérification de la signature…';
    try {
      await updater('install-update',availableRelease);
      $('#status').textContent='Vérification terminée';
    } catch { $('#status').textContent='Installation impossible. Version actuelle conservée.'; }
    finally { $('#update').disabled=false; }
    return;
  }
  if (!confirm('Télécharger et installer la nouvelle version du dashboard ?')) return;
  const button = $('#update');
  button.disabled = true; button.textContent = 'Mise à jour…';
  try {
    const response = await fetch('/api/update', { method: 'POST', headers:{'X-Dashboard-Update':'1'} });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Mise à jour impossible');
    location.reload();
  } catch (error) { alert(error.message); button.disabled = false; button.textContent = '↓ Nouvelle version'; }
};
setPeriod();
updateTokenThresholdState();
watchTips();
const dashboard = createDashboard({
  forecastLabel,
  onTheme(theme) { themePreference = theme; applyTheme(theme); },
  onTab(key) { load().then(()=>{if(key!=='settings') requestRefresh();}); },
});
const ready=dashboard.start();
if (!window.tdStrip) {
  ready.then(checkVersion).then(()=>checkUpdate(true));
  setInterval(checkUpdate, window.tdNative ? 21600000 : 300000);
}
setInterval(() => {
  if (!dashboard.active()) return;
  if (document.body.dataset.tab==='settings') return;
  if (document.hidden || scrolling) { refreshQueued = true; return; }
  requestRefresh();
  checkVersion();
}, 60000);
