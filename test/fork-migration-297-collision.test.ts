import { describe, test, expect } from 'bun:test';
import { LATEST_VERSION, runMigrations, MIGRATIONS } from '../src/core/migrate.ts';
import { PGLiteEngine } from '../src/core/pglite-engine.ts';

/**
 * Fork (JAV-396): the production brain recorded schema version 297 for the fork's purge-grant migration,
 * while upstream later used 297 for chronicle_judge_window. A brain upgraded from the fork's 297 skips
 * upstream's 297, so the fork replays it under a new number. These tests pin that upgrade path.
 */
const JUDGE_COLUMNS = ['judge_input_hash', 'judge_window_chars', 'judge_window_hash', 'judge_input_failures'];

async function judgeColumns(engine: PGLiteEngine): Promise<string[]> {
  const rows = await engine.executeRaw<{ column_name: string }>(
    `SELECT column_name FROM information_schema.columns WHERE table_name = 'chronicle_page_state' AND column_name = ANY($1::text[]) ORDER BY column_name`,
    [JUDGE_COLUMNS]);
  return rows.map(r => r.column_name);
}

describe('fork migration numbering after the v297 collision', () => {
  test('a brain recorded at the fork\'s 297 gets upstream\'s chronicle_judge_window columns on upgrade', async () => {
    const engine = new PGLiteEngine();
    await engine.connect({});
    try {
      await engine.initSchema();
      // Put the brain where production is: the fork's 297 recorded, upstream's 297 never run.
      for (const column of JUDGE_COLUMNS) await engine.executeRaw(`ALTER TABLE chronicle_page_state DROP COLUMN IF EXISTS ${column}`);
      expect(await judgeColumns(engine)).toEqual([]);
      await engine.setConfig('version', '297');
      await runMigrations(engine);
      expect(await judgeColumns(engine)).toEqual([...JUDGE_COLUMNS].sort());
      expect(await engine.getConfig('version')).toBe(String(LATEST_VERSION));
    } finally {
      await engine.disconnect();
    }
  }, 60000);

  test('the fork owns distinct numbers above upstream\'s 297, and re-running the replay is a no-op', async () => {
    const forkRows = MIGRATIONS.filter(m => m.name.startsWith('fork_'));
    expect(forkRows.map(m => m.version).every(v => v > 350)).toBe(true);
    expect(new Set(MIGRATIONS.map(m => m.version)).size).toBe(MIGRATIONS.length);
    expect(forkRows.every(m => m.idempotent === true)).toBe(true);
    const engine = new PGLiteEngine();
    await engine.connect({});
    try {
      await engine.initSchema();
      const replay = MIGRATIONS.find(m => m.name === 'fork_replay_chronicle_judge_window')!;
      const statements = replay.sql.split(';').map(x => x.trim()).filter(Boolean);
      for (let run = 0; run < 2; run++) for (const statement of statements) await engine.executeRaw(statement);
      expect(await judgeColumns(engine)).toEqual([...JUDGE_COLUMNS].sort());
    } finally {
      await engine.disconnect();
    }
  }, 60000);
});
