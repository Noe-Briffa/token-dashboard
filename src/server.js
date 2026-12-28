import { cycleActivity, historyStart } from './quota-quality.js';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, execFile } from 'node:child_process';
import { planPeriods } from './collector.js';
import { fileURLToPath } from 'node:url';
import { collectCodexLimits, collectCodexAsync, collectOpenCodeAsync, collectOpenCodeSkillsAsync, defaultCodexRoot, forecastLimits, openDatabase, recordLimitsHistory } from './collector.js';
import { openCodexState, projectResolver } from './projects.js';
import { defaultDataDirectory, mergeLegacyData } from './storage.js';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const publicDir = path.join(root, 'public'), dataDir = defaultDataDirectory(root);
fs.mkdirSync(dataDir, { recursive: true });
const db = openDatabase(path.join(dataDir, 'usage.sqlite'));
const legacyDatabase = path.join(process.env.AI_USAGE_LEGACY_DATA_DIR || path.join(root, 'data'), 'usage.sqlite');
if (path.resolve(dataDir, 'usage.sqlite') !== path.resolve(legacyDatabase)) mergeLegacyData(db, legacyDatabase, process.env.AI_USAGE_MIGRATION_KEY);
import { buildCosts, missingPriceCond, nonemptyRow, tokenTotal } from './costs.js';
const ACTIVITY_VERSION = 3;
let sourceState = { codex: { status: 'not_connected' }, opencode: { status: 'idle' } };
export const lastRefreshAt = { codex: null, opencode: null }; // dernière collecte réussie par plateforme
let skillSourceState = { status: 'loading', lastAttemptAt: null, lastSuccessAt: null, lastImported: 0, error: null };
let adtentionCache = { at: 0, value: null };
let initialRefreshTimer = null;
let refreshPromise = null;
let skillRefreshPromise = null;
let refreshState = { running: false, result: null, error: null, startedAt: null, finishedAt: null };
const adtentionApi = (process.env.ADTENTION_API || 'https://api.adtention.ai').replace(/\/+$/, '');

