import { openDatabase, collectOpenCode, readCodexFiles, readOpenCodeSkillEvents } from './collector.js';

const mode = process.argv[2];
const source = process.argv[3];
const skillSinceMs = Number(process.argv[4]) || 0;
const db = openDatabase(':memory:');

try {
  if (mode === 'codex-files' || mode === 'codex') {
    const files = mode === 'codex-files' ? process.argv.slice(4) : undefined;
    let input = '';
    if (files) {
      process.stdin.setEncoding('utf8');
      for await (const chunk of process.stdin) input += chunk;
    }
    process.stdout.write(JSON.stringify(await readCodexFiles(source, files, input ? JSON.parse(input) : [])));
  } else if (mode === 'opencode-skills') {
    process.stdout.write(JSON.stringify({ skillEvents: readOpenCodeSkillEvents(source, skillSinceMs) }));
  } else {
    const result = collectOpenCode(db, { file: source, collectSkills: false });
    const sessions = db.prepare(`
      SELECT id, platform, provider, agent,
        source_path AS sourcePath, project, model,
        started_at AS startedAt, ended_at AS endedAt,
        duration_seconds AS durationSeconds,
        input_tokens AS input, cached_input_tokens AS cached,
        output_tokens AS output, reasoning_tokens AS reasoning,
        total_tokens AS total, reported_cost_usd AS reportedCost,
        model_calls AS modelCalls, long_context AS longContext
      FROM sessions WHERE platform=?
    `).all('opencode');
    process.stdout.write(JSON.stringify({ result, sessions, skillEvents: [] }));
  }
} finally {
  db.close();
}
