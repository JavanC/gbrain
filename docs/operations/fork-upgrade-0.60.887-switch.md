# Production switch: fork v0.60.847.1 to v0.60.887.0

TL;DR: stop every gbrain process, back up, switch the branch in `~/gbrain`, run `gbrain init --migrate-only`,
verify, restart. Schema goes 352 to 362 (12 migrations). Expected downtime: about 5 minutes; allow 15 with a
rollback. Run it with the brain owner's approval, outside the 04:00 to 04:30 job window.

## Two facts that shape the order

- The services run `~/gbrain/src/cli.ts` directly (`~/.bun/bin/gbrain` links to the checkout). No binary build is
  needed, and switching the branch is the deployment.
- Any ordinary command migrates on connect (`gbrain stats` took a copy from 352 to 362 in the rehearsal;
  `gbrain --version` did not). So nothing may be running when the branch changes, and the backup comes first.

## Fork schema changes no longer take a migration number

Upstream now owns 351 and 352, which the fork had recorded for its own changes. The fork's two changes
(fence-state grant, `chronicle_page_state.judge_*` columns) run as idempotent steps on every migration pass
(`src/core/fork/schema-steps.ts`), and a recorded 351 or 352 is read as 350 so upstream's 351 and 352 run.
The log therefore says `Schema version 350 → 362` on a brain recorded at 352. Pinned by
`test/fork-schema-ledger.test.ts`.

## Before the switch

1. `git -C ~/gbrain status --short` is empty, and `git -C ~/gbrain log -1 --format=%h` is `873b2d2901`. A newer
   commit there is not on the upgrade branch: port it first.
2. Tell every agent or session that uses the brain to stop writing until the switch is done.
3. Release the upgrade branch from its worktree: `git -C ~/gbrain worktree remove ~/gbrain-upgrade-drill`.

## Switch

Paste each block whole. It runs in `bash` and stops at the first failure; pasted line by line into zsh, the
comments would be read as arguments. Never run `apply-migrations --yes` here: it installs autopilot.

```bash
bash <<'SWITCH'
set -euo pipefail
cd ~/gbrain
keep=~/.gbrain/backups/pre-upgrade
mkdir -p "$keep"

# The backup below must be of the old schema, so refuse to run twice.
[ "$(psql -d gbrain -Atc "select value from config where key='version'")" = 352 ] || { echo 'STOP: schema is not 352'; exit 1; }

# 1. Stop services and schedules. Postgres stays up. The label list is written once, so a re-run keeps it.
[ -s "$keep/labels.txt" ] || launchctl list | awk '$3 ~ /gbrain|brain-watcher|takes-pwa/ && $3 !~ /cloudflared/ {print $3}' > "$keep/labels.txt"
while read -r l; do launchctl bootout "gui/$(id -u)/$l" || echo "not loaded: $l"; done < "$keep/labels.txt"
sleep 15
n=$(psql -d postgres -Atc "select count(*) from pg_stat_activity where datname='gbrain'")
[ "$n" = 0 ] || { echo "STOP: $n connections still open on gbrain"; exit 1; }

# 2. Back up with writers stopped, and read the whole archive back.
dump="$keep/gbrain-352-$(date +%Y%m%d-%H%M%S).dump"
pg_dump -Fc -d gbrain -f "$dump"
pg_restore -f /dev/null "$dump"
echo "$dump" > "$keep/dump-path"

# 3. Code, then 4. migrate.
git switch javan/upgrade-v0.60.887
bun install --frozen-lockfile
gbrain init --migrate-only
echo SWITCH-OK
SWITCH
```

5. Verify (next section).
6. Restart:

```bash
bash <<'START'
while read -r l; do launchctl bootstrap "gui/$(id -u)" ~/Library/LaunchAgents/"$l".plist; done < ~/.gbrain/backups/pre-upgrade/labels.txt
START
```