function refresh(onlyCodex = false) {
  if (refreshPromise) {
    if (!onlyCodex && refreshState.onlyCodex) return refreshPromise.then(() => refresh());
    return refreshPromise;
  }
  refreshState = { running: true, onlyCodex, result: null, error: null, startedAt: new Date().toISOString(), finishedAt: null };
  refreshPromise = (async () => {
    const [skills, opencode, codex] = await Promise.all([
      onlyCodex ? null : refreshSkills(),
      onlyCodex ? null : collectOpenCodeAsync(db),
      collectCodexAsync(db),
    ]);
    if (opencode && opencode.status !== 'not_connected' && !opencode.error && !opencode.stale) lastRefreshAt.opencode = new Date().toISOString();
    if (codex && codex.status !== 'not_connected' && !codex.error) lastRefreshAt.codex = new Date().toISOString();
    const result = { codex, opencode, skills };
    sourceState = { codex, opencode: opencode ?? sourceState.opencode };
    if (typeof global.gc === 'function') global.gc();
    return result;
  })().then((result) => {
    refreshState = { ...refreshState, running: false, result, finishedAt: new Date().toISOString() };
    return result;
  }).catch((error) => {
    refreshState = { ...refreshState, running: false, error: error.message, finishedAt: new Date().toISOString() };
    throw error;
  }).finally(() => { refreshPromise = null; });
  return refreshPromise;
}
function refreshSkills() {
  if (skillRefreshPromise) return skillRefreshPromise;
  skillSourceState = { ...skillSourceState, status: 'loading', lastAttemptAt: new Date().toISOString(), error: null };
  skillRefreshPromise = collectOpenCodeSkillsAsync(db).then((result) => {
    skillSourceState = { ...result, status: result.stale ? 'stale' : result.status, lastAttemptAt: skillSourceState.lastAttemptAt, lastSuccessAt: result.status === 'connected' ? new Date().toISOString() : skillSourceState.lastSuccessAt, lastImported: result.imported || 0 };
    return result;
  }).catch((error) => {
    skillSourceState = { ...skillSourceState, status: 'error', error: error.message };
    return skillSourceState;
  }).finally(() => { skillRefreshPromise = null; });
  return skillRefreshPromise;
}
async function adtentionBalance() {
  if (Date.now() - adtentionCache.at < 15000) return adtentionCache.value;
  const kvFile = path.join(os.homedir(), '.local', 'state', 'opencode', 'kv.json');
  let kv;
  try { kv = JSON.parse(fs.readFileSync(kvFile, 'utf8')); } catch { adtentionCache = { at: Date.now(), value: null }; return null; }
  const publisherId = kv['adtention:identity']?.publisher_id;
  if (!publisherId) { adtentionCache = { at: Date.now(), value: null }; return null; }
  const fallback = Number(kv['adtention:balance']);
  try {
    const response = await fetch(`${adtentionApi}/v1/balance?publisher_id=${encodeURIComponent(publisherId)}`, { signal: AbortSignal.timeout(5000) });
    const body = await response.json();
    if (!response.ok || typeof body.balance_usd !== 'number') throw new Error('ADtention balance unavailable');
    adtentionCache = { at: Date.now(), value: { available: true, balanceUsd: body.balance_usd, billableImpressions: body.billable_impressions ?? null } };
  } catch {
    adtentionCache = { at: Date.now(), value: Number.isFinite(fallback) ? { available: true, balanceUsd: fallback, billableImpressions: null, stale: true } : null };
  }
  return adtentionCache.value;
}
function subscriptionEnabled() { return db.prepare("SELECT value FROM app_settings WHERE key='openai_subscription'").get()?.value === 'true'; }
let resolveProject;
db.function('current_project', (platform, id, original) => resolveProject(platform, id, original));
const projectSql = 'current_project(s.platform, s.id, s.project)';
const normalizedProjectSql = `LOWER(REPLACE(COALESCE(${projectSql}, ''), char(92), '/'))`;
db.function('general_project', value => Number(/^[a-z]:\/users\/[^/]+(?:\/documents\/opencode(?:\/.*)?)?$/i.test(value.replace(/\/+$/, ''))));
const generalProjectSql = `general_project(${normalizedProjectSql})`;
function costs() { return buildCosts(subscriptionEnabled()); }
const parisDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' });
const parisDateStr = (d) => parisDate.format(d);
db.function('paris_day', (stamp) => Number.isFinite(Date.parse(stamp)) ? parisDateStr(new Date(stamp)) : null);
db.function('session_key', (platform, id) => {
  // Les suffixes identifient les fils, les modèles et les heures, pas des sessions distinctes.
  if (platform === 'codex') return 'codex:' + id.split(/[~:]/, 1)[0];
  return id.startsWith('opencode:') ? id.split(':', 2).join(':') : 'opencode:' + id;
});
db.function('project_name', (project) => project?.replaceAll('\\', '/').replace(/\/+$/, '').split('/').pop() || 'Projet inconnu');
const sessionCount = `COUNT(DISTINCT CASE WHEN ${nonemptyRow} THEN session_key(s.platform,s.id) END)`;
function filters(query) {
  const clauses = [], params = [];
  for (const [key, column] of [['platform', 's.platform'], ['agent', 's.agent'], ['model', 's.model']]) {
    if (key === 'model' && query.get(key) === 'Modèle inconnu') clauses.push('s.model IS NULL');
    else if (query.get(key)) { clauses.push(`${column} = ?`); params.push(query.get(key)); }
  }
  if (query.get('project')) {
    if (query.get('project').toLocaleLowerCase('fr-FR') === 'général') clauses.push(generalProjectSql);
    else { clauses.push(`project_name(${projectSql}) = ?`); params.push(query.get('project')); }
  }
  if (query.get('from')) { clauses.push("julianday(s.started_at) >= julianday(?)"); params.push(new Date(parisDayStart(query.get('from'))).toISOString()); }
  if (query.get('to')) { clauses.push("julianday(s.started_at) < julianday(?)"); params.push(new Date(parisDayStart(shiftDate(query.get('to'), 1))).toISOString()); }
  return { where: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '', params };
}
function selectBase(where) { return `FROM sessions s LEFT JOIN model_pricing p ON p.platform=s.platform AND p.model=COALESCE(s.model, '') ${where}`; }
function calendar(query) {
  for (const key of ['from', 'to', 'activityFrom', 'activityTo', 'agentsFrom', 'agentsTo']) {
    const date = query.get(key);
    if (date && (!isoDate.test(date) || !Number.isFinite(Date.parse(date)) || shiftDate(date, 0) !== date)) throw new Error('Date invalide');
  }
  const end = query.get('to') || parisDateStr(new Date());
  const period = Number(query.get('period') || 14);
  if (!Number.isInteger(period) || period < 1 || period > 3660) throw new Error('Durée invalide');
  const start = query.get('from') || shiftDate(end, 1 - period);
  if (start > end || Date.parse(end) - Date.parse(start) >= 3660 * 86400000) throw new Error('Période invalide (3 660 jours maximum)');
  return { start, end, days: dateRangeDays(start, end) };
}
const isoDate = /^\d{4}-\d{2}-\d{2}$/;
function shiftDate(value, days) {
  const date = new Date(`${value}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
function activityCalendar(query) {
  const today = parisDateStr(new Date());
  const todayDate = new Date(`${today}T12:00:00Z`);
  const mondayOffset = (todayDate.getUTCDay() + 6) % 7;
  const currentStart = shiftDate(today, -mondayOffset);
  const requestedStart = query.get('activityFrom');
  const requestedEnd = query.get('activityTo');
  const start = isoDate.test(requestedStart || '') ? requestedStart : currentStart;
  const end = isoDate.test(requestedEnd || '') ? requestedEnd : shiftDate(start, 6);
  const month = query.get('activityPeriod') === 'month';
  if (month) {
    if (!start.endsWith('-01') || !shiftDate(end, 1).endsWith('-01') || end.slice(0, 7) !== start.slice(0, 7)) throw new Error('Mois invalide');
  } else if (end < start || Date.parse(end) - Date.parse(start) >= 7 * 86400000) throw new Error('Semaine invalide');
  return { start, end };
}
function agentsCalendar(query) {
  const requestedStart = query.get('agentsFrom');
  const requestedEnd = query.get('agentsTo');
  if (!isoDate.test(requestedStart || '') || !isoDate.test(requestedEnd || '')) return null;
  if (requestedEnd < requestedStart || Date.parse(requestedEnd) - Date.parse(requestedStart) >= 366 * 86400000) throw new Error('Période des agents invalide');
  return { start: requestedStart, end: requestedEnd };
}
function dateRangeDays(start, end) {
  const days = [];
  for (let day = start; day <= end; day = shiftDate(day, 1)) {
    days.push(day);
    if (day === end) break;
  }
  return days;
}
const systemOpenCodeAgents = new Set(['plan', 'build', 'general']);
const parisClock = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
function parisDayStart(day) {
  const reference = Date.parse(`${day}T00:00:00Z`);
  const parts = Object.fromEntries(parisClock.formatToParts(new Date(reference)).map(({ type, value }) => [type, value]));
  const wallClock = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second));
  return reference - (wallClock - reference);
}
function mergeIntervals(intervals) {
  const sorted = intervals.filter(([start, end]) => end > start).sort(([a], [b]) => a - b);
  let total = 0, currentStart = null, currentEnd = null;
  for (const [start, end] of sorted) {
    if (currentStart == null) { currentStart = start; currentEnd = end; }
    else if (start <= currentEnd) currentEnd = Math.max(currentEnd, end);
    else { total += currentEnd - currentStart; currentStart = start; currentEnd = end; }
  }
  return currentStart == null ? 0 : total + currentEnd - currentStart;
}
function dailyAgents(base, params, days) {
  const rows = db.prepare(`SELECT s.agent, s.started_at, s.ended_at, s.duration_seconds, s.model_calls ${base}`).all(...params);
  const wantedDays = new Set(days), byDay = new Map(), allByDay = new Map();
  const ensureDay = (map, day) => { if (!map.has(day)) map.set(day, []); return map.get(day); };
  for (const row of rows) {
    const start = Date.parse(row.started_at || '');
    if (!Number.isFinite(start)) continue;
    const rawEnd = Date.parse(row.ended_at || '');
    const end = Number.isFinite(rawEnd) ? Math.max(start, rawEnd) : start + Math.max(0, Number(row.duration_seconds) || 0) * 1000;
    const agent = row.agent || 'OpenCode';
    const firstDay = parisDateStr(new Date(start));
    if (wantedDays.has(firstDay)) {
      const dayRows = ensureDay(byDay, firstDay);
      let entry = dayRows.find((item) => item.agent === agent);
       if (!entry) { entry = { agent, calls: 0, intervals: [] }; dayRows.push(entry); }
       entry.calls += Number(row.model_calls) || 0;
    }
    for (let cursor = start; cursor < end;) {
      const day = parisDateStr(new Date(cursor));
      const next = parisDayStart(shiftDate(day, 1));
      const segmentEnd = Math.min(end, next);
      if (wantedDays.has(day)) {
        const dayRows = ensureDay(byDay, day);
        let entry = dayRows.find((item) => item.agent === agent);
         if (!entry) { entry = { agent, calls: 0, intervals: [] }; dayRows.push(entry); }
        entry.intervals.push([cursor, segmentEnd]);
        const allRows = ensureDay(allByDay, day);
        allRows.push([cursor, segmentEnd]);
      }
      cursor = segmentEnd;
      if (cursor <= start) break;
    }
  }
  return days.map((day) => ({
    day,
    workedSeconds: Math.round(mergeIntervals(allByDay.get(day) || []) / 1000),
    agents: (byDay.get(day) || []).map((entry) => ({
      agent: entry.agent,
      system: systemOpenCodeAgents.has(String(entry.agent).toLowerCase()),
       calls: entry.calls,
      workedSeconds: Math.round(mergeIntervals(entry.intervals) / 1000),
   })).sort((a, b) => b.workedSeconds - a.workedSeconds || b.calls - a.calls || a.agent.localeCompare(b.agent)),
  }));
}
function dailySkills(days, query) {
  if (query.get('platform') && query.get('platform') !== 'opencode') return days.map((day) => ({ day, skills: [] }));
  const agent = query.get('agent');
  const rows = db.prepare(`SELECT day, skill, agent, COUNT(*) activations FROM opencode_skill_events WHERE day BETWEEN ? AND ?${agent ? ' AND agent=?' : ''} GROUP BY day, skill, agent ORDER BY day DESC, activations DESC, skill, agent`).all(...[days[0], days.at(-1), ...(agent ? [agent] : [])]);
  const grouped = new Map(days.map((day) => [day, []]));
  for (const row of rows) grouped.get(row.day)?.push({ skill: row.skill, agent: row.agent || 'OpenCode', activations: Number(row.activations) || 0 });
  return days.map((day) => ({ day, skills: grouped.get(day) }));
}
function skillSource() {
  const cache = db.prepare('SELECT COUNT(*) eventCount, MAX(imported_at) lastImportedAt, MAX(time_created) lastEventAt FROM opencode_skill_events').get();
  return {
    ...skillSourceState,
    cacheAvailable: Number(cache.eventCount) > 0,
    eventCount: Number(cache.eventCount) || 0,
    lastImportedAt: cache.lastImportedAt || null,
    lastEventAt: Number(cache.lastEventAt) || null,
  };
}
const activityClock = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Paris', weekday: 'short', hour: '2-digit', hourCycle: 'h23' });
const activityDays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
function activityHeatmap(base, params, price) {
  const cells = activityDays.flatMap((day, dayIndex) => Array.from({ length: 24 }, (_, hour) => ({ day, dayIndex, hour, sessions: 0, total: 0, apiCost: 0, paidCost: 0 })));
  const rows = db.prepare(`SELECT session_key(s.platform, s.id) session, s.started_at activity_at, s.platform activity_platform, CASE WHEN ${nonemptyRow} THEN 1 ELSE 0 END nonempty, s.input_tokens, s.cached_input_tokens, s.output_tokens, s.reasoning_tokens, ${price.api} api_cost, ${price.paid} paid_cost ${base}`).all(...params);
  const seen = new Set();
  for (const row of rows) {
    const date = new Date(row.activity_at);
    if (Number.isNaN(date.getTime())) continue;
    const parts = Object.fromEntries(activityClock.formatToParts(date).map(({ type, value }) => [type, value]));
    const dayIndex = (activityDays.indexOf(parts.weekday) + 7) % 7, hour = Number(parts.hour);
    const cell = cells[dayIndex * 24 + hour];
    const key = `${dayIndex}:${hour}:${row.session}`;
    if (row.nonempty && !seen.has(key)) { seen.add(key); cell.sessions++; }
    cell.total += row.activity_platform === 'codex' ? (Number(row.input_tokens || 0) + Number(row.output_tokens || 0)) : (Number(row.input_tokens || 0) + Number(row.cached_input_tokens || 0) + Number(row.output_tokens || 0) + Number(row.reasoning_tokens || 0));
    cell.apiCost += Number(row.api_cost) || 0;
    cell.paidCost += Number(row.paid_cost) || 0;
  }
  return cells;
}
// Les titres et surnoms restent dans la base Codex. Seuls les libellés demandés sont lus.
function labelThreads(conversations) {
  if (!conversations.some((row) => row.platform === 'codex')) return;
  let state;
  try {
    state = openCodexState(path.dirname(defaultCodexRoot()));
    if (!state) return;
    const cols = new Set(state.prepare('PRAGMA table_info(threads)').all().map((column) => column.name));
    const title = cols.has('first_user_message') && cols.has('title')
      ? "CASE WHEN length(title) <= 140 AND title <> COALESCE(first_user_message,'') AND instr(title,char(10))=0 THEN title END"
      : 'NULL';
    const lookup = state.prepare(`SELECT ${cols.has('name') ? "NULLIF(substr(name,1,140),'')" : 'NULL'} name,
      ${title} title, ${cols.has('agent_nickname') ? 'substr(agent_nickname,1,64)' : 'NULL'} nickname,
      ${cols.has('agent_role') ? 'substr(agent_role,1,64)' : 'NULL'} role FROM threads WHERE id=?`);
    for (const row of conversations) {
      if (row.platform !== 'codex') continue;
      const meta = lookup.get(row.session.slice('codex:'.length));
      row.title = meta?.name || meta?.title || null;
      for (const thread of row.threads) {
        if (!thread.child) continue;
        const child = lookup.get(thread.id);
        thread.nickname = child?.nickname || null;
        thread.role = child?.role || null;
      }
    }
  } catch { /* Index Codex absent, occupé ou incompatible. Les identifiants restent utilisables. */ }
  finally { state?.close(); }
}

db.function('codex_thread', (id, agent) => {
  const [session, child] = id.split(':', 1)[0].split('~');
  return agent === 'Codex · sous-agent' && child ? child : session;
});

function conversationDetails(sessions, base, params, price) {
  const bySession = new Map(sessions.map((row) => [row.session, { ...row, threads: [] }]));
  const threads = db.prepare(`
    SELECT session_key(s.platform,s.id) session, codex_thread(s.id,s.agent) thread_id, s.agent,
      MIN(${projectSql}) project, MAX(COALESCE(s.ended_at,s.started_at)) lastAt,
      GROUP_CONCAT(DISTINCT s.model) models, SUM(s.model_calls) calls,
      MAX(s.model_calls=0) historical, SUM(${tokenTotal}) total, SUM(${price.api}) api_cost,
      SUM(CASE WHEN ${missingPriceCond} THEN ${tokenTotal} ELSE 0 END) missing
    ${base} AND s.platform='codex' GROUP BY session, thread_id, s.agent HAVING total>0
    ORDER BY s.agent='Codex · sous-agent', total DESC, thread_id`).all(...params);
  for (const { session, thread_id, ...row } of threads) {
    bySession.get(session)?.threads.push({ ...row, id: thread_id, child: row.agent === 'Codex · sous-agent' });
  }
  const conversations = [...bySession.values()];
  labelThreads(conversations);
  return conversations;
}

function todaySummary() {
  const day = parisDateStr(new Date());
  resolveProject = projectResolver(path.dirname(defaultCodexRoot()));
  const { where, params } = filters(new URLSearchParams({from:day, to:day}));
  const base = selectBase(where);
  const summary = db.prepare(`SELECT ${sessionCount} sessions,
    COUNT(DISTINCT CASE WHEN ${nonemptyRow} THEN ${projectSql} END) projects,
    COALESCE(SUM(${tokenTotal}),0) tokens ${base}`).get(...params);
  const [{workedSeconds}] = dailyAgents(base,params,[day]);
  return { ...summary, day, workedSeconds, refreshed:lastRefreshAt.codex };
}

export function data(query) {
  resolveProject = projectResolver(path.dirname(defaultCodexRoot()));
  const range = calendar(query), activityRange = activityCalendar(query), ranged = new URLSearchParams(query);
  if (!ranged.get('from')) ranged.set('from', range.start); if (!ranged.get('to')) ranged.set('to', range.end);
  const { where, params } = filters(ranged), base = selectBase(where), price = costs();
  const activityQuery = new URLSearchParams(query);
  activityQuery.delete('from'); activityQuery.delete('to');
  activityQuery.set('from', activityRange.start); activityQuery.set('to', activityRange.end);
  const activityFilters = filters(activityQuery), activityBase = selectBase(activityFilters.where);
  const summary = db.prepare(`SELECT ${sessionCount} sessions, COALESCE(SUM(s.model_calls),0) calls, COALESCE(SUM(CASE WHEN s.platform='codex' AND s.model_calls=0 THEN ${tokenTotal} ELSE 0 END),0) historical_tokens, COALESCE(SUM(s.input_tokens),0) input, COALESCE(SUM(s.cached_input_tokens),0) cached, COALESCE(SUM(s.output_tokens),0) output, COALESCE(SUM(s.reasoning_tokens),0) reasoning, COALESCE(SUM(${tokenTotal}),0) total, COALESCE(SUM(CASE WHEN s.platform='codex' THEN s.input_tokens END),0) codex_input, COALESCE(SUM(CASE WHEN s.platform='codex' THEN s.cached_input_tokens END),0) codex_cached, COALESCE(SUM(CASE WHEN s.platform='codex' THEN s.output_tokens END),0) codex_output, COALESCE(SUM(CASE WHEN s.platform='codex' THEN s.reasoning_tokens END),0) codex_reasoning, COALESCE(SUM(CASE WHEN s.platform='opencode' THEN s.input_tokens END),0) opencode_input, COALESCE(SUM(CASE WHEN s.platform='opencode' THEN s.cached_input_tokens END),0) opencode_cached, COALESCE(SUM(s.cached_input_tokens * (1 + s.long_context) * (COALESCE(p.input_usd_per_million,0) - COALESCE(p.cached_input_usd_per_million,0)) / 1000000.0),0) cache_saved, SUM(${price.api}) api_cost, SUM(${price.paid}) paid_cost, SUM(${price.part.input}) input_api_cost, SUM(${price.part.cached}) cached_api_cost, SUM(${price.part.output}) output_api_cost, SUM(${price.part.reasoning}) reasoning_api_cost, SUM(${price.paidPart(price.part.input)}) input_paid_cost, SUM(${price.paidPart(price.part.cached)}) cached_paid_cost, SUM(${price.paidPart(price.part.output)}) output_paid_cost, SUM(${price.paidPart(price.part.reasoning)}) reasoning_paid_cost, COALESCE(SUM(CASE WHEN ${missingPriceCond} THEN ${tokenTotal} ELSE 0 END),0) missing_price_tokens, COUNT(DISTINCT CASE WHEN ${missingPriceCond} THEN s.platform || '__' || COALESCE(s.model,'') END) missing_price_models ${base}`).get(...params);
  summary.codexApi = db.prepare(`SELECT SUM(${price.api}) amount, SUM(CASE WHEN ${missingPriceCond} THEN 1 ELSE 0 END) missing ${base} AND s.platform='codex'`).get(...params);
  summary.monthly = db.prepare("SELECT value FROM app_settings WHERE key='monthly_usd'").get()?.value ?? '';
  const prior = new URLSearchParams(ranged);
  prior.set('to', shiftDate(range.start,-1));
  prior.set('from', shiftDate(range.start,-range.days.length));
  const previous = filters(prior);
  summary.previous = db.prepare(`SELECT SUM(${tokenTotal}) total, SUM(${price.api}) api_cost
    ${selectBase(previous.where)}`).get(...previous.params);
  summary.previous.from = prior.get('from');
  summary.previous.to = prior.get('to');
  const dailyRows = db.prepare(`SELECT paris_day(s.started_at) day, COALESCE(s.model,'Modèle inconnu') model, SUM(${tokenTotal}) total, SUM(s.cached_input_tokens) cache_tokens, SUM(CASE WHEN ${missingPriceCond} THEN ${tokenTotal} ELSE 0 END) missing, SUM(${price.api}) api_cost, SUM(${price.paid}) paid_cost ${base} GROUP BY day, s.model`).all(...params);
  const byDay = new Map(range.days.map((day) => [day, []])); for (const row of dailyRows) byDay.get(row.day)?.push(row);
  const daily = range.days.map((day) => ({ day, series: byDay.get(day) }));
  const agentWeek = agentsCalendar(query);
  let agentDaily, agentRange;
  if (agentWeek) {
    const agentDays = dateRangeDays(agentWeek.start, agentWeek.end);
    const agentQuery = new URLSearchParams(query);
    agentQuery.delete('from'); agentQuery.delete('to');
    agentQuery.set('from', agentWeek.start); agentQuery.set('to', agentWeek.end);
    const agentFilters = filters(agentQuery), agentBase = selectBase(agentFilters.where);
    agentDaily = dailyAgents(agentBase, agentFilters.params, agentDays);
    agentRange = { start: agentWeek.start, end: agentWeek.end };
  } else {
    agentDaily = dailyAgents(base, params, range.days);
    agentRange = { start: range.start, end: range.end };
  }
  const skillDaily = dailySkills(range.days, ranged);
  const activity = activityHeatmap(activityBase, activityFilters.params, price);
  const expanded = query.get('conversations') === '1';
  const sessions = db.prepare(`
    SELECT session_key(s.platform,s.id) session, s.platform, MIN(s.started_at) firstAt, MAX(COALESCE(s.ended_at,s.started_at)) lastAt,
      MIN(${projectSql}) project, GROUP_CONCAT(DISTINCT s.model) models,
      SUM(s.model_calls) calls, MAX(s.platform='codex' AND s.model_calls=0) historical, SUM(${tokenTotal}) total, SUM(${price.api}) api_cost,
      SUM(CASE WHEN ${missingPriceCond} THEN ${tokenTotal} ELSE 0 END) missing
    ${base} GROUP BY session HAVING total > 0 ORDER BY total DESC, session ${expanded ? '' : 'LIMIT 10'}
  `).all(...params);
  const topSessions = sessions.slice(0, 10);
  const conversations = expanded ? conversationDetails(sessions, base, params, price) : undefined;
  const models = db.prepare(`SELECT COALESCE(s.model,'Modèle inconnu') label, SUM(${tokenTotal}) total, SUM(s.cached_input_tokens) cache_tokens, SUM(${price.api}) api_cost, SUM(${price.paid}) paid_cost ${base} GROUP BY s.model ORDER BY total DESC`).all(...params);
  const agents = db.prepare(`SELECT s.agent label, SUM(${tokenTotal}) total, SUM(s.cached_input_tokens) cache_tokens, SUM(${price.api}) api_cost, SUM(${price.paid}) paid_cost ${base} GROUP BY s.agent ORDER BY total DESC`).all(...params);
  const platforms = db.prepare(`SELECT s.platform label, SUM(${tokenTotal}) total, SUM(s.cached_input_tokens) cache_tokens, SUM(${price.api}) api_cost, SUM(${price.paid}) paid_cost ${base} GROUP BY s.platform ORDER BY total DESC`).all(...params);
  const projects = db.prepare(`SELECT COALESCE(${projectSql},'Projet inconnu') label, SUM(${tokenTotal}) total, SUM(s.cached_input_tokens) cache_tokens, SUM(${price.api}) api_cost, SUM(${price.paid}) paid_cost ${base} GROUP BY label ORDER BY total DESC`).all(...params);
  const options = db.prepare(`SELECT DISTINCT platform, agent, model, ${projectSql} project FROM sessions s ORDER BY platform, agent, model`).all();
  const pricing = db.prepare(`SELECT p.platform, p.model, p.input_usd_per_million input_usd_per_million, p.cached_input_usd_per_million cached_input_usd_per_million, p.output_usd_per_million output_usd_per_million, p.reasoning_usd_per_million reasoning_usd_per_million, p.cache_writes_usd_per_million cache_writes_usd_per_million, p.per_minute_usd per_minute_usd, p.color color, p.updated_at updated_at FROM model_pricing p WHERE p.pricing_unit='per_1M_tokens' GROUP BY p.platform, p.model ORDER BY p.model, p.platform`).all();
  const sourceRows = db.prepare(`SELECT s.platform platform, ${sessionCount} sessions FROM sessions s GROUP BY s.platform`).all();
  const sources = [{ platform: 'codex', status: sourceState.codex.status || 'connected', sessions: sourceRows.find((row) => row.platform === 'codex')?.sessions || 0, lastRefreshAt: lastRefreshAt.codex }, { platform: 'opencode', status: sourceState.opencode.status, sessions: sourceRows.find((row) => row.platform === 'opencode')?.sessions || 0, lastRefreshAt: lastRefreshAt.opencode }];
  const skillSourceStateView = skillSource();
  const skillStatus = skillSourceStateView.status;
  return { refreshing: refreshState.running || !refreshState.startedAt, activityVersion: ACTIVITY_VERSION, settings: { openai_subscription: subscriptionEnabled() }, summary, topSessions, conversations, daily, agentDaily, agentRange, skillDaily, skillStatus, skillSource: skillSourceStateView, activity, activityRange, models, platforms, agents, projects, options, pricing, range, sources };
}
export function saveSettings(body) {
  if (body == null || typeof body !== 'object') throw new Error('Réglages invalides');
  if (body.monthly_usd !== undefined) {
    const n = body.monthly_usd;
    if (n !== '' && (!Number.isFinite(n) || n < 0 || n > 100000)) throw new Error('Montant invalide');
    db.prepare("INSERT OR REPLACE INTO app_settings(key,value) VALUES ('monthly_usd',?)").run(String(n));
  }
  if (body.openai_subscription !== undefined) {
    const value = body.openai_subscription === true || body.openai_subscription === 'true' ? 'true' : 'false';
    db.prepare("INSERT INTO app_settings (key, value) VALUES ('openai_subscription', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(value);
  }
  return { saved: true, openai_subscription: subscriptionEnabled() };
}
function savePricing(body) {
  if (!Array.isArray(body?.pricing)) throw new Error('Prix invalides');
  const RATE_FIELDS = [['input', 'input_usd_per_million'], ['cached', 'cached_input_usd_per_million'], ['output', 'output_usd_per_million'], ['reasoning', 'reasoning_usd_per_million'], ['cache_write', 'cache_writes_usd_per_million'], ['per_minute', 'per_minute_usd']];
  const existingStmt = db.prepare('SELECT input_usd_per_million, cached_input_usd_per_million, output_usd_per_million, reasoning_usd_per_million, cache_writes_usd_per_million, per_minute_usd, provider, pricing_unit, color FROM model_pricing WHERE platform=? AND model=?');
  const upsert = db.prepare(`INSERT INTO model_pricing (platform, model, input_usd_per_million, cached_input_usd_per_million, output_usd_per_million, reasoning_usd_per_million, cache_writes_usd_per_million, provider, pricing_unit, per_minute_usd, color, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(platform, model) DO UPDATE SET input_usd_per_million=excluded.input_usd_per_million, cached_input_usd_per_million=excluded.cached_input_usd_per_million, output_usd_per_million=excluded.output_usd_per_million, reasoning_usd_per_million=excluded.reasoning_usd_per_million, cache_writes_usd_per_million=excluded.cache_writes_usd_per_million, per_minute_usd=excluded.per_minute_usd, color=excluded.color, updated_at=excluded.updated_at`);
  const updates = body.pricing.map((row) => {
    if (typeof row?.model !== 'string' || !row.model.trim()) throw new Error('Plateforme ou modèle manquant');
    if (row.platform !== 'codex' && row.platform !== 'opencode') throw new Error('Plateforme ou modèle manquant');
    const existing = existingStmt.get(row.platform, row.model);
    const rates = RATE_FIELDS.map(([name, column]) => {
      const raw = row[name];
      if (raw == null || raw === '') return (column === 'cache_writes_usd_per_million' || column === 'per_minute_usd') ? (existing?.[column] ?? null) : (Number(existing?.[column]) || 0);
      const value = Number(String(raw).replace(',', '.'));
      if (!Number.isFinite(value) || value < 0) throw new Error('Prix non valide');
      return value;
    });
    if (row.color !== undefined && row.color !== '' && row.color !== null && (typeof row.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(row.color))) throw new Error('Couleur non valide');
    const [input, cached, output, reasoning, cacheWrite, perMinute] = rates;
    return [row.platform, row.model, input, cached, output, reasoning, cacheWrite,
      existing?.provider ?? null, existing?.pricing_unit || 'per_1M_tokens', perMinute,
      row.color?.toLowerCase() || existing?.color || null, new Date().toISOString()];
  });
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const update of updates) upsert.run(...update);
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  return { saved: updates.length };
}
let localCommit = null;
const gitRepository = fs.existsSync(path.join(root, '.git','HEAD')) && process.env.AI_USAGE_TRAY !== '1' &&
  fs.readFileSync(path.join(root,'.git','HEAD'),'utf8').trim()==='ref: refs/heads/main';
if (gitRepository) {
  try { localCommit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, timeout: 10000, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() || null; } catch { /* pas un clone git, maj auto désactivée */ }
}
function pullUpdate() {
  if (!gitRepository) throw new Error('Mise à jour intégrée indisponible dans cette installation');
  try {
    const output = execFileSync('git', ['pull', '--ff-only'], { cwd: root, timeout: 120000, stdio: ['ignore', 'pipe', 'ignore'] }).toString();
    try { localCommit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, timeout: 10000, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() || null; } catch {}
    return { updated: true, output: output.trim().slice(-500) };
  } catch (error) { throw new Error((error.stderr?.toString().trim() || error.message).slice(-300) || 'git pull impossible'); }
}
function sendJson(res, payload, status = 200) { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(payload)); }
function sendFile(res, file) { if (!fs.existsSync(file)) { res.writeHead(404); res.end('Not found'); return; } const type = file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : file.endsWith('.svg') ? 'image/svg+xml' : 'text/html'; res.writeHead(200, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store' }); fs.createReadStream(file).pipe(res); }
// Le serveur local n'accepte que son propre hôte et son origine, y compris en lecture.
export function isAllowedPost(req) {
  const host = String(req.headers?.host || '').toLowerCase();
  const hostOk = !host || /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host);
  if (!hostOk) return false;
  const origin = String(req.headers?.origin || '');
  return !origin || origin === `http://${host}`;
}
async function readBody(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1024 * 1024) throw new Error('Requête trop volumineuse');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); }
  catch { throw new Error('JSON invalide'); }
}

