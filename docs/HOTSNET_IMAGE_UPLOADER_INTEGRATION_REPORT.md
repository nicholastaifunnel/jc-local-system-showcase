# Hotsnet 图片上传器 Phase 2 集成报告

日期：2026-07-19

项目：`C:\jc-local-system`

分支：`master`

起始 HEAD：`e46dfaa88eb1322b537db58f5f1f456d8f9e6144`

功能提交：`6c2472bd4c687fb6305e56bb584918609b689c46`

## 1. 结论

已经把通过生产验证的 Hotsnet Playwright 图片上传引擎迁入真正的 JC Local System，并以“JC Local System UI + 独立上传引擎”方式完成 Phase 2 集成。最终用户不再需要手工制作 Manifest、打开 PowerShell 或输入 npm 命令。

本次实施没有连接真实 Hotsnet，没有执行真实 Dry Run，没有调用 `setInputFiles()` 操作生产商品，没有点击第三方保存，没有执行 Formal Export，没有修改正式 SQLite，也没有新增 Migration。

## 2. 实际架构与位置

- 页面：`C:\jc-local-system\app\hotsnet-upload\`，route 为 `/hotsnet-upload`。
- 导航入口：`C:\jc-local-system\components\AppShell.tsx`，中文名称“直播图片上传”。
- Server API：`C:\jc-local-system\app\api\hotsnet-uploader\`。
- 集成服务：`C:\jc-local-system\lib\hotsnet-uploader\`。
- 独立上传引擎：`C:\jc-local-system\tools\hotsnet-image-uploader\`。
- 本地运行资料：`C:\jc-local-system\runtime\hotsnet-image-uploader\`。
- 运行资料子目录：`prepared\`、`runs\`、`verifications\`、`locks\`、`logs\`。

上传引擎保留独立 `package.json`、Playwright 和 Sharp 依赖；这些依赖没有进入浏览器客户端 bundle。来源工具的 `node_modules`、旧 runtime、旧运行记录、截图、临时 Manifest、浏览器 profile 和登录资料均未复制。

## 3. Formal Export 到上传队列

系统只列出 `export_runs` 中 artifact 完整的历史 Formal Export。Prepare 过程严格读取同一个 `exportRunId` 的：

1. `export_items` 固定 snapshot 和商品顺序；
2. 同一 artifact 目录中的 `Live_Import.xlsx`；
3. 同一 artifact 目录中的图片 ZIP；
4. `export-summary.json`。

系统逐行读取 Excel 的 `规格` 商品编号，并要求编号和顺序与 `export_items` 完全一致；图片只按 ZIP 中 `images/<完整商品编号>.<扩展名>` 一对一匹配。不会从当前 `products` 状态重建集合，也不会按商品名称猜图。

图片仅解压到：

`runtime\hotsnet-image-uploader\prepared\<prepareId>\images\`

ZIP 原始路径和规范化路径均执行 traversal 检查；所有目标路径再次确认仍位于 prepare 目录内。原 Excel、ZIP 和 summary 仅被读取，并记录 SHA-256；不会被覆盖或修改。

每次 Prepare 生成独立 Manifest，字段包含 `productCode`、`imagePath`、`status`、`errorMessage`、`exportRunId`、`sourceArtifact`、`sourceImageEntry`。缺图、重复编号、多候选、格式错误、空编号或 Excel/snapshot 不一致都会阻止启动浏览器。

## 4. 页面流程

页面按五步执行：

1. 选择 artifact 完整的正式 Export；
2. 准备固定图片队列并查看 Preflight 汇总和逐件错误；
3. 启动 Dry Run，用户在独立 Playwright 浏览器中手动登录；
4. 从 MATCHED 商品中选择 1-100 件，勾选同一份 Excel 已导入并输入 `UPLOAD`，再确认父任务及最多 10 个子批次；
5. 查看 largeJobId、总体/子批次进度、登录/运行状态，以及逐件 SUCCESS、FAILED、SKIPPED、SAVED_UNVERIFIED 证据。

页面提供安全停止、恢复、只重试安全 FAILED、只读重新验证和复制运行记录路径。prepareId、dryRunId、runId、verificationId 保存在 URL query，刷新后可恢复运行上下文；未提交的 checkbox、`UPLOAD` 输入和确认弹窗不会在 hard refresh 后保留。

Phase 4 将父任务提高到一次最多 100 件，按选择顺序拆成最多 10 批；每批仍硬性限制 10 件并严格串行。新任务额外冻结 `batch-plan.json` 和 hash，记录长会话指标；Phase 2 单批和 Phase 3 的 30 件任务保持原样可读。完整操作和恢复说明见 `docs/HOTSNET_LARGE_UPLOAD_JOB.md`。

## 5. API routes

- `GET /api/hotsnet-uploader/health`
- `GET /api/hotsnet-uploader/export-runs`
- `POST /api/hotsnet-uploader/prepare`
- `POST /api/hotsnet-uploader/preflight`
- `GET /api/hotsnet-uploader/prepares/{prepareId}`
- `POST /api/hotsnet-uploader/dry-run/start`
- `POST /api/hotsnet-uploader/upload/start`
- `GET /api/hotsnet-uploader/runs/{runId}`
- `POST /api/hotsnet-uploader/runs/{runId}/stop`
- `POST /api/hotsnet-uploader/runs/{runId}/resume`
- `POST /api/hotsnet-uploader/runs/{runId}/retry-failed`
- `POST /api/hotsnet-uploader/runs/{runId}/verify-existing`
- `GET /api/hotsnet-uploader/verifications/{verificationId}`
- `POST /api/hotsnet-uploader/large-jobs/plan`
- `POST /api/hotsnet-uploader/large-jobs/start`
- `GET /api/hotsnet-uploader/large-jobs/{largeJobId}`
- `POST /api/hotsnet-uploader/large-jobs/{largeJobId}/stop`
- `POST /api/hotsnet-uploader/large-jobs/{largeJobId}/resume`
- `POST /api/hotsnet-uploader/large-jobs/{largeJobId}/retry-safe-failed`
- `POST /api/hotsnet-uploader/large-jobs/{largeJobId}/verify-existing`

API 不接收任意 Manifest 路径、脚本路径或可执行文件。`exportRunId`、prepareId、runId 和 verificationId 都执行严格格式检查；本地路径必须位于允许目录。子进程使用 `child_process.spawn(executable, args)` 和 `shell: false`，生产模式不记录 stdout/stderr，避免把登录信息或敏感 header 写入日志。

## 6. 安全状态与恢复

- 全局 `active.json` 锁确保同一时间只有一个 Dry Run、上传或只读验证进程。
- 同一个 prepareId 的 Dry Run start 是幂等的，重复请求返回原 runId。
- 登录超时参数为 600 秒，超时或登录失效由引擎保守暂停。
- Next.js 重启后仍可读取磁盘运行记录；PID 不存在而结果仍显示运行中时，UI 返回 `INTERRUPTED`。
- 安全停止只写 `control.json`，不会删除证据；恢复前会把 control 重置为 `run`，并沿用原 runId。
- Windows 上 `results.json/results.csv` 的原子替换遇到短暂 `EPERM/EACCES/EBUSY` 时进行有限重试，避免 UI 轮询造成误中断。

状态规则：

- `SUCCESS`：保存和视觉证据链通过；同一 prepare 中自动列入禁止再次上传清单。
- `FAILED` 且 `saveAttempted=false`：仅可通过“只重试可安全 FAILED”重新处理。
- `saveAttempted=true`：永远不会进入自动保存重试。
- `SAVED_UNVERIFIED`：保存已执行但证据不足；**禁止自动重试 / 再次保存**，列入人工检查清单。新大批量任务（`itemFailurePolicy=best-effort-continue`）会继续下一件，整批完成后进入 `COMPLETED_WITH_ATTENTION`，不再因单件不确定而整批暂停。历史无该策略的任务仍可读旧 `NEEDS_ATTENTION` / `PAUSED_UPLOAD_UNCERTAINTY`，不会自动继续。
- `FAILED_MANUAL`：保存前明确失败；不自动重试；继续下一件；列入人工上传清单。
- 只读重新验证只允许真实上传运行且至少有一件已保存商品；使用专用 readonly adapter，不进入编辑页、不选图、不保存。

## 7. 服务端真实上传门禁

服务端再次强制以下全部条件，前端限制不是唯一防线：

- `confirmUpload === "UPLOAD"`；
- 用户确认已导入同一次 Export 的 `Live_Import.xlsx`；
- 选择数量为 1-100，编号非空且不重复；父任务服务端固定按每批最多 10 件、最多 10 批拆分；
- 商品全部属于当前 prepareId；
- Preflight 总数大于零且全部通过；
- Dry Run 属于同一个 prepareId、状态 COMPLETED、每个所选商品均为 MATCHED；
- 同一 prepare 不存在 SAVED_UNVERIFIED；
- 所选商品没有历史 SUCCESS；
- 全局没有其他活动进程。

独立引擎内部继续保留 10 件 hard limit、单件串行、精确搜索、编辑页编号复核、只操作 `input#pict`、每件最多保存一次、原生确认框限制、保存后视觉验证和首个不确定状态停批。没有直接调用 `goodsStockEditSave`。

