/**
 * JAV-259 (fork): `gbrain pages purge-deleted` failed on the production brain with
 * `42501 permission denied for table persistence_brain` and had never succeeded once.
 *
 * Cause: the brain's tables have two owners. The original schema's tables belong to the `gbrain` role; every table
 * added later belongs to the OS user that ran the migrations. A hard `DELETE FROM pages` cascades into child tables
 * (tags, timeline_entries, ...) and a foreign-key cascade runs as the OWNER of the child table, not as the session
 * user. The writer fence on those children (gbrain_require_managed_writer) reads persistence_brain, which the child
 * owner can neither SELECT nor see through row-level security.
 *
 * Fix under test (the fork schema step in src/core/fork/schema-steps.ts): grant the fence's state tables to every role that owns a fenced table, with a
 * SELECT policy so row-level security does not hide the singleton row from them.
 *
 * Postgres only: PGLite has no roles. Synthetic content only. Never point DATABASE_URL at a real brain.
 */
import { describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import postgres from '#postgres';
import type { BrainEngine } from '../../src/core/engine.ts';
import { submitPageMutation } from '../../src/core/persistence/page-mutations.ts';
import { purgeDeletedPagesCoordinated } from '../../src/core/persistence/purge-deleted.ts';
import { runForkSchemaSteps } from '../../src/core/fork/schema-steps.ts';
import { managedBrain } from '../helpers/managed-brain.ts';
import { requirePostgresTestDatabase } from '../helpers/test-backends.ts';

const databaseUrl = requirePostgresTestDatabase();
const SLUG = 'notes/expired-example';

/** The tables the production `gbrain` role owns (the original schema); everything else belongs to the migrating user. */
const ORIGINAL_SCHEMA_TABLES = ['access_tokens', 'budget_ledger', 'budget_reservations', 'calibration_profiles', 'code_edges_chunk',
  'code_edges_symbol', 'config', 'content_chunks', 'dream_verdicts', 'eval_candidates', 'eval_capture_failures',
  'eval_contradictions_cache', 'eval_contradictions_runs', 'eval_takes_quality_runs', 'file_migration_ledger', 'files',
  'gbrain_cycle_locks', 'ingest_log', 'links', 'mcp_request_log', 'migration_impact_log', 'minion_attachments', 'minion_inbox',
  'minion_jobs', 'oauth_clients', 'oauth_codes', 'oauth_tokens', 'op_checkpoints', 'page_generation_clock', 'page_versions',
  'pages', 'raw_data', 'sources', 'subagent_messages', 'subagent_rate_leases', 'subagent_tool_executions', 'tags',
  'take_grade_cache', 'take_nudge_log', 'take_proposals', 'think_ab_results', 'timeline_entries'];

/** Reproduces production's ownership split: the original schema's tables move to a role that is not the session user. */
async function splitOwnership(engine: BrainEngine, role: string): Promise<void> {
  await engine.executeRaw(`CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOBYPASSRLS`);
  await engine.executeRaw(`GRANT USAGE, CREATE ON SCHEMA public TO ${role}`);
  const present = await engine.executeRaw<{ relname: string }>(
    `SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND relname = ANY($1::text[])`, [ORIGINAL_SCHEMA_TABLES]);
  for (const { relname } of present) await engine.executeRaw(`ALTER TABLE ${relname} OWNER TO ${role}`);
}

/** A page that is soft-deleted and past the retention window, created on the brain's own coordinator path. */
async function expiredTombstone(engine: BrainEngine, ctx: Parameters<Parameters<typeof managedBrain>[0]>[0]['ctx']): Promise<void> {
  await submitPageMutation(ctx, { operation: 'put_page', params: { slug: SLUG, content: '---\ntitle: Expired\ntype: note\ntags: [alpha]\n---\nA synthetic page that expires.', request_id: randomUUID() } });
  const snapshot = await engine.readPageSnapshot(SLUG, { sourceId: 'default' });
  await submitPageMutation(ctx, { operation: 'delete_page', params: { slug: SLUG, expected_revision: snapshot!.revision, request_id: randomUUID() } });
  await engine.executeRaw('UPDATE persistence_brain SET enabled=false WHERE singleton=1');
  try { await engine.executeRaw("UPDATE pages SET deleted_at=now() - interval '100 hours' WHERE source_id='default' AND slug=$1", [SLUG]); }
  finally { await engine.executeRaw('UPDATE persistence_brain SET enabled=true WHERE singleton=1'); }
}
const tombstone = async (engine: BrainEngine) => (await engine.executeRaw("SELECT 1 FROM pages WHERE source_id='default' AND slug=$1", [SLUG])).length > 0;

/** Runs `body` against a managed brain whose tables are split between two owners, then removes the cluster-wide role. */
async function onSplitBrain(body: (brain: Parameters<Parameters<typeof managedBrain>[0]>[0], role: string) => Promise<void>): Promise<void> {
  const role = `gbrain_owner_259_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
  const admin = postgres(databaseUrl, { max: 1, prepare: false });
  try {
    await managedBrain(async brain => {
      await expiredTombstone(brain.engine, brain.ctx);
      await splitOwnership(brain.engine, role);
      await body(brain, role);
    }, { databaseUrl });
  } finally {
    // The brain's database is dropped by now, so nothing the role owned is left.
    await admin.unsafe(`DROP ROLE IF EXISTS ${role}`).catch(() => undefined);
    await admin.end();
  }
}

const FENCE_STATE = 'persistence_brain';
const purge = (engine: BrainEngine) => purgeDeletedPagesCoordinated(engine, 72, { automatic: true });
/** The database error the coordinator recorded for the failed purge, as `gbrain write-request` would show it. */
const recordedFailure = async (engine: BrainEngine) => (await engine.executeRaw<{ detail: string }>(
  `SELECT error_detail::text AS detail FROM persistence_requests WHERE operation='delete_page' AND error_detail IS NOT NULL ORDER BY created_at DESC LIMIT 1`))[0]?.detail ?? '';
/** States of the hard-delete requests the coordinator recorded; a purge that failed leaves none committed. */
const purgeRequestStates = async (engine: BrainEngine) => (await engine.executeRaw<{ state: string }>(
  `SELECT state FROM persistence_requests WHERE operation='delete_page' AND (intent->>'purge')::boolean IS TRUE ORDER BY created_at`)).map(row => row.state);
const stateReaders = async (engine: BrainEngine) => (await engine.executeRaw<{ roles: string[] }>(
  `SELECT roles::text[] AS roles FROM pg_policies WHERE tablename=$1 AND policyname='fork_fence_state_read'`, [FENCE_STATE]));
/** Applies the migration to a brain that already has the split, the way `init --migrate-only` does on production. */
const applyMigration = (engine: BrainEngine) => runForkSchemaSteps(engine);

describe('purge-deleted on a brain whose tables have two owners (JAV-259)', () => {
  test('the repro: the cascade runs as the owner of the child table, which cannot read persistence_brain', () => onSplitBrain(async ({ engine }) => {
    const run = await purge(engine);
    expect({ count: run.count, failed: run.failed }).toEqual({ count: 0, failed: 1 });
    expect(await tombstone(engine)).toBe(true);
    expect(await purgeRequestStates(engine)).not.toContain('committed');
    const detail = await recordedFailure(engine);
    expect(detail).toContain('42501');
    expect(detail).toContain('permission denied for table persistence_brain');
  }), 300_000);

  test('GRANT alone is not enough: row-level security hides the singleton row, and the fence fails closed', () => onSplitBrain(async ({ engine }, role) => {
    await engine.executeRaw(`GRANT SELECT ON ${FENCE_STATE} TO ${role}`);
    const run = await purge(engine);
    expect(run.failed).toBe(1);
    expect(await tombstone(engine)).toBe(true);
    expect(await recordedFailure(engine)).toMatch(/unreadable/i);
  }), 300_000);

  test('after the migration the purge succeeds and its request commits', () => onSplitBrain(async ({ engine }) => {
    await applyMigration(engine);
    const run = await purge(engine);
    expect({ count: run.count, failed: run.failed, slugs: run.slugs }).toEqual({ count: 1, failed: 0, slugs: [SLUG] });
    expect(await tombstone(engine)).toBe(false);
    expect(await purgeRequestStates(engine)).toEqual(['committed']);
    expect((await engine.executeRaw('SELECT 1 FROM tags WHERE tag=$1', ['alpha'])).length).toBe(0);
  }), 300_000);

  test('the grant reaches only the owners of fenced tables, and applying the migration twice changes nothing', () => onSplitBrain(async ({ engine }, role) => {
    const bystander = `${role}_by`;
    await engine.executeRaw(`CREATE ROLE ${bystander} NOLOGIN NOSUPERUSER NOBYPASSRLS`);
    try {
      await applyMigration(engine);
      await applyMigration(engine);
      expect(await stateReaders(engine)).toEqual([{ roles: [role] }]);
      const privileges = await engine.executeRaw<{ owner: boolean; bystander: boolean }>(
        `SELECT has_table_privilege($1, $3, 'SELECT') AS owner, has_table_privilege($2, $3, 'SELECT') AS bystander`, [role, bystander, FENCE_STATE]);
      expect(privileges).toEqual([{ owner: true, bystander: false }]);
    } finally { await engine.executeRaw(`DROP ROLE ${bystander}`); }
  }), 300_000);

  test('the documented rollback (DROP POLICY, REVOKE) restores the original failure', () => onSplitBrain(async ({ engine }, role) => {
    await applyMigration(engine);
    await engine.executeRaw(`DROP POLICY fork_fence_state_read ON ${FENCE_STATE}`);
    await engine.executeRaw(`REVOKE SELECT ON ${FENCE_STATE} FROM ${role}`);
    const run = await purge(engine);
    expect(run.failed).toBe(1);
    expect(await recordedFailure(engine)).toContain('permission denied for table persistence_brain');
    expect(await tombstone(engine)).toBe(true);
  }), 300_000);

  test('a brain with a single owner is untouched: no policy, no grant', () => managedBrain(async ({ engine }) => {
    await applyMigration(engine);
    expect(await stateReaders(engine)).toEqual([]);
    expect(await engine.executeRaw(`SELECT 1 FROM pg_policies WHERE tablename=$1`, [FENCE_STATE])).toEqual([]);
  }, { databaseUrl }), 300_000);
});
