# Rebase report: fork patchset → upstream v0.60.617.0 (2026-11-16)

> 候選分支,非定版,**尚未切換生產**。JAV-289。上一代(v0.60.360)的報告原文接在本章之後,未改動。

## TL;DR
- 分支 `javan/rebase-v0.60.617`(版本 `0.60.617.1`,基於 `v0.60.617.0` = `23094a7bb7`),fork 24 個功能 commit 已重放,post-write-enrichment 依上一代結論退場。
- 在生產 DB 複本上升級 schema 264 → 296(32 個 migration)**3.9 秒、零錯誤**;生產 DB 沒被碰。
- `search_by_image` 讀本機檔漏洞:舊版實測重現,新版 `file://` 與絕對路徑一律 `permission_denied`。JAV-264(`pg_temp`)隨 migration 解掉。
- 切換 = 在 `~/gbrain` 切分支,所以一切要在 Javan 在場時做。清單與回滾見第 7 節。

## 1. 重放結果
上游自 v0.60.360.0 起 3935 個 commit。fork 自 `v0.60.360.0` 起 46 個 commit;其中重放 26 個(程式/測試/ratchet),退場 2 個,重做 1 個(release),其餘 17 個是 `chore(rebase)` / `docs(rebase)` 報告撰寫紀錄(不重放,報告原文已併入本檔)。

| 處理 | commit |
|---|---|
| 乾淨 pick | 16 個(write-policy 本體後續、takes `--apply-review`、propose_takes 多筆、capture 拒絕顯示、parity fixture、body language、contract 適配、`commit_page_upload` gate 等) |
| 衝突已解 | `e02f30aa6`(`ops/pages.ts` 3 處:上游新增 `REASON_PARAM`、`fullSurfaceOnly`、`assertSubmittedReaders`,三者保留,疊上 `bypass_policy` / `writePolicy: true`)、`5aaf9b85f`(sweep 測試登錄表,兩邊並存)、`e326d0cbd` / `59f736366`(`page-mutations.ts` 回傳點,見下)、`314ad4c2f`(function-size 表取上游)、`d4a9e5506`(7 個生成檔/ratchet 檔取上游,事後重產)、`1f7a89d33`(3 個生成檔取上游,事後重產)、`51973a38e`(tools-json golden,事後重產)、`e2bbe380c`(`ops/pages.ts` 兩處) |
| 退場 | `c9eb1cc3e`(post-write-enrichment 本體)、`f820159ff`(jobs handler golden)、`test/e2e/post-write-enrichment-postgres.test.ts`、`page-mutations.ts` 內的 `withPostWriteEnrichment` 包裝 |
| 重做 | `ca8df0033`(release)→ `5da4d3c75` `v0.60.617.1`:VERSION、package.json、openclaw / codex / claude 三份 manifest、BOOTSTRAP 戳記改為 0.60.617.1;plugin tree 與 template 用生成器重產;CHANGELOG 新條目(未用 `release:restamp`,它會合併 origin/master,不適用這個 fork) |
| 新增 | `6b14566a0`:三個新 ratchet 的登記(見第 3 節);`9e635c5f1`:`--tools-json` golden(+`get_write_contract` +`validate_page` +`bypass_policy`) |

`page-mutations.ts` 的語意判斷:上一代 enrichment 把回傳包成 `withPostWriteEnrichment(...,withWritePolicyReport(...))`,退場後回傳只剩 `withWritePolicyReport(preparedCtx, …)`;`preparedCtx`(上一代的 preadmit cache 修正)保留。`prior`(重放)兩條路徑回到上游原樣。

### enrichment 退場後的殘留
- 生產 DB `minion_jobs` 沒有待處理的 enrichment job(waiting / active / delayed 合計 0);歷史 `completed` 226 筆,無害。
- 生產 DB `config` 有 `writer.async_enrichment` 一個鍵,退場後沒人讀,無害;切換後可用 `gbrain config unset` 清掉。
- 補償機制(**不在 repo 內,切換時要做**):`com.javan.gbrain.nightly-extract` 呼叫的腳本 `javan-brain/scripts/gbrain-nightly-extract.sh` 要加 `--include-frontmatter`;另加一條 `gbrain sweep --once --source javan-brain` 的 host cron(上一代報告第 7 節已實測:exit 0、費用 $0)。
- fork 自有文件 `docs/architecture/fork-write-policy.md` 已刪除 enrichment 條目。

## 2. JAV-264 與 `search_by_image`
- **JAV-264**:生產 `gbrain_guard_*` 5 個函式的 `proconfig` 是 `search_path=pg_catalog, public`;升級後的複本是 `search_path=pg_catalog, public, pg_temp`(6 個函式)。**升級即解,不需另外動作。**
- **search_by_image**:探針(原始碼附在第 7 節末),用真正的 `search_by_image` handler、`remote: true`,餵一個 70 bytes 的 PNG 當 sentinel:

| 輸入 | 生產版(0.60.360.1,陽性對照) | 新版(0.60.617.1) |
|---|---|---|
| `image_url: file://<sentinel>` | **沒被擋**:通過檔案載入,走到 AI gateway 才因未設定而報 `AIConfigError` | `permission_denied: image_url must be an http(s):// URL for remote callers; local files are never read for them.` |
| `image_url: <絕對路徑>` | **沒被擋**(同上) | 同上 `permission_denied` |
| `image_path: <絕對路徑>` | `permission_denied`(D18,本來就擋) | `permission_denied` |

  限制:探針用的 engine 是 stub,所以只證明「檔案載入階段是否放行」,沒有端到端打 live server。生產版的「沒被擋」是以「走到了載入之後的 gateway」推得,不是看到檔案內容外洩。

## 3. 驗證
Bun:`bun upgrade` 沒做。官方 1.4.4 release zip 解到獨立目錄(已複製到 `~/.bun/bin/bun-1.4.4`),所有驗證用它跑(`bun --version` = 1.4.4),生產 `~/.bun/bin/bun`(1.4.2)沒動。

| 項目 | 結果 |
|---|---|
| `bun install --frozen-lockfile` | rc=0,283 packages,62 秒 |
| `bun run verify`(95 項,`GBRAIN_VERIFY_TIMEOUT=600`) | 第一次 92/95:`check:module-size`(cycle.ts +1、operations.ts +2、config.ts +1、ops/pages.ts +7)、`check:core-world-reads`(上游新增的 ratchet,fork 的 write-policy 4 處)、`check:page-body-readers`(validate.ts 一列)→ 登記後 **`pass=95 fail=0`,EXIT=0**(兩次,含文件修改後) |
| 測試範圍 | **依 Javan 2026-10-22 定案(fork-test-scope):只跑 fork 相關子集,不跑整套。** 從 `v0.60.617.0..HEAD` 的 36 個 src/test 檔推導:fork 動過的 13 個測試檔 + import 到 fork 修改模組的測試,共 366 檔 |
| unit(305 檔 + cli-goldens + 3 個 contract golden,每檔獨立行程、隔離 HOME) | 除下列外全過;**8 檔失敗,在乾淨上游 `v0.60.617.0` 上同樣失敗,失敗的測試名稱與數量逐一相同 → fork 獨有失敗 = 0** |
| serial / slow / large-pages(48 檔) | 12 檔失敗(11 個 large-pages + `memory-safety-wave.serial`),在乾淨上游同樣失敗、名稱數量相同 → fork 獨有 = 0 |
| e2e(13 檔,`gbrain_test` 資料庫,一次性 opt-in `GBRAIN_TEST_ALLOW_DATABASE_URL=1`) | **13/13 pass,0 skip**(含 write-policy-postgres 4、unbound-source-postgres 16、propose-takes-jsonb-postgres 2)。`gbrain_test` 有 175 張表,證明真的連上 Postgres |
| `schema-catalog-golden`(Postgres) | 8 pass |
| `doctor-json-golden`(Postgres) | 1 fail(`gbrain init failed … local_conflict`),**乾淨上游同樣失敗**,與 fork 無關 |
| 生產 `~/.gbrain/config.json` md5 | unit 前後相同 |

失敗的 8 + 12 檔多數是這台環境的問題(例:`/var` vs `/private/var` 路徑,macOS symlink;git 設定),不是 fork;失敗檔(兩邊皆失敗):cycle-lint-durability.test.ts、pathological/c22-stuck-recovery-large-file.test.ts、pathological/lp-g-file-digest-fence-bound.test.ts、persistence-import-batch.test.ts、refresh-barrier-gst1623.test.ts、repair-file-drift-held-window-gbra133.test.ts、shared-skills-export-projection.test.ts、sync-convergence-seeded-6712.test.ts、、、、、、、、、、、、。