7. Smoke test on the production endpoint: one search, then `put_page` of a throwaway page, then delete it.

## Verify

```sql
SELECT value FROM config WHERE key='version';                                    -- 362
SELECT count(*) FROM information_schema.columns
 WHERE table_name='chronicle_page_state' AND column_name LIKE 'judge\_%';        -- 4
SELECT policyname, cmd FROM pg_policies WHERE tablename='persistence_brain';     -- fork_fence_state_read, SELECT
SELECT has_table_privilege('gbrain','persistence_brain','SELECT');               -- t
SELECT count(*) FROM pg_index WHERE NOT indisvalid;                              -- 0
SELECT to_regclass('conversation_publication_clock');                            -- not null (upstream 351)
```

`gbrain doctor` ends with `All checks OK (some warnings).` and exit code 0.

If a fork value is missing, run `gbrain init --migrate-only` again: the fork steps run after the version is
recorded, so an interrupted pass is not retried by an ordinary command.

## Rollback

The old code must not run on the migrated database (new triggers and indexes), so roll back both. Writes made
after step 2 are lost from the database; Markdown files already written into source repos stay there, and a
later sync can import them again. Renaming the database needs the owner's approval; nothing is dropped.

```bash
bash <<'ROLLBACK'
set -euo pipefail
cd ~/gbrain
keep=~/.gbrain/backups/pre-upgrade
dump=$(cat "$keep/dump-path")
pg_restore -f /dev/null "$dump"

# Stop again with the saved list: already stopped jobs are not in `launchctl list`.
while read -r l; do launchctl bootout "gui/$(id -u)/$l" || echo "not loaded: $l"; done < "$keep/labels.txt"
sleep 15
psql -d postgres -v ON_ERROR_STOP=1 -c "ALTER DATABASE gbrain RENAME TO gbrain_failed_$(date +%Y%m%d_%H%M%S)"
createdb -O gbrain gbrain
pg_restore --exit-on-error -d gbrain "$dump"
[ "$(psql -d gbrain -Atc "select value from config where key='version'")" = 352 ]
git switch javan/jav-396-rebase-v0.60.847
bun install --frozen-lockfile
echo ROLLBACK-OK
ROLLBACK
```

Then restart (step 6).

## After the switch: warnings and behavior changes

- `minions_migration` (0.53.0 shared skills, host setup not done) newly appears. Preview:
  `gbrain apply-migrations --migration 0.53.0 --dry-run --json`. To opt a source out:
  `gbrain sources shared-skills <source> off`.
- `extract_atoms_backlog` newly appears (the active schema pack does not run `extract_atoms`).
- The first command prints a one-time list of behavior changes across 468 releases. Two to decide on: autopilot
  lint now writes its repairs (`gbrain config set cycle.lint_fix false` turns that off), and re-ingested
  transcripts split into smaller parts and re-embed once.

## Rehearsal evidence (2026-12-25, Postgres 17 copy restored from a fresh dump)

| Step | Result |
|---|---|
| `pg_dump` / `pg_restore` | 6.1 s / 6.5 s, 73 MB |
| `gbrain init --migrate-only` | 0.8 s, 352 to 362, 12 applied; a second run is a no-op |
| Objects vs a fresh install of the new code | 3415 lines of columns, indexes, triggers, functions, RLS: no difference |
| Pages, chunks, facts content checksums; link, take, timeline counts | unchanged |
| `gbrain doctor` | exit 0, all checks OK with warnings, 7.6 s |

The rollback's database steps (rename, `createdb`, `pg_restore --exit-on-error`, version 352, old code's
`doctor` green) were run on the copy. The three blocks pass `bash -n`.

Not covered: running `serve`, the jobs worker or a write on the migrated copy (the copy still points at the real
source repos); embedding and other work that needs API keys; the launchd stop/start commands, the branch switch in
`~/gbrain`, and the blocks as whole scripts.