## 8. 安装与日常启动

`install.bat` 保留原根项目安装、better-sqlite3 rebuild 和 migration 流程，并新增：

1. 进入 `tools\hotsnet-image-uploader`；
2. 有 lockfile 时执行 `npm ci`；
3. 执行 `npx playwright install chromium`；
4. 任一步失败都显示中文错误并停止。

日常仍只需要运行 `start-jc-local.bat`。start bat 没有加入安装动作，也没有在本次实施期间停止或重启正式 `localhost:3847`。页面会只读检测 uploader 依赖和 Chromium；缺失时提示重新运行首次安装，不会在 UI 中静默申请管理员权限。

## 9. 测试结果

所有测试均使用临时数据目录、隔离 SQLite 和本地 fake Hotsnet adapter；E2E 使用独立测试端口，未访问真实第三方站点。

- `npm --prefix tools/hotsnet-image-uploader test -- --run`：28 passed，0 failed。
- `npm run lint`：退出码 0，0 errors；项目长期未追踪 Playwright trace 等产生 2310 条 warning。
- `npm run typecheck`：PASS。
- `npm run test`：36 files passed，244 tests passed。
- `npm run test:integration`：29 files passed，147 tests passed。
- `npm run build`：PASS，61 routes 生成成功。
- `npm run verify`：PASS。
- `npm run test:e2e`：64 passed，8 条按 fixture 条件 skipped，0 failed。
- `git diff --check`：PASS。