// Les fenêtres Tauri partagent un serveur. Une seule lecture et une seule projection par relevé.
let pendingLimits, lastSample, projection, monitor;
let importing, importStart=0, importedAt=0, importErrors=0, remote, remotePlan, remoteAt=0, periods=[];
function syncHistory(plan) {
  if (!importing && Date.now()-importStart>=300000) {
    importStart=Date.now();
    importing=execFile(process.execPath,[path.join(root,'src','quota-import.js'),path.join(dataDir,'usage.sqlite')],
      {windowsHide:true,env:{...process.env,...(process.versions.electron?{ELECTRON_RUN_AS_NODE:'1'}:{})}},
      (error,stdout)=>{
        importing=null;
        importedAt=Date.now();
        let changed;
        try {
          if (error) { importErrors=1; return; }
          ({errors:importErrors,changed}=JSON.parse(stdout));
        } catch {importErrors=1; return;}
        if (changed>0 && db.isOpen && lastSample?.status==='connected') {
          try { projection=forecastLimits(db,lastSample); }
          catch { importErrors++; }
        }
      });
  }
  if (plan && !remote && (remotePlan!==plan || Date.now()-remoteAt>=3600000)) {
    remotePlan=plan;
    periods=[];
    remote=planPeriods(plan).then(rows=>{periods=rows;}).catch(()=>{})
      .finally(()=>{remote=null;remoteAt=Date.now();});
  }
}
async function quotaSnapshot(force) {
  const sample = await (pendingLimits ??= collectCodexLimits(force ? {cacheMs:0} : {})
    .finally(() => { pendingLimits = null; }));
  if (sample !== lastSample) {
    if (sample.status==='connected') syncHistory(sample.plan);
    projection = forecastLimits(db, sample);
    recordLimitsHistory(db, projection);
    lastSample = sample;
    monitor?.accept(projection);
  }
  return projection;
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://127.0.0.1');
    const source = req.headers['sec-fetch-site'];
    if (!['GET','POST'].includes(req.method)) return sendJson(res, {error:'Méthode refusée'},405);
    if (!req.headers.host || !req.headers.host.endsWith(':'+req.socket.localPort)
        || (source && !['same-origin','none'].includes(source)) || !isAllowedPost(req)) return sendJson(res, { error: 'Origine non autorisée' }, 403);
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'self'; connect-src 'self' https://api.github.com; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    if (req.method === 'POST' && url.pathname === '/api/refresh') {
      refresh(url.searchParams.get('platform') === 'codex').catch(() => {});
      return sendJson(res, { started: true, running: true }, 202);
    }
    if (url.pathname === '/api/refresh/status') return sendJson(res, refreshState);
    if (url.pathname === '/api/adtention/balance') return sendJson(res, await adtentionBalance());
    if (req.method === 'POST' && url.pathname === '/api/pricing') return sendJson(res, savePricing(await readBody(req)));
    if (req.method === 'POST' && url.pathname === '/api/settings') return sendJson(res, saveSettings(await readBody(req)));
    if (url.pathname === '/api/today') return sendJson(res, todaySummary());
    if (url.pathname === '/api/data') return sendJson(res, data(url.searchParams));
    if (url.pathname === '/api/limits') {
      return sendJson(res, await quotaSnapshot(url.searchParams.get('force') === '1'));
    }
    if (url.pathname === '/api/limits/history') {
      const days = Math.min(365, Math.max(1, Number(url.searchParams.get('days')) || 7));
      const now = Date.now(), year = historyStart(now);
      const start = days===365 ? year : new Date(now-days*86400000).toISOString();
      const plan = lastSample?.plan ?? db.prepare('SELECT plan FROM limits_history ORDER BY taken_at DESC LIMIT 1').get()?.plan ?? null;
      // Sur les longues périodes, renvoyer le dernier relevé réel de chaque tranche de six heures.
      const group = days>30 ? "GROUP BY CAST(unixepoch(taken_at)/21600 AS INTEGER)" : '';
      const points = db.prepare(`SELECT ${days>30?'MAX(taken_at)':'taken_at'} t, primary_remaining p, secondary_remaining s,
        primary_reset pr, secondary_reset sr
        FROM quota_samples WHERE taken_at>=? AND plan IS ? ${group} ORDER BY t`).all(start,plan);
      // SQLite associe les colonnes libres à la ligne du seul MAX, ici unique par horodatage.
      const cycles = db.prepare(`SELECT secondary_reset AS end, MAX(taken_at) AS last, secondary_remaining remaining
        FROM quota_samples WHERE taken_at>=? AND plan IS ? AND secondary_reset<=? AND taken_at<secondary_reset
        AND secondary_remaining IS NOT NULL GROUP BY secondary_reset ORDER BY secondary_reset DESC`)
        .all(year,plan,new Date(now).toISOString());
      // L'échéance transmise dans les journaux peut dériver de quelques secondes.
      const distinct=[];
      for (const cycle of cycles) {
        const previous=distinct.at(-1);
        if (!previous || Date.parse(previous.end)-Date.parse(cycle.end)>120000) distinct.push(cycle);
        else if (cycle.last>previous.last) Object.assign(previous,cycle);
      }
      const incomplete=importErrors || refreshState.error || sourceState.codex?.error ||
        (refreshState.finishedAt && sourceState.codex?.status==='not_connected');
      const checked=cycleActivity(db,distinct,Boolean(incomplete));
      return sendJson(res, { points, cycles:checked, periods:remotePlan===plan?periods:[],
        syncing:Boolean(importing||remote),importErrors,importedAt });
    }
    if (url.pathname === '/api/version') return sendJson(res, { stamp: Math.max(...['index.html', 'app.js', 'dashboard.js', 'style.css'].map((f) => fs.statSync(path.join(publicDir, f)).mtimeMs)), commit: localCommit, activityVersion: ACTIVITY_VERSION });
    if (req.method === 'POST' && url.pathname === '/api/update') {
      if (!gitRepository || process.env.AI_USAGE_TRAY === '1' || req.headers['x-dashboard-update'] !== '1'
          || !req.headers.origin) return sendJson(res,{error:'Mise à jour refusée'},403);
      return sendJson(res, pullUpdate());
    }
    if (url.pathname === '/favicon.svg') return sendFile(res, path.join(root, 'assets', 'logo.svg'));
    if (url.pathname === '/') return sendFile(res, path.join(publicDir, 'index.html'));
    if (url.pathname === '/strip.html') return sendFile(res, path.join(publicDir, 'strip.html'));
    if (url.pathname === '/dashboard.js') return sendFile(res, path.join(publicDir, 'dashboard.js'));
    if (url.pathname === '/app.js') return sendFile(res, path.join(publicDir, 'app.js'));
    if (url.pathname === '/style.css') return sendFile(res, path.join(publicDir, 'style.css'));
    res.writeHead(404); res.end('Not found');
  } catch (error) { sendJson(res, { error: error.code ? 'Données locales indisponibles' : error.message }, 400); }
});
export function startServer({ open = false, port = process.env.PORT ? Number(process.env.PORT) : 0 } = {}) {
  if (server.listening) {
    const address = server.address();
    return Promise.resolve({ server, port: address.port, url: `http://127.0.0.1:${address.port}` });
  }
  return new Promise((resolve, reject) => {
    const onError = (error) => { server.off('listening', onListening); reject(error); };
    const onListening = async () => {
      server.off('error', onError);
      const address = server.address();
      const url = `http://127.0.0.1:${address.port}`;
      console.log(`Token Dashboard: ${url}`);
      if (process.env.AI_USAGE_TRAY !== '1') initialRefreshTimer = setTimeout(() => {
        initialRefreshTimer = null;
        if (!refreshState.startedAt) refresh(true).catch((error) => console.error(`Initial refresh failed: ${error.message}`));
      }, 1000);
      if (open) {
        try {
          const { exec } = await import('node:child_process');
          const command = process.platform === 'win32' ? `start "" "${url}"` : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`;
          exec(command);
        } catch {}
      }
      resolve({ server, port: address.port, url });
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, '127.0.0.1');
  });
}

export function stopServer() {
  if (initialRefreshTimer) { clearTimeout(initialRefreshTimer); initialRefreshTimer = null; }
  if (!server.listening) return Promise.resolve();
  return new Promise((resolve) => server.close(async () => {
    await refreshPromise?.catch(() => {});
    db.close();
    resolve();
  }));
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isDirectRun && process.env.AI_USAGE_WIN32 === '1') {
  process.once('exit',()=>importing?.kill());
  const { desktopMonitor } = await import('./desktop-monitor.js');
  const { createInterface } = await import('node:readline');
  monitor = desktopMonitor(quotaSnapshot, frame => console.log('Quota: '+JSON.stringify(frame)));
  const input = createInterface({input:process.stdin});
  input.on('line', line => {
    try { monitor.configure(JSON.parse(line)); }
    catch { console.error('Configuration du bandeau invalide'); }
  });
  const timer = setInterval(monitor.tick, 30000);
  input.on('close', () => { clearInterval(timer); stopServer(); });
}
if (isDirectRun) startServer({ open: process.argv.includes('--open') }).catch((error) => { console.error(error); process.exitCode = 1; });
