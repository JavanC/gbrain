import type { Migration } from './types.ts';

// Applied by src/core/migrate.ts on the next initSchema(); see docs/ENGINES.md
// ("Canonical schema sources") for when schema.sql or a TS fragment also changes.
//
// FORK (JAV-259): `gbrain pages purge-deleted` never succeeded on a brain whose tables have two owners. A hard
// DELETE FROM pages cascades into child tables (tags, timeline_entries, ...), and a foreign-key cascade runs as the
// OWNER of the child table. The writer fence on those children (gbrain_require_managed_writer) reads persistence_brain
// as that owner, which holds no privilege on it: 42501. Granting SELECT alone is not enough, because persistence_brain
// has row-level security enabled and no policy, so the owner would read zero rows and the fail-closed fence (v278)
// would refuse with "unreadable state" instead.
//
// This grants SELECT on the singleton, plus a SELECT-only policy, to every role that owns a table carrying the fence
// and does not already own persistence_brain. Superusers and BYPASSRLS roles need neither and are skipped. A brain
// with a single owner (every fresh install, PGLite) has no such role, so this does nothing there. Grants and policy
// are the whole change: no function, trigger or ownership is touched, and no row is read or written.
//
// Rollback, per role it granted (see docs/operations/jav-259-purge-grant.md):
//   DROP POLICY fork_fence_state_read ON persistence_brain;  REVOKE SELECT ON persistence_brain FROM <role>;
export const v297: Migration = {
  version: 297,
  name: 'fork_grant_fence_state_to_table_owners',
  // Re-running must be safe: the policy is dropped and recreated with the current set of roles; GRANT is idempotent.
  idempotent: true,
  sql: `
DO $fork_fence_grant$
DECLARE
  readers text;
BEGIN
  SELECT string_agg(DISTINCT quote_ident(pg_get_userbyid(c.relowner)), ', ') INTO readers
    FROM pg_trigger t
    JOIN pg_proc p ON p.oid = t.tgfoid
    JOIN pg_class c ON c.oid = t.tgrelid
   WHERE NOT t.tgisinternal
     AND p.proname = 'gbrain_require_managed_writer'
     AND c.relnamespace = 'public'::regnamespace
     AND c.relowner <> (SELECT relowner FROM pg_class WHERE oid = 'public.persistence_brain'::regclass)
     AND NOT EXISTS (SELECT 1 FROM pg_roles r WHERE r.oid = c.relowner AND (r.rolsuper OR r.rolbypassrls));
  IF readers IS NULL THEN
    RETURN;
  END IF;
  EXECUTE format('GRANT SELECT ON public.persistence_brain TO %s', readers);
  DROP POLICY IF EXISTS fork_fence_state_read ON public.persistence_brain;
  EXECUTE format('CREATE POLICY fork_fence_state_read ON public.persistence_brain FOR SELECT TO %s USING (true)', readers);
END
$fork_fence_grant$;
`,
};