Hotsnet E2E 覆盖：导航入口、Export 选择、Prepare、Preflight、Dry Run MATCHED、安全停止/同 runId 恢复、双重确认、10 件限制、进度、SUCCESS、readonly verify、SAVED_UNVERIFIED、刷新恢复、1366×768 无横向溢出，以及 Product Pool、点货、补货和导出回归。

## 10. 正式数据库保护证据

正式数据库：`C:\jc-local-system\data\jc-local.db`

开始与结束完全一致：

| 文件 | Size | Mtime | SHA-256 |
| --- | ---: | --- | --- |
| `jc-local.db` | 2,551,808 | `2026-07-17T22:51:05.1145466+08:00` | `A42FAA673E166DB3FEFB88D826C12682603A10BA94805065FD50D5423722945A` |
| `jc-local.db-wal` | 4,120,032 | `2026-07-18T16:03:04.4726392+08:00` | `260901A63E8775FE8D9981AE4103A560494B073D042C726D31A2B52C15C233F2` |
| `jc-local.db-shm` | 32,768 | `2026-07-18T16:01:44.7446394+08:00` | `188F03315605DF0E171449D8493969B593696795682AA465B6B7FD9EDD3BFD6E` |

Migration 版本 17，`integrity_check=ok`。关键 counts 前后相同：source_documents 333、orders 332、products 1053、shipments 6、product_images 953、receiving_records 1019、export_runs 11、export_items 742、schema_migrations 17。

## 11. Git dirty 文件保护

开始时存在的无关 modified 报告文件、历史 audit/report CSV/MD、`.playwright-cli/`、`.playwright-mcp/`、`backups/`、`data-backup-*`、`output/`、`tmp/` 和未追踪 scripts 均未修改、删除、还原或暂存。本任务也没有执行 checkout、reset、clean、stash 或 push。

