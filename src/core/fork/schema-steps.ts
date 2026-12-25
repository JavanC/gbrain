// FORK: the fork's schema changes take no migration number. config.version is one counter shared with upstream, so a
// number taken here makes a brain skip the upstream migration that later uses it. These steps run on every migration
// pass instead, and each one returns without DDL (and its table lock) when the brain already has what it makes.
import type { BrainEngine } from '../engine.ts';
import { v297 } from '../schema-migrations/v297-chronicle-judge-window.ts';

/**
 * The older fork recorded 351 and 352 for its own changes, so such a brain has not run upstream's 351 and 352.
 * Both are safe to repeat, so every brain read at either number continues from 350.
 */
export function forkLedgerVersion(recorded: number): number {
  return recorded === 351 || recorded === 352 ? 350 : recorded;
}

// JAV-259: `gbrain pages purge-deleted` never succeeded on a brain whose tables have two owners. A hard DELETE FROM
// pages cascades into child tables (tags, timeline_entries, ...), and a foreign-key cascade runs as the OWNER of the
// child table. The writer fence on those children (gbrain_require_managed_writer) reads persistence_brain as that
// owner, which holds no privilege on it: 42501. Granting SELECT alone is not enough, because persistence_brain has
// row-level security enabled and no policy, so the owner would read zero rows and the fail-closed fence (v278) would
// refuse with "unreadable state" instead.
//
// This grants SELECT on the singleton, plus a SELECT-only policy, to every role that owns a table carrying the fence
// and does not already own persistence_brain. Superusers and BYPASSRLS roles need neither. A brain with a single owner
// (every fresh install, PGLite) has no such role. No function, trigger or ownership is touched, and no row is written.
//
// Rollback, per role it granted (see docs/operations/jav-259-purge-grant.md):
//   DROP POLICY fork_fence_state_read ON persistence_brain;  REVOKE SELECT ON persistence_brain FROM <role>;
const FENCE_STATE_GRANT = `
DO $fork_fence_grant$
DECLARE
  owners oid[];
  readers text;
BEGIN
  SELECT array_agg(DISTINCT c.relowner) INTO owners
    FROM pg_trigger t
    JOIN pg_proc p ON p.oid = t.tgfoid
    JOIN pg_class c ON c.oid = t.tgrelid
   WHERE NOT t.tgisinternal
     AND p.proname = 'gbrain_require_managed_writer'
     AND c.relnamespace = 'public'::regnamespace
     AND c.relowner <> (SELECT relowner FROM pg_class WHERE oid = 'public.persistence_brain'::regclass)
     AND NOT EXISTS (SELECT 1 FROM pg_roles r WHERE r.oid = c.relowner AND (r.rolsuper OR r.rolbypassrls));
  IF owners IS NULL THEN
    RETURN;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM unnest(owners) AS o(id)
     WHERE NOT has_table_privilege(o.id, 'public.persistence_brain'::regclass, 'SELECT')
        OR NOT EXISTS (SELECT 1 FROM pg_policy pol WHERE pol.polrelid = 'public.persistence_brain'::regclass
                        AND pol.polname = 'fork_fence_state_read' AND o.id = ANY(pol.polroles))
  ) THEN
    RETURN;
  END IF;
  SELECT string_agg(quote_ident(pg_get_userbyid(o.id)), ', ') INTO readers FROM unnest(owners) AS o(id);
  EXECUTE format('GRANT SELECT ON public.persistence_brain TO %s', readers);
  DROP POLICY IF EXISTS fork_fence_state_read ON public.persistence_brain;
  EXECUTE format('CREATE POLICY fork_fence_state_read ON public.persistence_brain FOR SELECT TO %s USING (true)', readers);
END
$fork_fence_grant$;
`;

/** Upstream's 297 (chronicle_judge_window): the older fork used that number, so its brains skipped it. */
async function replayChronicleJudgeWindow(engine: BrainEngine): Promise<void> {
  const [row] = await engine.executeRaw<{ present: number }>(
    `SELECT count(*)::int AS present FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'chronicle_page_state'
       AND column_name IN ('judge_input_hash', 'judge_window_chars', 'judge_window_hash', 'judge_input_failures')`);
  if (row?.present !== 4) await engine.runMigration(v297.version, v297.sql);
}

export async function runForkSchemaSteps(engine: BrainEngine): Promise<void> {
  await engine.runMigration(0, FENCE_STATE_GRANT);
  await replayChronicleJudgeWindow(engine);
}
