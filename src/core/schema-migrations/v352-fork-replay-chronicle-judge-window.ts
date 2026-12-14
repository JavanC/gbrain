import type { Migration } from './types.ts';

// Applied by src/core/migrate.ts on the next initSchema(); see docs/ENGINES.md
// ("Canonical schema sources") for when schema.sql or a TS fragment also changes.
//
// FORK (JAV-396): replays upstream's v297 (chronicle_judge_window). The production brain recorded schema version
// 297 for the fork's own purge-grant migration, which the fork had numbered 297 before upstream used that number.
// A brain upgraded from there never runs upstream's v297, so chronicle_page_state would lack these columns.
// The SQL is upstream's v297 verbatim, and every statement is ADD COLUMN IF NOT EXISTS, so a brain that did run
// upstream's v297 (fresh installs, PGLite) passes through unchanged. Keep it identical to v297-chronicle-judge-window.ts.
export const v352: Migration = {
  version: 352,
  name: 'fork_replay_chronicle_judge_window',
  idempotent: true,
  sql: `
    ALTER TABLE chronicle_page_state ADD COLUMN IF NOT EXISTS judge_input_hash TEXT;
    ALTER TABLE chronicle_page_state ADD COLUMN IF NOT EXISTS judge_window_chars INTEGER CHECK (judge_window_chars >= 0);
    ALTER TABLE chronicle_page_state ADD COLUMN IF NOT EXISTS judge_window_hash TEXT;
    ALTER TABLE chronicle_page_state ADD COLUMN IF NOT EXISTS judge_input_failures INTEGER NOT NULL DEFAULT 0 CHECK (judge_input_failures >= 0);
  `,
};