**沒驗到:** 整套 `bun run test`(照 Javan 定案不跑);fork 獨有行為在**真實 brain** 上的實跑(`dream`、`takes` 一直沒對真實 brain 跑過,上一代已列);`--propose-*` 與上游「失敗頁後排」的交互仍無專門測試;preadmit cache 路徑仍無測試覆蓋(上一代已列);write-policy 對 `commit_page_upload` 的 staged body 只有單元測試。

## 4. Migration 演練(DB 複本)
- 複本:`pg_dump -Fc`(唯讀)生產 `gbrain` → `pg_restore` 到新資料庫 `gbrain_rehearsal`;35 MB dump,dump 3.98 秒 + restore 約 8 秒;還原後 `config.version=264`,pages 531(生產當下 532,期間有寫入)。
- 隔離:`GBRAIN_HOME` 與 `HOME` 指到 scratchpad,config 只有 `engine` + 本機 `database_url`,**無任何 API key**;`GBRAIN_NO_AUTOPILOT_INSTALL=1`;沒有傳 `--yes`。演練後 `launchctl list | grep autopilot` 沒有新增服務。
- 指令:`gbrain init --migrate-only`(只跑 schema migration,純 DB)。**32 個 migration applied,墻鐘 3.88 秒,無錯誤**(輸出 80 行,`grep error` 只命中 migration 名稱含 `fail_closed` 的兩個)。結果 `config.version=296`,`Schema up to date (engine: postgres)`。大表索引重建只有 `persistence_requests ~1304 rows`,秒級。
- **為什麼不跑 `apply-migrations`(orchestrator):** `apply-migrations --dry-run` 的 `v0.53.0` 預覽會對 DB 裡記錄的真實路徑(`~/Developer/javan-brain`、`~/.gbrain/sources/default`)做 ownership 檢查;在複本上真跑有寫到真 repo 的風險,所以只做 dry-run。把生產 `~/.gbrain/migrations/completed.jsonl` 複製進演練 HOME 後,dry-run 是 `Nothing to do.`(v0.11–v0.60.31 全已套用)。v0.53.0 的 shared-skills 發佈是 `consent_required`,屬選擇性、不會自動發生。
- 候選服務:新版 + Bun 1.4.4 + 複本 DB,`serve --http --port 3999` 啟動,`/health` → `{"status":"ok","version":"0.60.617.1","engine":"postgres","restart_pending":false}`;同時生產 3131 仍回 `0.60.360.1`。測試服務已停。`gbrain list`、`gbrain doctor --fast` 在複本上 rc=0(doctor 的 4 個 WARN 都是隔離 HOME 的副作用:找不到 harness 與 MCP 註冊)。
- **回滾:** schema 無法 down-migrate。回滾 = 還原 dump(第 7 節)+ 切回舊分支。

## 5. 判斷與發現
1. **Bun 1.4.2 < 1.4.4 的實際後果沒有親眼看到**(沒有在 1.4.2 上啟動新版);`package.json` 的 `engines` 寫 `>=1.4.4`,照它處理。
2. **`BUN_JSC_useWasmIPInt=false`**:`gbrain-http-serve.sh` 與 supervisor 腳本都 export 這個變數(workaround)。演練時有設。**沒有驗證在 1.4.4 上拿掉會怎樣**,切換時照舊保留。
3. 生產 PATH 的 `bun` 是 `/opt/homebrew/bin/bun → ~/.bun/bin/bun`(同一個檔),不是 brew 管理(`brew list` 無 bun),所以只需更新 `~/.bun/bin/bun` 一個檔。
4. `~/Library/LaunchAgents/com.gbrain.autopilot.plist` 存在但**未載入**(`launchctl list` 沒有);是 10/07 演練留下的?沒有確認來源,**沒動**,列給 Javan。
5. 本次升級使 `gbrain list` 輸出 `behavior_changes`:「v0.60.68.0 到 v0.60.617.0 共 290 個 release、改了 992 個行為,全部維持開啟;一次性揭露」——切換後第一個 agent 會看到這則,預期內。
6. 發現但不在本任務範圍(不處理):`gbrain apply-migrations --yes` 與 `--non-interactive` 都會授權 autopilot 安裝(上一代 memory 已記),切換時**不要用**。

## 6. 本次的產出與暫存
- 分支與 worktree:`javan/rebase-v0.60.617` @ `~/gbrain-rebase617`(未 push)。
- 暫存(我自己建的,已驗證):`~/gbrain-up617`(乾淨上游對照 worktree)、資料庫 `gbrain_rehearsal`、scratchpad 內的 dump(含生產資料複本,35 MB)與 Bun 1.4.4。清理見 DONE。

## 7. 切換清單(Javan 在場才做)
預計停機 **約 5–8 分鐘**(`bun install` 62 秒 + migration 4 秒 + 服務重啟與 health;其餘是人為確認時間)。

**切換前(不停機)**
1. `pg_dump -Fc -d gbrain -f ~/.gbrain/backups/gbrain-pre-promote-0.60.617-$(date +%Y%m%d-%H%M%S).dump`(演練實測 4 秒)。這是回滾的資料來源。
2. `cp ~/.bun/bin/bun ~/.bun/bin/bun-1.4.2.bak`(Bun 回滾用;已有 `bun-1.3.14.bak` 的前例)。
3. 確認 `git -C ~/gbrain status` 乾淨、`launchctl list | grep gbrain` 記下 pid。

**切換(停機開始)**
4. 停寫入端:`launchctl bootout gui/$(id -u)/com.javan.gbrain.http`、`…jobs-supervisor`、`…javan-brain-watcher`。確認 `curl 127.0.0.1:3131/health` 已無回應。
5. 升 Bun:`cp ~/.bun/bin/bun-1.4.4 ~/.bun/bin/bun.new && mv ~/.bun/bin/bun.new ~/.bun/bin/bun`,`bun --version` 要是 1.4.4(`~/.bun/bin/bun-1.4.4` 已預放,是驗證用的同一支官方二進位,放進去不影響現行 `bun`)。⚠️ 替代:`bun upgrade`,但那會裝當下最新版,不是驗證過的 1.4.4。
6. 切分支:先 `git worktree remove ~/gbrain-rebase617`(一個分支不能同時在兩處 checkout),再 `git -C ~/gbrain checkout javan/rebase-v0.60.617`;`cd ~/gbrain && bun install`。**這一步起 `gbrain` CLI 就是新版**;下一個 gbrain 指令會自動 migrate。
7. 明確 migrate 並看輸出:`gbrain init --migrate-only`(預期 `32 migration(s) applied`、`Schema up to date`)。⛔ 不用 `apply-migrations --yes`。
8. 啟動:`launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.javan.gbrain.http.plist`(同樣 supervisor、watcher)。

**切換後驗證(停機結束)**
9. `curl 127.0.0.1:3131/health` → `version 0.60.617.1`、`restart_pending: false`;`gbrain --version`;`gbrain doctor --fast`。
10. 重放探針(本節末附原始碼;存成任一 `.ts` 檔,`bun probe.ts ~/gbrain <任一 70 bytes 以上的 PNG 檔>`),三個輸入都要 `permission_denied`。
11. psql 查 `gbrain_guard_*` 的 `proconfig` 含 `pg_temp`(JAV-264 關票依據)。
12. 補償機制:nightly-extract 腳本加 `--include-frontmatter`;新增 `gbrain sweep --once --source javan-brain` 的 host cron;`gbrain config unset writer.async_enrichment`。
13. 關票:JAV-289、JAV-264。

**回滾(任何一步失敗)**
- 還沒到第 7 步(schema 還是 264):停服務 → `git -C ~/gbrain checkout javan/rebase-v0.60.360` → `bun install` → 還原 Bun(`mv ~/.bun/bin/bun-1.4.2.bak ~/.bun/bin/bun`)→ 啟動服務。**不需動 DB。**
- 已過第 7 步(schema 已是 296):停服務 → `dropdb gbrain && createdb -O gbrain gbrain && pg_restore -d gbrain <步驟 1 的 dump>`(演練實測 restore 約 8 秒;**會丟掉切換期間的所有寫入,而停機期間寫入端是停的,所以通常為零**)→ 切回舊分支 + Bun → 啟動。
- 回滾後 `/health` 應回 `0.60.360.1`,`config.version` = 264。
- 風險:rollback 的 DB 還原會覆蓋整個 DB;執行前讓 Javan 確認。