Runtime、用户图片、临时 Manifest、测试输出、正式 DB、浏览器 profile 和登录资料未进入 feature commit。

## 12. 文件清单

### 页面、导航、安装和配置

- `.gitignore`
- `README.md`
- `app/hotsnet-upload/HotsnetUploadClient.tsx`
- `app/hotsnet-upload/page.tsx`
- `components/AppShell.tsx`
- `install.bat`
- `package.json`
- `package-lock.json`
- `playwright.config.ts`
- `vitest.config.ts`
- `vitest.integration.config.ts`

### API

- `app/api/hotsnet-uploader/dry-run/start/route.ts`
- `app/api/hotsnet-uploader/export-runs/route.ts`
- `app/api/hotsnet-uploader/health/route.ts`
- `app/api/hotsnet-uploader/preflight/route.ts`
- `app/api/hotsnet-uploader/prepare/route.ts`
- `app/api/hotsnet-uploader/prepares/[prepareId]/route.ts`
- `app/api/hotsnet-uploader/runs/[runId]/route.ts`
- `app/api/hotsnet-uploader/runs/[runId]/stop/route.ts`
- `app/api/hotsnet-uploader/runs/[runId]/resume/route.ts`
- `app/api/hotsnet-uploader/runs/[runId]/retry-failed/route.ts`
- `app/api/hotsnet-uploader/runs/[runId]/verify-existing/route.ts`
- `app/api/hotsnet-uploader/upload/start/route.ts`
- `app/api/hotsnet-uploader/verifications/[verificationId]/route.ts`

### 集成服务

- `lib/hotsnet-uploader/api.ts`
- `lib/hotsnet-uploader/export-source.ts`
- `lib/hotsnet-uploader/ids.ts`
- `lib/hotsnet-uploader/paths.ts`
- `lib/hotsnet-uploader/prepare.ts`
- `lib/hotsnet-uploader/process-manager.ts`
- `lib/hotsnet-uploader/types.ts`

### 独立上传引擎

- `tools/hotsnet-image-uploader/package.json`
- `tools/hotsnet-image-uploader/package-lock.json`
- `tools/hotsnet-image-uploader/examples/manifest.example.csv`
- `tools/hotsnet-image-uploader/src/cli.mjs`
- `tools/hotsnet-image-uploader/src/constants.mjs`
- `tools/hotsnet-image-uploader/src/errors.mjs`
- `tools/hotsnet-image-uploader/src/exact-match.mjs`
- `tools/hotsnet-image-uploader/src/image-backup.mjs`
- `tools/hotsnet-image-uploader/src/manifest.mjs`
- `tools/hotsnet-image-uploader/src/reconciliation-store.mjs`
- `tools/hotsnet-image-uploader/src/run-store.mjs`
- `tools/hotsnet-image-uploader/src/runner.mjs`
- `tools/hotsnet-image-uploader/src/verification-model.mjs`
- `tools/hotsnet-image-uploader/src/verification-store.mjs`
- `tools/hotsnet-image-uploader/src/verify-existing-runner.mjs`
- `tools/hotsnet-image-uploader/src/visual-compare.mjs`
- `tools/hotsnet-image-uploader/src/adapters/hotsnet-adapter.mjs`
- `tools/hotsnet-image-uploader/src/adapters/hotsnet-readonly-verifier.mjs`
- `tools/hotsnet-image-uploader/test/adapter-fixture.test.mjs`
- `tools/hotsnet-image-uploader/test/exact-match.test.mjs`
- `tools/hotsnet-image-uploader/test/manifest.test.mjs`
- `tools/hotsnet-image-uploader/test/run-store.test.mjs`
- `tools/hotsnet-image-uploader/test/verification-model.test.mjs`
- `tools/hotsnet-image-uploader/test/verify-existing.test.mjs`
- `tools/hotsnet-image-uploader/test/visual-compare.test.mjs`
- `tools/hotsnet-image-uploader/test/fixtures/hotsnet-mock.html`

### 测试

