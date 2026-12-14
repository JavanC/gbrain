# purge-deleted on a two-owner brain (fork, JAV-259)

TL;DR: `gbrain pages purge-deleted` fails with `42501 permission denied for table persistence_brain` when the brain's
tables have two owners. Migration v351 fixes it with a read grant plus a read policy on `persistence_brain`. Nothing
else changes. It applies on the next gbrain command after the commit is checked out.

## Cause

- The original schema's tables belong to the `gbrain` role. Tables added later belong to the OS user that migrated.
- A hard `DELETE FROM pages` cascades into `tags` and `timeline_entries`. A foreign-key cascade runs as the owner of
  the child table, so the writer fence trigger there reads `persistence_brain` as `gbrain`.
- `gbrain` has no privilege on `persistence_brain`: 42501.
- `GRANT SELECT` alone does not fix it. The table has row-level security on and no policy, so `gbrain` reads zero
  rows and the fail-closed fence (v278) refuses with "writer state is unreadable". The fix needs a SELECT policy too.

## What v351 does

- Finds roles that own a table carrying the fence trigger, are not the owner of `persistence_brain`, and are neither
  superuser nor BYPASSRLS. On production that is `gbrain`.
- `GRANT SELECT ON persistence_brain` to them, and creates policy `fork_fence_state_read` (SELECT only, `USING (true)`).
- Does nothing on PGLite or any single-owner brain. Touches no function, trigger, ownership or row. Safe to re-run.

## Apply on production (needs Javan's approval)

Production already ran this migration under the old number 297 (fork binary 81ee5294ab). After the v0.60.847 rebase
it is v351, and an upgraded production brain runs it once more. That is safe: the migration is idempotent. See
`docs/operations/jav-396-upgrade-switch.md` for the full switch.

1. Back up first: `gbrain backup` or a `pg_dump` of the brain.
2. Check out the commit in `~/gbrain`. The next gbrain command migrates, even `--version`. Or run `gbrain init --migrate-only`.
3. Verify:
   ```sql
   SELECT version FROM config WHERE key='version';                       -- 352 after the v0.60.847 upgrade
   SELECT policyname, roles, cmd FROM pg_policies WHERE tablename='persistence_brain';
   SELECT has_table_privilege('gbrain','persistence_brain','SELECT');    -- t
   ```
4. Purging the 84 expired rows is a separate decision. Start with `gbrain pages purge-deleted --dry-run`.

## Rollback

```sql
DROP POLICY IF EXISTS fork_fence_state_read ON public.persistence_brain;
REVOKE SELECT ON public.persistence_brain FROM gbrain;
```

Purge returns to failing with 42501; nothing else depends on the grant. The schema version stays where it was; the
migration is not re-applied.

## Tests

`test/e2e/purge-owner-split-grant-postgres.test.ts` rebuilds the two-owner split on a throwaway database. It shows the
failure, shows GRANT alone is not enough, shows the fix, idempotence, least privilege, rollback and the no-op case.
