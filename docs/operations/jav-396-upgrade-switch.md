# Production switch: fork v0.60.617 to v0.60.847.1 (fork, JAV-396)

TL;DR: switching the branch in `~/gbrain` and running `gbrain init --migrate-only` is the promote. Production is
at schema 297 (the fork's purge-grant). Two migrations run: v351 (purge-grant again, idempotent) and v352 (upstream's
v297 chronicle_judge_window columns, which the 297 record had hidden). Run this with Javan present.

## Why the numbers moved

- The fork numbered its purge-grant migration 297. Upstream later used 297 for `chronicle_judge_window`.
- Production recorded 297 for the fork's migration, so upstream's 297 would be skipped as "already applied".
- Fix: purge-grant moved to v351; v352 replays upstream's v297 SQL verbatim (all `ADD COLUMN IF NOT EXISTS`).
- Between 298 and 350 upstream's migrations run normally. Only 297 was hidden.
- Pinned by `test/fork-migration-297-collision.test.ts` (a brain recorded at 297 gains the four columns).

## Before the switch

1. Branch `javan/jav-396-rebase-v0.60.847` is pushed and approved (push, PR and merge need Javan's consent).
2. Back up: `gbrain backup` or a `pg_dump` of the brain.
3. Read-only check of the starting point: `gbrain doctor --only schema_version` shows 297.
4. Confirm the Bun floor (`>=1.4.4`, unchanged): `bun --version`.
5. Rehearse on a copy first (strip API keys from the copied config; `GBRAIN_HOME` is the parent dir; never run
   `apply-migrations --yes` against real paths, it installs autopilot).

## Switch

1. In `~/gbrain`: `git switch javan/jav-396-rebase-v0.60.847`.
2. Rebuild the binary: `bun build --compile --no-compile-autoload-bunfig --no-compile-autoload-dotenv --define GBRAIN_DOTENV_AUTOLOAD_OFF=true --outfile bin/gbrain src/cli.ts`.
3. Run `gbrain init --migrate-only`. It migrates 297 to 352. `gbrain --version` and `gbrain doctor` do NOT migrate on this
   version (rehearsal: doctor kept reporting 297, latest 352). Do not use `apply-migrations --yes` here: it installs autopilot.
4. Restart the production `gbrain serve` only after step 5 passes. Do not edit launchd.

## Rehearsal evidence (PGLite, temp home, no prod)

- Old fork binary 81ee5294ab created a brain at 297 (latest 297), the same state as production.
- New branch: `doctor` shows 297 vs latest 352; `--version` does not migrate; `init --migrate-only` reaches 352; a second run is a no-op.
- The four `judge_*` columns exist afterwards. Not covered: Postgres (v351 grant needs a two-owner Postgres; see the e2e test).

## Verify

```sql
SELECT version FROM config WHERE key='version';                                  -- 352
SELECT column_name FROM information_schema.columns
 WHERE table_name='chronicle_page_state' AND column_name LIKE 'judge_%' ORDER BY 1;  -- 4 rows
SELECT policyname, cmd FROM pg_policies WHERE tablename='persistence_brain';      -- fork_fence_state_read, SELECT
SELECT has_table_privilege('gbrain','persistence_brain','SELECT');                -- t
```

Then: `gbrain doctor`, and an MCP smoke test on the production endpoint (search, then put_page of a throwaway page,
then delete it).

## Rollback

- Code: `git switch javan/gb-apply-jav259-256-248` and rebuild. Schema stays at 352; older binaries ignore new columns.
- Grant: see `docs/operations/jav-259-purge-grant.md` (DROP POLICY / REVOKE).
- Full restore: only from the step-2 backup, and only with Javan's approval.

## Known doctor note

`sync_freshness` can go red for the empty default source (no pages, cannot be deleted, no schedule syncs it). Upstream
v0.60.847 does not special-case it. See the DONE report for the proposed root-cause fix.