- `tests/e2e/global-setup.ts`
- `tests/e2e/hotsnet-upload.spec.ts`
- `tests/e2e/manual-whole-order-pull.spec.ts`（更新到当前 HEAD 的 accessible names）
- `tests/e2e/products-pool.spec.ts`（等待 URL search debounce，消除既有竞态）
- `tests/fixtures/fake-hotsnet-uploader.mjs`
- `tests/helpers/hotsnet-export-fixture.ts`
- `tests/integration/hotsnet-uploader-process.test.ts`
- `tests/unit/hotsnet-uploader.test.ts`

本文件：`docs/HOTSNET_IMAGE_UPLOADER_INTEGRATION_REPORT.md`。

## 13. 尚存风险

- Hotsnet 是无源代码的第三方网页，selector、登录流程、验证码、确认文案或 CDN 行为变化仍可能导致安全暂停；adapter 把这些变化集中隔离，但无法消除第三方变更风险。
- 首次安装 Chromium 需要网络；企业代理或权限策略可能要求用户处理安装环境。
- 真实 UI 首次验收仍需用户本人登录并先执行 Dry Run。本阶段刻意没有用正式 Hotsnet 验证新 JC 页面。
- Build 通过但 Turbopack 对项目既有动态图片路径和 server file tracing 给出 warning；没有影响产物生成，后续可独立优化，避免与本集成混合重构。
- Lint 通过但会扫描长期未追踪 trace/output 并产生大量既有 warning；可在后续独立维护中收紧 ignore 范围。
- 人工确认 `SAVED_UNVERIFIED` 后的 reconciliation 能力保留在独立引擎，但 JC 页面本阶段只提供高风险警告和 readonly verify，没有新增人工处置写入 UI。

## 14. 用户下一步验收

1. 在方便的维护时间使用现有 stop/start bat 重新启动 JC Local System，使正式进程加载新 build；本次实施没有重启当前 `localhost:3847`。
2. 若本机尚未执行更新后的安装流程，运行一次 `install.bat`。
3. 打开“直播图片上传”，确认 uploader health 显示已就绪。
4. 选择一个已经完成、并且同一份 `Live_Import.xlsx` 已人工导入 Hotsnet 的 Formal Export。
5. 点击“准备上传资料”，人工核对 shipment、数量和 Preflight。
6. 只执行 Dry Run，手动登录并观察全部商品是否 MATCHED。
7. 在任何真实上传前另行明确选择 1-10 件，并按页面双重确认；建议首次仍采用少量低风险商品。

未 push。

---

## Phase 5 / 后续补充：Formal Export 图片与 best-effort 上传

自 Phase 5 起，**新创建**的 Formal Export 在创建阶段生成固定图片副本（优化图或原图回退），并写入同一次 artifact 的：

- `images/<productCode>.(jpg|png)`
- `export-image-manifest.json`
- `export-summary.json` 中的 `imageOptimization` 摘要

图片状态（新 Export）：

1. `READY_OPTIMIZED` / `READY_ORIGINAL_FALLBACK`：可进入 Dry Run 与上传；ZIP 含对应固定文件
2. `DEFERRED_MISSING_IMAGE` / `DEFERRED_INVALID_IMAGE`：Export 可完成，但不进入 Hotsnet；ZIP 不含图
3. 文件大小只作 `EXPORT_IMAGE_LARGE` 警告，不再作为 deferred 硬门槛
4. 历史 `DEFERRED_IMAGE_OPTIMIZATION`（如 Export #16）读取时仍排除，**不改写旧 artifact**
5. 解压后校验 Export 固定图 SHA-256；视觉验证比较 prepared 副本，不是系统原图

大批量上传：

- 新父任务 `itemFailurePolicy=best-effort-continue`：单件 `FAILED_MANUAL` / `SAVED_UNVERIFIED` 后继续下一件
- 完成后可生成 `manual-attention-items.json/.csv`
- 最终状态可为 `COMPLETED_WITH_ATTENTION`
- 历史 A9093 / `NEEDS_ATTENTION` 任务不自动恢复、不重新解释

旧 Export（无优化 manifest）继续按 legacy ZIP 图片读取，不重压缩、不改写历史哈希。

完整政策见 `docs/FORMAL_EXPORT_IMAGE_OPTIMIZATION.md` 与 `docs/HOTSNET_LARGE_UPLOAD_JOB.md`。
