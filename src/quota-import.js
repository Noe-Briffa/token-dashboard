import fs from 'node:fs';
import { createZstdDecompress } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { filesUnder, defaultCodexRoot, normalizeLimits } from './collector.js';
import { historyStart } from './quota-quality.js';

const marker = Buffer.from('"token_count"');
const maxLine = 65536;

export function quotaEvent(line, since, now) {
  let event;
  try { event = JSON.parse(line); } catch { return; }
  const q = event?.payload?.rate_limits;
  if (event?.type !== 'event_msg' || event.payload?.type !== 'token_count' ||
      !q || (q.limit_id && q.limit_id !== 'codex') || typeof q.plan_type !== 'string' || !q.plan_type) return;
  const t = Date.parse(event.timestamp);
  if (!(t >= since && t <= now)) return;
  const windows = [q.primary,q.secondary].map(w => {
    if (![300,10080].includes(w?.window_minutes) || !Number.isFinite(w.used_percent) ||
        w.used_percent < 0 || w.used_percent > 100 || !Number.isFinite(w.resets_at) ||
        w.resets_at*1000 <= t || w.resets_at*1000-t > w.window_minutes*60000+2000) return null;
    return {...w,reset_at:w.resets_at};
  });
  const {primary:p,secondary:s} = normalizeLimits({rate_limit:{primary_window:windows[0],secondary_window:windows[1]}});
  if (!p && !s) return;
  return [q.plan_type, Math.floor(t/300000), new Date(t).toISOString(),
    p?.remaining??null,s?.remaining??null,p?.resetsAt??null,s?.resetsAt??null];
}

// Ne pas matérialiser en mémoire les longues lignes de conversation ou les images.
async function scan(file, size, offset, since, now) {
  const packed = file.endsWith('.zst');
  const input = fs.createReadStream(file,{start:offset,end:size-1,highWaterMark:262144});
  const stream = packed ? input.pipe(createZstdDecompress({chunkSize:131072})) : input;
  if (packed) input.on('error',e=>stream.destroy(e));
  const rows = new Map();
  let tail = Buffer.alloc(0), skip = false, consumed = offset, complete = offset;
  function accept(line) {
    if (!line.includes(marker)) return;
    const row = quotaEvent(line,since,now);
    if (!row) return;
    const key = row[0]+'/'+row[1];
    if (!rows.has(key) || rows.get(key)[2]<row[2]) rows.set(key,row);
  }
  try {
    for await (const chunk of stream) {
      let i=0;
      while (i<chunk.length) {
        const j=chunk.indexOf(10,i);
        const part=chunk.subarray(i,j<0?chunk.length:j);
        if (tail.length+part.length>maxLine) skip=true;
        if (!skip) tail=tail.length ? Buffer.concat([tail,part]) : part;
        if (j<0) break;
        if (!skip) accept(tail);
        tail=Buffer.alloc(0);
        skip=false;
        i=j+1;
        complete=consumed+i;
      }
      consumed+=chunk.length;
    }
    if (!skip && tail.length) accept(tail);
    return {rows,offset:packed?size:complete};
  } finally { input.destroy(); }
}

export async function importQuotas(db, root=defaultCodexRoot(), now=Date.now()) {
  const cutoff=historyStart(now), since=Date.parse(cutoff);
  const files=[];
  const stats={read:0,skipped:0,errors:0,changed:0,bytes:0};
  const get=db.prepare('SELECT * FROM quota_files WHERE file=?');
  const save=db.prepare('INSERT OR REPLACE INTO quota_files VALUES(?,?,?,?,?)');
  const put=db.prepare(`INSERT INTO quota_logs VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(plan,bucket) DO UPDATE SET taken_at=excluded.taken_at,
      primary_remaining=excluded.primary_remaining,secondary_remaining=excluded.secondary_remaining,
      primary_reset=excluded.primary_reset,secondary_reset=excluded.secondary_reset
    WHERE excluded.taken_at>quota_logs.taken_at`);
  for (const file of filesUnder(root)) {
    try {
      const {size,mtimeMs,birthtimeMs}=fs.statSync(file);
      if (!size || mtimeMs<since) continue;
      const prev=get.get(file);
      const same=prev?.created===birthtimeMs;
      if (same && prev.size===size && prev.modified===mtimeMs) {stats.skipped++;continue;}
      const start=same && size>prev.size && !file.endsWith('.zst') ? prev.offset : 0;
      files.push({file,size,mtimeMs,birthtimeMs,start});
    } catch {stats.errors++;}
  }
  for (const {file,size,mtimeMs,birthtimeMs,start} of files.sort((a,b)=>b.mtimeMs-a.mtimeMs)) {
    let batch;
    try {batch=await scan(file,size,start,since,now);} catch {stats.errors++;continue;}
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const row of batch.rows.values()) stats.changed+=put.run(...row).changes;
      save.run(file,size,mtimeMs,batch.offset,birthtimeMs);
      db.exec('COMMIT');
    } catch (e) {db.exec('ROLLBACK');throw e;}
    stats.read++;
    stats.bytes+=size-start;
  }
  db.prepare('DELETE FROM quota_logs WHERE taken_at<?').run(cutoff);
  db.prepare('DELETE FROM quota_files WHERE modified<?').run(since);
  return stats;
}

if (process.argv[1]===fileURLToPath(import.meta.url)) {
  const db=new DatabaseSync(process.argv[2]);
  db.exec('PRAGMA busy_timeout=5000');
  try { console.log(JSON.stringify(await importQuotas(db))); }
  finally {db.close();}
}