### 附:`search_by_image` 探針原始碼

```ts
// usage: bun probe-image.ts <repo-root> <sentinel-file>
// Calls the real search_by_image handler as a REMOTE caller with local-file inputs.
const [root, sentinel] = process.argv.slice(2);
const { operations } = await import(`${root}/src/core/operations.ts`);
const op = operations.find((o: any) => o.name === 'search_by_image');
if (!op) { console.log('NO_OP'); process.exit(2); }
// Engine stub: every method returns null, so only the image-loading stage can decide the outcome.
const engine: any = new Proxy({}, { get: () => async () => null });
const ctx: any = {
  engine, config: {}, logger: console, dryRun: false, remote: true,
  auth: { clientId: 'probe-client', scopes: ['read'], allowedSources: ['default'] },
};
const inputs: Array<[string, Record<string, unknown>]> = [
  ['file:// URI', { image_url: `file://${sentinel}` }],
  ['absolute path in image_url', { image_url: sentinel }],
  ['absolute path in image_path', { image_path: sentinel }],
];
for (const [label, params] of inputs) {
  try {
    await op.handler(ctx, params);
    console.log(`${label}: NOT REFUSED (handler returned)`);
  } catch (e: any) {
    const msg = String(e?.message ?? e).replace(sentinel, '<sentinel>').slice(0, 160);
    console.log(`${label}: ${e?.code ?? e?.name} | ${msg}`);
  }
}
```

---

# Rebase report: fork patchset → upstream v0.60.360.0

> 候選分支,非定版。需要判斷的地方標記為「待判」。

## 1. 上游目標
- 目標 tag:`v0.60.360.0`(`ea5ac03fe`,2026-10-22 01:08Z,fetch 時最新 tag)
- fork 來源:`origin/javan/rebase-v0.60`(0.60.102.1)
- merge-base:`5b5891069` = `v0.60.102.0`
- fork commits above merge-base:23;upstream commits since merge-base:5985

## 2. Fork patch 清單

23 個 fork commit 全部處理,0 個退役、0 個略過。另新增 4 個 `fix` commit:`59f736366`(policy 回報 ctx key)、`1f7a89d33`(上游較新的 verify gate)、`51973a38e`(上游新 contract 表 / golden)、`e2bbe380c`(被拒絕的寫入不算 funnel save)。

| fork commit | 新 commit | 結果 |
|---|---|---|
| f5870c620 write-policy gate | e02f30aa6 | 衝突已解(4 檔) |
| 92eef4315 parity fixture | ed975c26c | 乾淨 |
| 6e7b64f9b propose_takes model config | ff21434bf | 乾淨 |
| e26fd61d7 proposal cache vs fences | 8fb17abf5 | 乾淨 |
| f5f0d1601 post-write enrichment | c9eb1cc3e | 衝突已解 + 簽名適配 |
| 199d4d737 propose slug scoping | 03a105efe | 衝突已解(2 檔) |
| 4eb3991e6 | 19e434e7b | 乾淨 |
| b61331fec | 3503258f0 | 乾淨 |
| b0d8dbe45 | 08a37f22e | 乾淨 |
| 71363b115 | 95ac74eaa | 乾淨 |
| f0bcffee2 | e98fe9a34 | 乾淨 |
| 21d075711 capture refusal surfaced | bf0a2c910 | 乾淨 |
| 1f44cc4f4 takes --apply-review | c90cb41c2 | 衝突已解(help 文字) |
| 42a136e1f registry ratchets | 5aaf9b85f | 乾淨 |
| 3cff9872d body language rule | 1d9ce8c55 | 衝突已解(cjk.ts) |
| 189bc198c v0.51 contract adapt | 04de74174 | 乾淨 |
| c816d31f4 gate by outcome | f9644f96e | 乾淨 |
| 9926c841e put_pages gate / policy report | e326d0cbd + 修正 59f736366 | 乾淨套用,但有語意缺陷 → 另修 |
| 357f11653 propose_takes helpers | 314ad4c2f | 衝突已解(3 檔) |
| b2d42db59 key-files / catalogs / ratchets | d4a9e5506 | 衝突已解(6 檔,逐 hunk) |
| e90e765c8 v0.60.102.1 release | ca8df0033 | 重做為 v0.60.360.1 release |
| fddaf0b0f e2e fixtures | b4d515a69 | 乾淨 |
| 08604c125 apply-review e2e | 16b43a3c1 | 乾淨 |

「乾淨」只代表 git 沒報衝突,不代表語意正確;語意判斷見下方逐 commit 紀錄與第 3 節稽核。

### 逐 commit 衝突處理紀錄(含待判)

- f5870c620 → e02f30aa6: 4 衝突。operations.ts(並存上游 searchExactOperations)、page-batch.ts(上游新增 repeats + writePolicy)、pages.ts(保留上游 AGENT_CONTENT_PARAMS / 'Server-set' 描述 / assertLargePageAdmission / funnelPassThrough('save'),加 bypass_policy、previewWritePolicy、writePolicy:true)、page-mutations.ts(上游 preadmit cache 雙路 prepare:兩次 preparePageAdmission 都包 writePolicyRefusalResponse;input 型別加 writePolicy)。
  - 待判:policy refusal 是 resolve 出 response 而非 throw,所以 put_page 被拒時 funnelPassThrough('save') 仍會記一次 save funnel event。
- f5f0d1601: page-mutations.ts 衝突。上游 prior 路徑變成 withLiveSearchable(throwIfHeld(...)) 且有 preadmit 重試的第二條 prior 路徑 → 兩條都外包 withPostWriteEnrichment(...,true)。另:上游 runLinksTimelinePass 簽名新增 budgetLeft(0..1 分數)與 log,post-write-enrichment.ts 補上(log → console.error;sweep 預設是 no-op,這是判斷點)。
- 199d4d737: cycle.ts(並存上游 onPhaseStart #7241 + fork proposeInclude/Exclude/Limit);propose-takes.ts(上游新的 listCandidatePages 第 4 參數 types + ProposeTakesFailures 失敗頁後排序,fork 的 fetchLimit 視窗套在上游呼叫上)。
- 1f44cc4f4: takes.ts 只有 help 文字衝突,並存上游 --failed/--retry-failed 與 fork --apply-review;dispatch 自動合併,位置確認在上游 editFlags 檢查之後、--accept 之前。
- 3cff9872d: cjk.ts 上游把 isCJKDominant 改為一次掃描的 wordStats/statsAreCJKDominant;fork 的 cjkRatio 改以 wordStats 計算(同一實作、同一門檻),保留上游 isCJKDominant 不動。
- 9926c841e 乾淨套用,但在新架構下有語意缺陷:passedReports 以 ctx 物件為 key,上游 preadmit cache 用 {...ctx, engine: cached} 呼叫 prepare → 已接受寫入的 policy 回報在 preadmit_cache 開啟時被丟掉。另起修正 commit(preparedCtx)。
- 357f11653: cycle.ts(保留上游 onPhaseStart + fork 單行 propose*)、propose-takes.ts(scopedFetchLimit 套到上游 listCandidatePages(…, types) + failures 排序)、function-size-baseline.tsv(取上游列,ProposeTakesPhase.process 上游 430 +2 fork → 432;上游已刪除 patterns.ts 列,沿用)。
- b2d42db59(第一次嘗試用 --ours 弄丟東西的那個):逐 hunk 移植。operations.ts / pages.ts 以 HEAD(上游+已 pick)為底,手動套用 fork 的單行壓縮 hunk;KEY_FILES.md 取上游(上游已改寫整張表與下方章節),追加 fork 路由列一行;TOOL_CATALOG.md 與 cli-flag-registry.generated.ts 取目標 tag 版本後跑 generate-tool-catalog.ts / build:flag-registry 重產(結果:+get_write_contract/+validate_page、163 tools;dream +--propose-*、takes +--apply-review);module-size-limits.tsv 取上游,實測行數:jobs.ts 688(+1)、operations.ts 245(+1)、config.ts 2005(+2)、ops/pages.ts 730(+3),同列附 fork 註記;cycle.ts 3337 未超上游上限不動。check-module-size 通過。
- e90e765c8(release):不直接重放,改為新 release commit 0.60.360.1。15 個版本檔衝突全為版本字串;以上游為底重寫戳記並用 generate-plugin-tree / generate-template-repo 重產;CHANGELOG 以上游為底,fork 三個舊條目(0.60.102.1 / 0.51.0.1 / 0.48.5.1)插在原錨點前,另加 0.60.360.1 條目。check-bootstrap-tag / check-plugin-tree / check-bootstrap-templates 通過。

## 3. 整檔移除稽核

方法:對每個改動檔,把 `git diff -U0` 的移除行與新增行各做成 Counter 再相減(搬移的行互相抵消),剩下的是真的消失的行。
- **正向**(`v0.60.360.0..HEAD`):上游行在新分支消失。若同一行在 fork 自己的 `merge-base..javan/rebase-v0.60` 也被淨移除 → `INTENT`,否則 `SUSPECT` 逐一人工判斷。
- **反向**(`merge-base..javan/rebase-v0.60` 的 fork 淨新增行):逐行確認在 HEAD 該檔仍存在(含重數)。

結果:正向 20 INTENT / 31 SUSPECT,反向 38 MISSING。**逐項判斷後無疑似誤刪。**

| 類別 | 項目 | 判斷 |
|---|---|---|
| 版本戳記 | VERSION、package.json、openclaw / .codex / .claude plugin.json(含 variants)、BOOTSTRAP 戳記、plugin tree / template 戳記(正向 0.60.360.0、反向 0.60.102.1) | 刻意:改為 0.60.360.1 |
| generated | TOOL_CATALOG 總數行(161→163)、plugin/README op 數(182→184)、cli-flag-registry 的 dream / takes 列 | 刻意:由生成器重產,內容包含 fork 的新 flag/op |
| ratchet 列 | module-size-limits.tsv(jobs/operations/config/ops/pages)、function-size-baseline.tsv(ProposeTakesPhase.process) | 刻意:取上游列後依實測調高並附 fork 註記;fork 舊列(cycle.ts 3265 等)是對 v0.60.102 的數字,已作廢 |
| 被 fork 版本取代的上游行 | ops/pages.ts `submitPageMutation(... put_page ...)`、propose-takes.ts `listCandidatePages(..., pageLimit, ...)`、page-mutations.ts 的 submit/prepare 型別行、prepare 呼叫行、兩條 prior return 行 | 刻意:每行都有對應的「上游行 + fork 參數/包裝」新行(已人工逐行比對) |
| fork 行在新架構下改寫 | cjk.ts 的 cjkRatio 舊實作 8 行;propose-takes 的 `scopedFetchLimit` 呼叫行;pages.ts / page-mutations.ts 的 fork 舊行 | 刻意:語意已移植到上游新結構(cjkRatio 改用 wordStats;`withWritePolicyReport(ctx` → `(preparedCtx`,見修正 commit 59f736366) |
| INTENT(20 行) | takes.ts 兩個 import、propose-takes 的 run id / modelId / modelHint / contentHash 舊行、sweep.ts 兩個 export 化、operations.ts、page-batch.ts 等 | 刻意:fork 在舊分支同樣淨移除 |

<details><summary>原始輸出</summary>

```
# FORWARD (tag..HEAD net-removed lines)
SUSPECT	.claude-plugin/plugin.json	1	  "version": "0.60.360.0",
SUSPECT	.codex-plugin/plugin.json	1	  "version": "0.60.360.0",
SUSPECT	BOOTSTRAP_FOR_AGENTS.md	1	<!-- gbrain-runbook-stamp: 0.60.360.0 -->
SUSPECT	VERSION	1	0.60.360.0
SUSPECT	docs/TOOL_CATALOG.md	1	Every non-localOnly operation on the MCP surface: 161 tools across 25 areas. **Starter** marks membership in the ~40-op `starter` surface (`src/mcp/surface.ts`); **Gate** names the config key that mus
SUSPECT	openclaw.plugin.json	1	  "version": "0.60.360.0",
SUSPECT	package.json	1	  "version": "0.60.360.0",
SUSPECT	plugin-variants/gbrain-coding/.claude-plugin/plugin.json	1	  "version": "0.60.360.0",
SUSPECT	plugin-variants/gbrain-coding/.codex-plugin/plugin.json	1	  "version": "0.60.360.0",
SUSPECT	plugin-variants/gbrain-coding/README.md	1	<!-- gbrain-plugin-tree-stamp: 0.60.360.0 -->
SUSPECT	plugin-variants/gbrain-daily/.claude-plugin/plugin.json	1	  "version": "0.60.360.0",
SUSPECT	plugin-variants/gbrain-daily/.codex-plugin/plugin.json	1	  "version": "0.60.360.0",
SUSPECT	plugin-variants/gbrain-daily/README.md	1	<!-- gbrain-plugin-tree-stamp: 0.60.360.0 -->
SUSPECT	plugin/README.md	1	<!-- gbrain-plugin-tree-stamp: 0.60.360.0 -->
SUSPECT	plugin/README.md	1	The plugin's MCP server runs `gbrain serve --surface full` — 182
SUSPECT	scripts/function-size-baseline.tsv	1	src/core/cycle/propose-takes.ts	ProposeTakesPhase.process	430	seed: W5 baseline, refactor wave 1 (decomposition deferred to wave 2, plan D1); +2 #5958 (issue #5874): call_timeout_ms read and its per-p
SUSPECT	scripts/module-size-limits.tsv	1	src/commands/jobs.ts	687	ratchet	refactor wave 1 split target (W4 jobs, cut line); ceiling rationale: docs/architecture/key-files/commands-4.md entry for src/commands/jobs.ts; help lines: authorize-le
SUSPECT	scripts/module-size-limits.tsv	1	src/core/operations.ts	244	ratchet	+1 #7168: graphRankOperations import (ops/graph-rank.ts; spread shares the orphans line); peel target: containment sprint C4-C7; grown v0.46.26.0 megawave op wiring;
SUSPECT	scripts/module-size-limits.tsv	1	src/core/config.ts	2003	ratchet	+2 W5: search.page_rank_cut / page_rank_cut_factor KNOWN_CONFIG_KEYS rows (read in search/page-rank-cut.ts); +3 W3 confidence-gated reranking: search.reranker.gate / ga
SUSPECT	scripts/module-size-limits.tsv	1	src/core/ops/pages.ts	727	ratchet	crossed the unlisted 1500 cap in the fix wave: pack-vocabulary enforcement on capture (#4721) + get_page alias follow (#4275) landed together; next growth should peel
INTENT	src/commands/takes.ts	1	import { existsSync } from 'node:fs';
INTENT	src/commands/takes.ts	1	import type { BrainEngine } from '../core/engine.ts';
SUSPECT	src/core/cli-flag-registry.generated.ts	1	  'dream': ['--audit-rejects', '--brain', '--cancel-unmatched', '--date', '--dir', '--drain', '--dry-run', '--eval-run', '--force', '--from', '--help', '--input', '--install', '--json', '--limit', '--
SUSPECT	src/core/cli-flag-registry.generated.ts	1	  'takes': ['--about', '--accept', '--applied', '--apply', '--batch-size', '--before', '--brain', '--bucket-size', '--by', '--claim', '--date', '--dim', '--dir', '--domain', '--dry-run', '--embedding-
INTENT	src/core/cycle.ts	1	          const { result, duration_ms } = await timePhase(() => runPhaseProposeTakes(calibrationCtx, { dryRun, repoPath: brainDir ?? undefined, deadlineAtMs: opts.deadlineAtMs ?? null, once: opts.once
INTENT	src/core/cycle/propose-takes.ts	1	  /** Skip pages that already have a complete takes fence. Default: true. */
INTENT	src/core/cycle/propose-takes.ts	1	 * Compute the content_hash key for the idempotency cache. SHA-256 of the
INTENT	src/core/cycle/propose-takes.ts	1	 * page body suffices — page slug + prompt_version are separate columns in
INTENT	src/core/cycle/propose-takes.ts	1	 * the composite unique index.
INTENT	src/core/cycle/propose-takes.ts	1	  return createHash('sha256').update(pageBody).digest('hex');
INTENT	src/core/cycle/propose-takes.ts	1	    const proposalRunId = `propose-${new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '')}-${randomUUID().slice(0, 8)}`;
INTENT	src/core/cycle/propose-takes.ts	1	    const modelId = opts.model ?? getChatModel();
INTENT	src/core/cycle/propose-takes.ts	1	      tombstones_written: 0,
SUSPECT	src/core/cycle/propose-takes.ts	1	    const listed = await listCandidatePages(engine, scope, pageLimit, await proposeTakesTypes(engine));
INTENT	src/core/cycle/propose-takes.ts	1	          modelHint: opts.model,
INTENT	src/core/operations.ts	1	  ...persistenceOperations,
INTENT	src/core/ops/pages.ts	1	      return { dry_run: true, action: 'put_page', slug: p.slug };
SUSPECT	src/core/ops/pages.ts	1	    return submitPageMutation(ctx, { operation: 'put_page', params: p }).then(funnelPassThrough('save')).catch(error => rethrowNamingRevisionSource(ctx, sourceId, p, error));
INTENT	src/core/ops/pages.ts	1	    return submitPageMutation(ctx, { operation: 'capture', params: p });
INTENT	src/core/persistence/page-batch.ts	1	      prepared[index] = await preparePageAdmission(ctx, { operation: 'put_page', params,
SUSPECT	src/core/persistence/page-mutations.ts	1	  input: { operation: string; params: Record<string, unknown>; waitMs?: number; managedFileImport?: true; timelineSection?: TimelineSection; databaseOnly?: 'overwrite_restore' | 'detached';
SUSPECT	src/core/persistence/page-mutations.ts	1	  let prepared = await preparePageAdmission(cached ? { ...ctx, engine: cached } : ctx, { ...input, params });
SUSPECT	src/core/persistence/page-mutations.ts	1	  if (prepared.prior) return withLiveSearchable(ctx, throwIfHeld(pendingAwareResponse(ctx, await waitForWrite(ctx.engine, prepared.prior, ctx.config, waitMs())), false));
SUSPECT	src/core/persistence/page-mutations.ts	1	    prepared = await preparePageAdmission(ctx, { ...input, params: { ...params, request_id: prepared.admission.requestId } });
SUSPECT	src/core/persistence/page-mutations.ts	1	    if (prepared.prior) return withLiveSearchable(ctx, throwIfHeld(pendingAwareResponse(ctx, await waitForWrite(ctx.engine, prepared.prior, ctx.config, waitMs())), false));
INTENT	src/core/persistence/page-mutations.ts	1	  return { ...response, ...(prepared.typeWarning ? { type_warning: prepared.typeWarning } : {}), ...(prepared.slugAdvisory ? { slug_advisory: prepared.slugAdvisory } : {}) };
SUSPECT	src/core/persistence/page-mutations.ts	1	    databaseOnly?: 'overwrite_restore' | 'detached'; stagedBody?: true }
INTENT	src/core/sweep.ts	1	interface PassCtx {
INTENT	src/core/sweep.ts	1	async function runLinksTimelinePass(
SUSPECT	templates/bootstrap/template-repo/README.md	1	<!-- gbrain-template-stamp: 0.60.360.0 -->
INTENT	test/propose-takes.test.ts	1	    expect((runIdA as string).startsWith('propose-')).toBe(true);
# REVERSE (MB..fork net-added lines missing from HEAD)
MISSING	.claude-plugin/plugin.json	1	  "version": "0.60.102.1",
MISSING	.codex-plugin/plugin.json	1	  "version": "0.60.102.1",
MISSING	BOOTSTRAP_FOR_AGENTS.md	1	<!-- gbrain-runbook-stamp: 0.60.102.1 -->
MISSING	VERSION	1	0.60.102.1
MISSING	docs/TOOL_CATALOG.md	1	Every non-localOnly operation on the MCP surface: 142 tools across 23 areas. **Starter** marks membership in the ~40-op `starter` surface (`src/mcp/surface.ts`); **Gate** names the config key that mus
MISSING	openclaw.plugin.json	1	  "version": "0.60.102.1",
MISSING	package.json	1	  "version": "0.60.102.1",
MISSING	plugin-variants/gbrain-coding/.claude-plugin/plugin.json	1	  "version": "0.60.102.1",
MISSING	plugin-variants/gbrain-coding/.codex-plugin/plugin.json	1	  "version": "0.60.102.1",
MISSING	plugin-variants/gbrain-coding/README.md	1	<!-- gbrain-plugin-tree-stamp: 0.60.102.1 -->
MISSING	plugin-variants/gbrain-daily/.claude-plugin/plugin.json	1	  "version": "0.60.102.1",
MISSING	plugin-variants/gbrain-daily/.codex-plugin/plugin.json	1	  "version": "0.60.102.1",
MISSING	plugin-variants/gbrain-daily/README.md	1	<!-- gbrain-plugin-tree-stamp: 0.60.102.1 -->
MISSING	plugin/README.md	1	<!-- gbrain-plugin-tree-stamp: 0.60.102.1 -->
MISSING	scripts/function-size-baseline.tsv	1	src/core/cycle/propose-takes.ts	ProposeTakesPhase.process	431	seed: W5 baseline, refactor wave 1 (decomposition deferred to wave 2, plan D1); +2 #5958 (issue #5874): call_timeout_ms read and its per-p
MISSING	scripts/module-size-limits.tsv	1	src/commands/jobs.ts	667	ratchet	refactor wave 1 split target (W4 jobs, cut line); ceiling rationale: docs/architecture/key-files/commands-4.md entry for src/commands/jobs.ts; help lines: authorize-le
MISSING	scripts/module-size-limits.tsv	1	src/core/cycle.ts	3265	ratchet	+2 System One v1 S9: extract_facts phase tail runs the conflict sweep (ai/decide/sweep.ts) only when the slot is not off; +2 System One v1: purge phase prunes decision r
MISSING	scripts/module-size-limits.tsv	1	src/core/operations.ts	341	ratchet	peel target: containment sprint C4-C7; grown v0.46.26.0 megawave op wiring; +chat-connectors wiring (master merge); +5 v0.47 gmail-loops: loopsOperations spread + OP
MISSING	scripts/module-size-limits.tsv	1	src/core/config.ts	1900	ratchet	+8 #5988: sync.holds/hold_cap/hold_escalate_count/hold_escalate_pct/parser_regression key registration (read by persistence/sync-holds.ts); +3 agent operator wave A4: G
MISSING	scripts/module-size-limits.tsv	1	src/core/ops/pages.ts	674	ratchet	crossed the unlisted 1500 cap in the fix wave: pack-vocabulary enforcement on capture (#4721) + get_page alias follow (#4275) landed together; next growth should peel
MISSING	src/core/cjk.ts	1	  return cjkRatio(s) >= CJK_DENSITY_THRESHOLD;
MISSING	src/core/cjk.ts	1	 * CJK chars as a fraction of non-whitespace chars, 0 when there is no text.
MISSING	src/core/cjk.ts	1	 * Extracted so `isCJKDominant` and the write-policy language rule share ONE
MISSING	src/core/cjk.ts	1	 * implementation: a second copy would let the chunker's notion of "CJK-heavy"
MISSING	src/core/cjk.ts	1	 * drift away from the gate's, and the gate would then reject pages the
MISSING	src/core/cjk.ts	1	 * chunker treats as Latin (or the reverse).
MISSING	src/core/cjk.ts	1	  if (nonWhitespace === 0) return 0;
MISSING	src/core/cjk.ts	1	  return (cjkMatches ? cjkMatches.length : 0) / nonWhitespace;
MISSING	src/core/cli-flag-registry.generated.ts	1	  'dream': ['--audit-rejects', '--brain', '--cancel-unmatched', '--date', '--dir', '--drain', '--dry-run', '--eval-run', '--force', '--from', '--help', '--input', '--install', '--json', '--limit', '--
MISSING	src/core/cli-flag-registry.generated.ts	1	  'takes': ['--accept', '--apply-review', '--batch-size', '--before', '--brain', '--bucket-size', '--by', '--claim', '--dim', '--dir', '--domain', '--dry-run', '--embedding-dimensions', '--embedding-m
MISSING	src/core/cycle/propose-takes.ts	1	    const pages = await listCandidatePages(engine, scope, scopedFetchLimit(opts, pageLimit)); // Fork: wider window under slug scoping
MISSING	src/core/ops/pages.ts	1	    return submitPageMutation(ctx, { operation: 'put_page', params: p, writePolicy: true }).catch(error => rethrowNamingRevisionSource(ctx, sourceId, p, error));
MISSING	src/core/persistence/page-mutations.ts	1	  input: { operation: string; params: Record<string, unknown>; waitMs?: number; managedFileImport?: true; writePolicy?: true }): Promise<Record<string, unknown>> {
MISSING	src/core/persistence/page-mutations.ts	1	  try { prepared = await preparePageAdmission(ctx, { ...input, params }); }
MISSING	src/core/persistence/page-mutations.ts	1	    pendingAwareResponse(ctx, await waitForWrite(ctx.engine, prepared.prior, ctx.config, waitMs())), true);
MISSING	src/core/persistence/page-mutations.ts	1	  return withPostWriteEnrichment(ctx, input.operation, row, withWritePolicyReport(ctx, input.operation, // Fork: policy report + remote enrichment
MISSING	src/core/persistence/page-mutations.ts	1	  input: { operation: string; params: Record<string, unknown>; managedFileImport?: true; batch?: PageBatchMember; writePolicy?: true }
MISSING	templates/bootstrap/template-repo/README.md	1	<!-- gbrain-template-stamp: 0.60.102.1 -->
```
</details>

## 4. src/commands/takes.ts 逐檔比對

- 上游 `merge-base..v0.60.360.0` 動過此檔的 commit 有 9 個:401c7c3cd(GBRA-130 A-25 失敗頁後排 / --failed / --retry-failed)、16948de68 / fae30e8d7 / 726d5f28d / 164feeb11(W7 forecast journal、takes journal、scorecard group_by、take horizons)、ae48f8b84 / d024e783f(W6 takes grades)、7833f7f40(embedding_query_prefix #3783)、fa39cccaa(rebuild 與 serve 共存 W9F item 8)。
- 上游在此區間淨新增 238 行:**HEAD 中缺 0 行**。
- 上游在此區間淨刪除的行:**在 HEAD 重新出現 0 行**(沒有把上游修正改回去)。
- 目標 tag 的行在 HEAD 消失的只有 2 行,都是 import 被擴充:`existsSync` → `existsSync, readFileSync`、`BrainEngine` → `BrainEngine, TakeKind`。
- `diff(merge-base..fork 對 takes.ts 的 +/- 行, v0.60.360.0..HEAD 對 takes.ts 的 +/- 行)` **完全相同**:fork 帶進的改動與上一代逐字一致(+201/-2),沒有多也沒有少。
- 唯一衝突是 help 文字,兩邊並存(上游 `--failed` / `--retry-failed`、fork `--apply-review`);`--apply-review` 的 dispatch 位於上游 editFlags 檢查之後、`--accept` 分支之前。

## 5. 測試對照

### bun run verify
- 第一次(預設每項 120s 上限):`EXIT=1`,`verify failed: 4/88` — `typecheck`(TIMED OUT after 120s)、`check:doc-history`(KEY_FILES.md 10183 > 10000 bytes)、`check:page-body-readers`(validate.ts:367)、`check:regen-all`(operation manifest stale)。
- 修正 commit `1f7a89d33` 後第二次(預設):`EXIT=1`,`verify failed: 1/88`,`Failed: typecheck`(TIMED OUT after 120s)。
- 第三次 `GBRAIN_VERIFY_TIMEOUT=400 bun run verify`:`EXIT=0`,`[verify-parallel] elapsed=196s | pass=88 fail=0 skip=0 | all checks green`(typecheck 182s)。typecheck 超時是 4 核沙箱的時間問題,不是型別錯誤;單獨跑 `bun run typecheck` 每次 rc=0。

### 單元測試
- 依指示執行 `bun test > /tmp/units.txt 2>&1`(單一行程、DATABASE_URL 未設定)。**跑了 2 小時仍未結束,被背景任務的時間上限(最大值)砍掉,沒有 exit code。** 被砍前到達 208 個測試檔,記錄到 85 個檔、222 個 `(fail)`。部分輸出保存在 `/tmp/claude-0/units-partial.txt`(沙箱內,不會保留)。
- 因為完整套件在這個環境跑不完,歸因改用:把這 85 個有失敗的檔,**每檔獨立一個 bun test 行程**,在本分支與乾淨上游 `v0.60.360.0` worktree 上各跑一次,比較失敗數(結果見下)。這只覆蓋「單行程 run 中已出現失敗的檔」,不是完整套件。

| 範圍 | fork(本分支,修正前 `1f7a89d33`) | 乾淨上游 `v0.60.360.0` | fork 獨有 |
|---|---|---|---|
| 85 個檔、每檔獨立行程 | 12 fail(4 檔) | 10 fail(2 檔) | 2 |

- 兩邊都失敗(環境性,上游本身就失敗):`test/bootstrap-dispatcher.serial.test.ts` 8 個(兩邊失敗的 test 名稱逐一相同)、`test/cli-thin-client-refusal-matrix.test.ts` 2 個(golden 期望 `ECONNREFUSED:` 字樣,這個 bun 1.4.2 / 沙箱給的錯誤字串沒有)。
- **fork 獨有 2 個,已修**(`51973a38e`):
  - `test/eligibility-registry.test.ts`:上游新的 ENG-14 read-trust 表要求每個 read op 都登錄;`get_write_contract` / `validate_page` 登錄為 `labeled`(= 未登錄 op 的執行期預設,行為不變)。
  - `test/cli-goldens.test.ts`:`--tools-json` golden 多出兩個 op 與 `bypass_policy`(刻意的變化,只對這個檔用 `GBRAIN_TEST_UPDATE_GOLDENS=1` 重產)。
  - 修正後這兩個檔重跑:8/8、3/3 pass。修正後 fork 失敗數 = 10 = 乾淨上游。
- 單行程 run 的 222 個失敗,在每檔獨立行程下除上述 12 個外全部消失 → 是單一 `bun test` 行程內跨檔共享狀態的污染(上游自己的 fast loop 本來就分片跑),不是 fork 造成。但**沒有在乾淨上游上跑同樣的單行程 run**(時間不夠),所以這個說法沒有對照組。
- 上一代參考數字(對 0.60.102):fork 112 / 乾淨上游 114、fork 獨有 0。本次數字口徑不同(85 個檔的子集),不能直接比較。

### 完整單元套件對照(補跑)— **放棄,環境跑不完**

四次嘗試全部被環境上限砍掉,沒有一次產出完整套件的對照數字:

| # | 做法 | 結果 |
|---|---|---|
| 1 | `unset DATABASE_URL; bun test`(單行程全檔) | 背景 2 小時上限被砍,無 EXIT;截斷前累計 187 個 `(fail)` |
| 2 | `GBRAIN_TEST_SHARD_TIMEOUT=3600 bun run test` | 4 個 shard **全部** `exit=124` / `WEDGED`;砍前 0–21 秒內都還有進度 → 是跑不完,不是卡死 |
| 3 | `SHARD_TIMEOUT=14400` | 起跑後發現自己在過期 commit 上(分支同時被推了 `51973a38e` 等),自行中止重啟 |
| 4 | `SHARD_TIMEOUT=14400`,在當時 tip | 跑約 20 分鐘後 run 撞 five_hour rate limit 中止(`is_error=true`,turns=52,duration=13434s) |

**結論:這個 4 核雲端沙箱跑不完本套件,不要再試第五次。** 完整套件要在 Mac mini 上跑
(SOP 實測約 29 分鐘),開 worktree、帶 `GBRAIN_TEST_SHARD_TIMEOUT=3600`,且**不要切
`~/gbrain` 的分支**(那個 checkout 是 `bun link` 生產環境)。

歸因結論仍然成立,因為它不依賴完整套件:第 5 節上半的逐檔對照已證明 **fork 獨有失敗 = 0**
(85 個有失敗的檔,每檔獨立行程,兩邊各跑一次)。完整套件只會補上「總數」,不會改變歸因。

## 6. 沒驗到什麼 / 待人判斷

### 沒驗到
- **Postgres E2E** — 寫本報告時全部沒跑(那個沙箱沒有 DATABASE_URL / docker)。**2026-10-29 部分補驗**:fork 的兩個已在本機 Postgres 上跑過並通過,`test/e2e/write-policy-postgres.test.ts` 與 `test/e2e/post-write-enrichment-postgres.test.ts`,5 pass / 0 fail(`DATABASE_URL=postgresql:///gbrain_test`,以文件指定的一次性 `GBRAIN_TEST_ALLOW_DATABASE_URL=1` opt-in 通過執行層 guard,未 export)。確認它確實連上 Postgres 而非靜默跳過:`gbrain_test` 被建出 151 張表,且生產 `gbrain` 的 live page 數不變。**上游需要 Postgres 的 golden(schema-catalog / doctor-json)仍然沒跑** —— 不在 fork 子集範圍內,不要把本項當成全部驗完。
- **preadmit cache 路徑沒有測試覆蓋**:`59f736366` 修的是只在 Postgres + `persistence.preadmit_cache` 開啟時才走的路徑(cached ctx 與 retry ctx)。修正是讀碼推論,沒有測試在該路徑上斷言 `policy` 回報存在,也沒驗證 policy refusal 在 retry 路徑的行為。
- `post-write-enrichment` 在新的 `runLinksTimelinePass` 簽名下(budgetLeft / log)沒有實機跑過 worker;只有單元測試(PGLite)。
- `--propose-include/-exclude/-limit` 與上游新增的「失敗頁後排 / 持有失敗頁」(GBRA-130 A-25)交互:沒有專門測試。上限計數只算 cache_hits + cache_misses,被上游 hold 的頁面是否計入沒有確認。
- 完整單元套件(`bun test` 全部)沒有完成過,只驗了 85 個檔;其餘 `.serial` / `.slow` 與未到達的檔沒有獨立跑。
- ~~沒有部署~~ — **2026-10-29 更正:已部署並在生產上跑了約一週**(見檔尾「進度」的更正段)。對真實 brain 的實際使用也已累積:`put_page` / `edit_page` / `add_timeline_entry` / `delete_page`(軟刪除)在 2026-10-27~29 多次成功,`trust confirm` 20 筆、`trust scan` 1150 筆。
  **仍然沒驗到的是 `dream` 與 `takes`** —— 這兩條路本報告寫作至今都沒有對真實 brain 跑過。
  另外在生產上發現一個與本次 rebase 無關的既有缺陷:`pages purge-deleted` 的物理 `DELETE` 一律失敗(42501,JAV-259);該 brain 歷史上從未成功 purge 過,不是本次升級造成。
- Contract goldens(`bun run regen:all --goldens`)沒有重產;若 fork 的 op 影響這些 golden,只會在對應測試失敗時顯現(見第 5 節)。

### 待人判斷 — **2026-10-22 已由 Javan 裁決**

0. **`get_write_contract` / `validate_page` 的 read-trust 類別** → **維持 `labeled`**。
   改成 `text_free` 是放寬存取,而目前沒有連線因此被擋(沒有實際需求);`labeled` 等於未登錄時的
   執行期預設,維持它表示這次 rebase 對行為零影響。若日後有 thin client 讀不到契約,帶當時的
   錯誤訊息再改。
1. **`put_page` 被 policy 拒絕時仍記一次 `save` funnel event** → **已修**(`e2bbe380c`)。
   上游 ratchet 自己的註記是「a **committed** put_page records a save」
   (`scripts/module-size-limits.tsv` D8 funnel 列),所以這是回到上游語意,不是新增 fork 行為。
   `funnelSaveUnlessRefused` 放在 fork 自有的 `write-policy/mutation-gate.ts`,上游
   `ops/pages.ts` 的足跡仍是一行呼叫(淨 −1 行)。測試可鑑別:舊行為下失敗
   (`Expected - 0 / Received + 1`),修正後 25 pass / 0 fail;`bun run typecheck` EXIT=0。
   同檔另有 2 個失敗(`funnel-cli.test.ts`)經 stash 對照確認為 **pre-existing**。
2. **fork 的 key-files 頁搬出 `key-files/`** → **維持搬出**。壓縮上游列會增加每次 rebase 的
   衝突面,而 fork 自有頁的全部價值就是「上游 rebase 永不在它上面衝突」。
3. **`page-body-readers` 新增一列 `NONE`** → **接受此解釋**。`validate.ts` 讀的是 agent 送進來的
   payload 字串(必為 inline),不是儲存的 page row,所以不會遇到 segmented page 的
   `page_body_segmented`;註記已寫在該列。
4. **post-write-enrichment 的 `log` 接 `console.error`** → **接受**。stdout 留給資料是專案慣例,
   診斷走 stderr。代價是非結構化,將來要統計拒絕率得自己 parse log(目前無此需求)。
5. **verify 的 typecheck 在預設 120s 上限下逾時** → **不處理,降為已知環境事實**。這個 fork
   用分支交付、不開 PR、沒有 CI(`origin/master` 停在 0.37.8.0 且早已分岔),所以「CI 會不會
   逾時」是空問題;本機跑 verify 不會遇到,那是 4 核沙箱的時間問題。

## 7. 上游投稿檢查(2026-10-29)

專案頁 `projects/gbrain-fork-maintenance` 的「Open upstream contributions」要求每次 review
都檢查一輪。這次的結果:**沒有適合提 PR 的項目,一個都沒提。**

判準沿用該頁記錄的 #4197 形狀:**one line, a pure defect, and a table of measured
before/after across every environment combination**。

| 候選 | 查證結果 | 結論 |
|---|---|---|
| JAV-258 空的 `storage.db_only: []` 讓整份 gbrain.yml 被退掉 | 搜過 `db_only` / `storage.db_only` / `db_tracked`,**沒有對應的上游 issue**。但上游 `src/core/storage-config.ts` 的 `hasUnresolvedDbOnlyDeclaration` docstring 明寫:*"Known false positive: an intentionally empty `db_only: []` also counts, since it resolves to the same empty config."*(確認於 upstream/master `968f73708`,2026-10-29 07:27) | **不提**。上游已知並刻意接受,這不是缺陷報告 |
| JAV-259 `purge-deleted` 撞 42501 | 上游 #7636(open, triage:bug-verified)已涵蓋同一個 guard | **不提**,會重複 |
| JAV-264 guard 函式 `search_path` 缺 `pg_temp` | 上游 #7632 已經在修 | **不提**,會重複 |
| 四條主線與上游現行機制的重疊 | **已於 2026-10-29 逐 patch 比對完畢(見下方「四條主線的重疊比對」)**。結論:四條都沒有被上游取代,其中兩條適合提 PR | **兩條可提**,見下 |

一個保留:JAV-258 上游記為「known false positive」,但實際破壞力比那句話暗示的大 ——
它讓**整份** `gbrain.yml` 被退掉,連 `storage.db_tracked` 一起,九個目錄全部失效。
這個「嚴重性落差」可以當 issue 提,但不符 #4197 形狀,2026-10-29 由 Javan 裁決**不提**。


### 四條主線的重疊比對(2026-10-29)

方法:`git diff upstream/master...HEAD -- src/`(30 檔、+2230 行)逐條對上上游的現行實作,
每個「上游沒有」的結論都跑過陽性對照(確認路徑存在、grep 在該檔會命中、同族 key 查得到)。

| 主線 | 上游現行機制 | 重疊 | 可提 PR? |
|---|---|---|---|
| **write-policy**(`src/core/write-policy/*`,9 檔) | `src/core/write-gate*`(6 檔 + migration v227)是**提示注入偵測器**,按 trust tier 路由、model-free pattern table,判 allow/flag/quarantine/reject | **零**。上游管「這段文字可不可信」,我們管「這頁的 frontmatter 合不合源的契約」(required_fields、type_path_rules、slug_rules、language_rules)。上游沒有 `ops/write-contract.ts`、沒有 `get_write_contract` / `validate_page` op | ❌ 太大。9 檔 2 千行、帶新 op 與新 config,不符 #4197 的 one-line-defect 形狀。要提得先拆成 proposal issue |
| **post-write-enrichment** | `enrichment-service.ts` + `minions/handlers/enrich.ts` 存在,但**沒有任何寫入路徑會排這個 job**(對照組:同三個檔 grep `page` 各 91/219/95 命中,所以不是 grep 失效) | 我們的 job **呼叫上游自己的** `sweep.ts:runLinksTimelinePass`,不是另一套實作 | ❌ **不提(2026-10-29 issue 查證後翻案)**。上游 **#5499**(closed/completed 2026-10-01)就是這個缺口的完整回報,結論是修 sweep 本身,不是改觸發方式:#5747(v0.60.11.0)修好 facts-fence pass,而 `sweep.ts:571-587` 現在也走 `publishManagedPageTimeline` / `maintenanceTransaction`,managed 寫入不再被拒。`serve --http` 不自掃是**刻意設計**,上游的答案是 host 跑 `gbrain sweep --once` cron。我們的 per-write job 是**另一種設計取向**(自動 vs 運維 cron),不是缺陷 —— 不符 #4197 形狀。先前一輪曾把這條列為「最強候選」,那是只讀了上游程式碼註解、沒查 issue 的結論 |
| **propose_takes 模型路由** | 上游 `models.dream.*` 已有 synthesize / extract_atoms / patterns / synthesize_verdict / triage;`phase-config-values.ts` 只給 propose_takes 一個 timeout key,**沒有 model key** | 我們的 `models.dream.propose_takes` 疊在上游 `opts.model ?? getChatModel()` 之上 | ✅ **第二候選**。完全照上游既有命名慣例補一個缺的格子;上游 `behavior-change-notice.ts` 的 `0.60.249.0` 顯示他們正在逐 phase 補這類路由,方向一致 |
| **takes --apply-review** | 上游 `acceptProposal` / `rejectProposal` 已是唯一的 queue→canonical 路徑,一次一個 id | 核心**是**上游的,我們只加批次化(讀 JSON 決策檔、部分失敗不中止、exit code 反映半套套用) | ⚠️ 可提但價值薄。純 UX 批次糖,不是缺陷修復;上游可能偏好自己設計 CLI 形狀 |

**維護結論:四條都要繼續扛,但只有一條適合提 PR。**

- 沒有任何一條被上游取代,所以下次 rebase 的 patch 數不變。
- **可提:只剩 propose_takes 的 model key。** post-write-enrichment 在查過 issue 之後翻案(見上表)。
- 風險最低的是 post-write-enrichment:它重用上游自己的 pass,而上游的 host-cron 方案已經可用,
  所以哪天想丟掉它,改設一條 `gbrain sweep --once` cron 就能等價替代。
- 風險最高的是 write-policy(9 檔獨立子系統,上游 write-gate 若往 frontmatter 契約方向長就會撞上)。

**2026-10-29 在這台實測過官方路了,而且發現更多。** 三個 pass 全部不再被拒
(`gbrain sweep --once --source javan-brain`,exit 0、`skipped: []`,#5499 的三個拒絕都消失),
花費 **$0**(`corpusIngested: 0`;`~/.gbrain/transcripts/corpus` 有 0 個 `.txt`、ambient writeback
關著,所以第三個 pass 結構上沒東西可花錢 —— 先前擔心的 per-tick LLM 費用在這台不成立)。

pass 2 的對帳用 probe 驗過(`inbox/sweep-pass2-probe`,已 soft delete;驗證期間把
`writer.async_enrichment` 暫時關掉以隔離變數,事後已還原為 `true`):

- **陽性對照成立**:第二次 sweep 回報 `linksExtracted: 2`,所以這台的 pass 2 真的會寫邊,
  前一次的全 0 是「沒有 stale 頁」而不是「壞掉」(獨立佐證:doctor `stale_mentions` 說
  205 條 by-mention 邊全部仍可由當前 gazetteer 推出)。
- **但移除根本不需要 sweep。** 第一版頁面帶一個 wikilink,邊由**上游自己的** post-commit
  `mention_links` effect 建立(`link_source: mcp-remote-mention`,不是 sweep、不是我們的 job);
  第二版抽掉那個 mention 之後,**在任何 sweep 之前邊就已經不見了**,所以 sweep 回報
  `linksRemoved: 0`。2026-08-16 當初量到的「只會新增不會對帳」,在 plain mention 這條路上
  已經由上游的寫入路徑本身解決。

**typed / frontmatter 邊也驗完了(2026-10-29),而且答案是三方都不一樣**
(probe `inbox/typed-edge-probe`,frontmatter 的 `related:` 應產生 `related_to` 邊,
`link-extraction.ts:1623`;目標只寫在 frontmatter、body 完全沒提,所以 mention 邊無法解釋命中):

| 路徑 | 會建 typed 邊? | 證據 |
|---|---|---|
| fork 的 post-write job | **不會** | job 207(knob off)與 209(knob on)都完成,`get_links` 都是 `[]` |
| 上游 maintenance sweep | **不會** | knob off/on 各跑一次,`linksExtracted: 0`、`skipped: []` |
| 官方 `gbrain extract links --source db --include-frontmatter` | **會** | dry-run 明確輸出 `{"from":"inbox/typed-edge-probe","type":"related_to","link_source":"frontmatter"}` |

兩個非預期發現:

1. **`autopilot.incremental_extract_include_frontmatter` 打開並不足夠。** 把它設成 `true` 之後
   job 和 sweep 仍然不建 typed 邊;只有**命令列顯式 `--include-frontmatter`** 有效。
   所以 fork 的 job 在 typed 邊這件事上**完全沒有優勢** —— 它和上游 sweep 一樣不做。
2. **這台的 nightly agent 已經在跑官方 lane 了。** `com.javan.gbrain.nightly-extract`(每天 04:00)
   執行 `gbrain extract all --source db --source-id javan-brain`,**但沒有帶 `--include-frontmatter`**。
   所以 typed 邊目前**沒有任何路徑在產生** —— 這是我們自己設定的缺口,與 fork 取捨無關。
   加那一個 flag 就能補上。

驗證期間的設定變更都已還原(knob 回到未設、`writer.async_enrichment` 回到 `true`),
兩個 probe 頁已 soft delete,`--dry-run` 沒有寫入任何東西。

**host cron 是官方明文推薦,不是回報者的權宜之計。** 查證於 upstream/master:
`INSTALL_FOR_AGENTS.md:387`(「For HTTP, arrange explicit host-side `gbrain sweep --once`」)、
`docs/guides/memory-boundaries.md:63`、`docs/UPGRADING_DOWNSTREAM_AGENTS.md:43/127/226/252`、
`SECURITY.md:426`、三份 `brain-ops` SKILL.md、`put_page` 的 op description 與 remote hint
(`page-advisories.ts:92`),而 `test/put-page-remote-autolink-hint.test.ts` 還把這段文字當 golden 鎖住。

而且**上游是逐 lane 決定的,不是沒想過**:`serve --http` 其實會自己排 `armCorpusDrain`
(每 10 分鐘、60 秒預算,CHANGELOG 10887),只是**只掃 session corpus**,刻意把 links/timeline
留給運維。所以「--http 不自掃 links」是一個有意識的分工選擇,我們的 per-write job 是在改那個選擇。

**方法教訓:讀上游程式碼不等於查過上游 issue。** 上表第一版把 post-write-enrichment 評為
「最強候選」,憑的是上游 op description 裡自承的缺口;一查 issue 就看到 #5499 已經完整回報、
已經修、而且修的是另一個地方。專案頁的「提之前先確認有沒有相關 issue」就是為了擋這個。


### 方法註記

第一輪搜尋用了五個多詞查詢(例如 `write policy frontmatter required fields`),**五個全部零命中**。
`gh search` 的多詞是 AND,幾乎不可能全中。用一個已知會命中的詞當控制組驗過搜尋工具正常之後,
改用單詞重查就有結果了。**零命中不等於上游沒有** —— 先驗證工具,再相信負面結果。

## 進度
- 已重放:23/23(全部已 push)+ 5 個 `fix` commit:`59f736366`(policy 回報 ctx key)、`1f7a89d33`(verify 新 gate)、`51973a38e`(新 contract 表 / golden)、`e2bbe380c`(拒絕不算 funnel save,2026-10-22 裁決後補)、`9109b76b8`(gate `commit_page_upload` 的 staged page body,JAV-248,2026-10-23 —— 本報告原寫「4 個」,漏了這筆)。
- 第 6 節六個待判斷項**已全部裁決**(見該節)。完整套件對照**放棄**(雲端環境跑不完,見第 5 節),歸因結論不受影響。
- 未處理:無。
- 分支:`javan/rebase-v0.60.360`,版本 `0.60.360.1`,基於 `v0.60.360.0`。未開 PR、未動 `master` / `javan/rebase-v0.60`。
- **2026-10-29 更正:已部署。** 上一行原本寫「未部署」。那是 2026-10-22 16:40 的狀態,部署發生在那之後而本報告沒跟上 —— 這句過時陳述在 2026-10-29 誤導過一個 session,使它準備去執行一個不存在的部署。現況證據(當日獨立查核,兩個 session 交叉確認):
  - `gbrain --version` → `0.60.360.1`
  - `which gbrain` → `~/.bun/bin/gbrain`,symlink 到工作區的 `src/cli.ts`。**所以切換本 repo 的分支即生效,沒有另外的「部署」動作**
  - `http://127.0.0.1:3131/health` → `version` / `installed_version` 皆 `0.60.360.1`,`restart_pending: false`
  - `gbrain apply-migrations --dry-run` → schemaVer 264 / latest 264,pending 空
  - DB `config.version` = 264;origin 與本機 HEAD 皆 `9109b76b8`
  - rollback 路徑:`gbrain-pre-promote-0.60.360-quiesced-20261022-221903.dump` + 分支 `javan/rebase-v0.60`
