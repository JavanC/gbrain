import { describe, test, expect, beforeAll, afterAll } from 'bun:test';
import { LATEST_VERSION, runMigrations, MIGRATIONS } from '../src/core/migrate.ts';
import { PGLiteEngine } from '../src/core/pglite-engine.ts';

/**
 * Fork: the fork's schema changes hold no migration number, so config.version counts upstream's migrations only.
 * The older fork did take numbers: a brain it recorded at 351 or 352 has not run upstream's 351 and 352.
 */
const JUDGE_COLUMNS = ['judge_input_hash', 'judge_window_chars', 'judge_window_hash', 'judge_input_failures'];

describe('fork schema changes and the version ledger', () => {
  let engine: PGLiteEngine;
  beforeAll(async () => {
    engine = new PGLiteEngine();
    await engine.connect({});
    await engine.initSchema();
  }, 60000);
  afterAll(async () => { await engine.disconnect(); });

  const judgeColumns = async (): Promise<string[]> => (await engine.executeRaw<{ column_name: string }>(
    `SELECT column_name FROM information_schema.columns WHERE table_name = 'chronicle_page_state' AND column_name = ANY($1::text[]) ORDER BY column_name`,
    [JUDGE_COLUMNS])).map(r => r.column_name);
  const clockExists = async (): Promise<boolean> => (await engine.executeRaw<{ present: boolean }>(
    `SELECT to_regclass('public.conversation_publication_clock') IS NOT NULL AS present`))[0]!.present;

  test('no fork change takes a migration number', () => {
    expect(MIGRATIONS.filter(m => m.name.startsWith('fork_')).map(m => m.version)).toEqual([]);
  });

  for (const recorded of ['351', '352']) {
    test(`a brain the older fork recorded at ${recorded} runs upstream's 351 and 352`, async () => {
      await engine.executeRaw('DROP TABLE IF EXISTS conversation_publication_clock');
      await engine.setConfig('version', recorded);
      await runMigrations(engine);
      expect(await clockExists()).toBe(true);
      expect(await engine.getConfig('version')).toBe(String(LATEST_VERSION));
    }, 60000);
  }

  test('the judge window replay runs on a brain with nothing pending, and repeating it changes nothing', async () => {
    for (const column of JUDGE_COLUMNS) await engine.executeRaw(`ALTER TABLE chronicle_page_state DROP COLUMN IF EXISTS ${column}`);
    for (let run = 0; run < 2; run++) {
      await runMigrations(engine);
      expect(await judgeColumns()).toEqual([...JUDGE_COLUMNS].sort());
    }
    expect(await engine.getConfig('version')).toBe(String(LATEST_VERSION));
  }, 60000);
});
