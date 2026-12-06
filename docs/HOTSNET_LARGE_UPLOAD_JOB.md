# Hotsnet 大批量图片上传任务（Phase 4）

日期：2026-07-19

## 1. 使用范围与安全边界

JC Local System 的“直播图片上传”页面允许单个父任务选择 1–100 件商品。服务端按用户选择顺序拆成最多 10 个安全子批次，每批仍硬性限制 1–10 件；商品、子批次和父任务都严格串行，同一时间只有一个上传浏览器会话。

独立 uploader engine 的 `MAX_UPLOAD_ITEMS=10` 没有提高。100 件只是父任务编排上限，不是放宽单批保存风险。101 件由 UI 和服务端共同拒绝，客户端不能提供 batch plan、batch size、图片路径、Manifest 路径或 CLI 参数。

Phase 4 暂不开放 300 件。100 件仍可能跨越较长的登录会话、第三方页面变更、CDN 延迟和人工核查窗口，需要先完成真实生产验收和长期运行观察。

## 2. 日常操作

1. 在 `/hotsnet-upload` 选择 Formal Export，完成 Prepare 与 Preflight。
2. 运行 Dry Run；用户在独立浏览器中手动登录，等待目标商品全部精确 MATCHED。
3. 从安全可选商品中选择最多 100 件。全选只按当前固定顺序选择前 100 件，并明确提示其余商品未选择。
4. 批次计划默认折叠；展开后可核对每批最多 10 个编号。
5. 勾选“已将同一份 Live_Import.xlsx 导入直播系统”，输入 `UPLOAD`，只确认和启动一次。
6. 在父任务摘要查看总进度、当前批次、运行/预计时间、CDN 重试、登录等待、页面数和运行资料大小。

历史 `SUCCESS`、`MANUALLY_CONFIRMED_SUCCESS`、`SAVED_UNVERIFIED`、`saveAttempted=true` 未确认成功，以及当前 Dry Run 未 MATCHED 的商品不可选择。

## 3. 冻结任务与兼容性

新父任务在启动前建立不可变的 `batch-plan.json`，并在 `large-job.json` 记录其 SHA-256。冻结内容包括 prepareId、dryRunId、exportRunId、artifact hashes、selected product codes、100 件上限、10 件批次大小、10 批上限，以及每个 child runId/Manifest/证据目录。启动和恢复都会重新校验文件 hash 与完整顺序，不重新计算或改变批次计划。

Phase 2 单批 run 和 Phase 3 的 30 件任务继续按其原始 results、`totalItems`、`childBatchCount` 和既有 batch plan 读取；不会修改历史 JSON、child results 或 reconciliation，也不会为旧任务补出第 4–10 批。

## 4. 长时间浏览器会话

同一父任务由一个 coordinator 持有一个 Chromium browser、一个 browser context 和一个主要操作 page，所有子批次复用同一内存登录会话。子批次结束时不关闭 browser/context；每件商品边界检查页面数量，意外临时页会被关闭，无法恢复时安全暂停。每批 checkpoint 记录 browser connected、context 可用性、page 数量、脱敏后的当前 URL 路径和登录状态。

系统不保存 Cookie、Session、Token、敏感 header、密码、storageState 或 persistent browser profile。正常完成、停止或不可恢复失败后关闭 browser/context；关闭失败只写警告事件，不删除证据。默认人工登录等待至少 600 秒。

搜索和保存仍严格串行；保存后必须完成有限 CDN 重试及视觉验证，才进入下一件。每件只允许点击保存一次，额外加入固定的小幅商品间隔，第三方变慢不会触发重复保存。

## 5. Checkpoint、指标与证据

父任务位置：

`runtime\hotsnet-image-uploader\large-jobs\<largeJobId>\`

主要文件：

- `large-job.json`：父任务当前状态、冻结限制、指标、PID 和 batch plan。
- `batch-plan.json`：启动前冻结的不可变计划。
- `large-job-events.jsonl`：append-only 审计事件。
- `summary.json`：可重建的轻量摘要。
- `children\batch-001..010\child.json`：各逻辑子批次记录。

每个子批次仍在 `runtime\hotsnet-image-uploader\runs\<runId>\` 独立保存 results、CSV、必要截图、备份和 integration 证据。每完成一件立即写 child results；每完成一批立即写 checkpoint。JSON 使用临时文件和 atomic rename，恢复与重试不覆盖或删除历史证据。

诊断指标包括 elapsedMs、averageItemMs、averageBatchMs、estimatedRemainingMs、navigation timeout、CDN retry、login wait、最大 page 数和 runtime 大小；不含敏感资料。

## 6. 单件失败继续（best-effort）与最终状态

**新父任务**写入 `itemFailurePolicy: "best-effort-continue"`。单件结果无论属于下列哪一种，都继续下一件，并做 atomic checkpoint：

| 状态 | 含义 | 自动重试 | 整批是否暂停 |
|---|---|---|---|
| `SUCCESS` | 上传并验证成功 | 否（跳过） | 否 |
| `SKIPPED` / `SKIPPED_EXISTING_SUCCESS` | 安全跳过 | 否 | 否 |
| `FAILED_MANUAL` | 保存前明确失败；`saveAttempted=false` | 否 | 否 |
| `SAVED_UNVERIFIED` | 已点击保存但证据不足；`saveAttempted=true` | **禁止**；禁止再次保存 | **否**（不再整批暂停） |

父任务最终状态：

- `COMPLETED`：全部为 SUCCESS 或已安全跳过，无人工处理项
- `COMPLETED_WITH_ATTENTION`：计划内项目全部走完，且至少有一件 `FAILED_MANUAL` / `SAVED_UNVERIFIED` 等需人工处理
- `FAILED_FATAL`：仅任务级不可恢复错误（frozen plan / manifest 损坏、浏览器整体不可恢复、无法登录且无法继续、checkpoint 无法安全写入、页面结构整体改变导致无法定位、可能错传商品的结构性问题）

`FAILED_FATAL` **不得**因普通单件失败触发。历史状态 `NEEDS_ATTENTION` / `PAUSED_UPLOAD_UNCERTAINTY` 仍可读取，但不会自动改写或继续旧任务（如 A9093）。

### 恢复规则

恢复时跳过：`SUCCESS`、`SKIPPED_EXISTING_SUCCESS`、`FAILED_MANUAL`、`SAVED_UNVERIFIED`。仅继续 `PENDING`。不得因恢复再次处理失败或不确定商品。

无 `itemFailurePolicy` 的历史任务仍保留旧硬闸：存在 `SAVED_UNVERIFIED` / 未确认 `saveAttempted=true` 时禁止自动恢复。

其他：

- 登录失效、验证码：未保存项目 → `WAITING_FOR_LOGIN`
- 安全停止：`STOP_REQUESTED` → 安全边界后 `STOPPED`；若 PID 已消失且曾请求停止，按 `STOPPED` 解释
- 仅遗留 `FAILED`（旧状态）且 `saveAttempted=false` 时，用户可批准“只重试安全 FAILED”

### 人工处理清单

大任务完成后生成：

- `manual-attention-items.json`
- `manual-attention-items.csv`

字段含：`productCode`、`productName`、`localImagePath`、`exportImageFilename`、`status`、`saveAttempted`、`failureStage`、`failureReason`、`remoteUrl`、`similarity`、`childBatchNumber`、`processedAt`、`recommendedManualAction`。

推荐动作：

- `FAILED_MANUAL`：请在 Hotsnet 手动上传该商品图片。
- `SAVED_UNVERIFIED`：请先检查 Hotsnet 当前主图；如图片正确，无需再次上传；如不正确，再手动上传。

UI：运行中显示人工处理计数但提示“任务继续执行中”；完成后显示 `COMPLETED_WITH_ATTENTION` 与下载/复制清单，不使用暗示整批失败的红色全局错误。

## 7. 页面性能与轮询

批次计划最多显示 10 张默认折叠卡片。逐件结果每页 25 件，保留固定不透明表头、表格内部滚动、短远端图片链接和两行失败原因，因此 100 件不会同时渲染大量隐藏详情。运行中约 1.5 秒轮询；页面隐藏时降至约 5 秒，请求失败最多执行有限倍数退避，客户端轮询失败不会改变服务器状态。

## 8. Runtime 手动清理

Runtime 已由 `.gitignore` 保护，系统不会自动删除旧历史。人工清理前必须确认任务不是 RUNNING、STOP_REQUESTED、WAITING_FOR_LOGIN 或 NEEDS_ATTENTION，先备份所需证据，再按明确的 `largeJobId` 删除父目录，并按其中 child runId 清理对应 runs；不得删除整个 runtime 根目录或正在运行任务的 lock/control 文件。

## 9. API

- `POST /api/hotsnet-uploader/large-jobs/plan`
- `POST /api/hotsnet-uploader/large-jobs/start`
- `GET /api/hotsnet-uploader/large-jobs/{largeJobId}`
- `POST /api/hotsnet-uploader/large-jobs/{largeJobId}/stop`
- `POST /api/hotsnet-uploader/large-jobs/{largeJobId}/resume`
- `POST /api/hotsnet-uploader/large-jobs/{largeJobId}/retry-safe-failed`
- `POST /api/hotsnet-uploader/large-jobs/{largeJobId}/verify-existing`

服务端生成全部路径和 batch plan，启动时再次强制 `confirmUpload=UPLOAD`、导入确认、1–100 件、最多 10 批、每批最多 10 件、同一 prepare/export、当前 Dry Run MATCHED、artifact hashes、跨运行保存证据和全局活动锁。coordinator 通过参数数组、`shell=false` 启动，不通过 HTTP 自我循环。

## 10. 提升到 300 件前的条件

至少需要完成：100 件真实生产验收；多轮长期成功率、登录过期、验证码、CDN retry 和暂停原因统计；跨数小时 browser/context 内存与 page 泄漏测试；磁盘证据容量与备份/清理政策；进程监督和告警；完整人工 reconciliation UI；分段授权与抽样复核方案。即使未来提高父任务上限，单个 10 件安全子批次也应保持不变，除非另行完成风险评估和生产验证。

## Phase 5 — Parent Capacity 200（2026-08-26）

Phase 4 的历史上限是 100 件 / 10 个子批次。Phase 5 将新建 Large Job 的父任务容量扩展为 **1–200 件 / 最多 20 个子批次**；每个子批次的 `MAX_UPLOAD_ITEMS=10` 保持不变。201 件由 UI 和服务层拒绝。

子批次、商品与保存操作仍严格串行，同一父任务仍只使用一个 coordinator、一个 Chromium browser、一个 browser context 和一个主要操作 page。Global active lock、`UPLOAD` 确认、Live_Import.xlsx 导入确认、Dry Run `MATCHED` gate、Formal Export artifact hash gate、每件最多保存一次、SUCCESS skip、SAVED_UNVERIFIED / FAILED_MANUAL 不自动重做、Stop / Resume / Login Recovery 规则全部保持。

新父任务冻结 `maxItems=200`、`childBatchSize=10`、`maxChildBatches=20` 及原有 `batch-plan.json` SHA-256 证据。历史 Phase 4 父任务继续使用自身 snapshot 中的 `100 / 10 / 10`，不会被重新规划或重写。

当前 UI 最多显示 20 张默认折叠的批次卡。结果仍每页 25 件，200 件父任务共 8 页；预计剩余时间继续按已完成项目的实际速度动态计算。

## Phase 6 — 逐件审核并上传（2026-09-23）

上文 Phase 4/5 的 Dry Run、`dryRunId`、`MATCHED` 候选门和输入 `UPLOAD` 描述仅适用于历史 schema 1/2 任务。新建任务采用 schema 3，`validationMode='inline-exact-match'`，没有 `dryRunId`，不进入 `WAITING_CONFIRMATION`。

标准路径是 Prepare → Preflight → 默认选择安全 READY 商品（最多 200 件）→ 用户勾选已导入同一份 `Live_Import.xlsx` → 点击一次“开始审核并上传（N 件）”。前端在这次点击中向 `POST /api/hotsnet-uploader/large-jobs/review-upload/start` 发送 `prepareId`、所选商品编号、`importConfirmed=true` 和内部 `confirmUpload='UPLOAD'`。页面不显示输入 `UPLOAD` 的字段，也不弹第二次确认窗。服务端在同一个请求中重新校验 Preflight、Formal Export 与准备资料哈希、历史保存状态、200/20/10 限额、幂等预留和全局活动锁，然后冻结计划并启动 coordinator。

schema 3 的每件商品在同一次浏览器流程中搜索唯一精确结果、核对编辑页编号和主图入口；通过后立即备份原图、绑定并验证文件名称/大小/MIME、保存前再次核对编号、持久化 `saveAttempted=true`、点击保存一次并验证结果，然后继续下一件。找不到、结果不唯一、编号不精确时跳过且不保存；`SAVED_UNVERIFIED` 不自动重试。仍是一个浏览器会话、最多 10 件的串行子批次和最多 200 件的父任务。

同一请求的重复提交返回同一个确定性 `largeJobId`。schema 3 `STARTING` 且 PID 未可靠落盘时保持禁止自动再启动；coordinator 在父任务持久化自身 PID 与 `RUNNING` 前不会打开真实浏览器。历史 Dry Run API、schema 1/2 `WAITING_CONFIRMATION` 任务及其只读查看、停止和恢复行为保持原协议，不会被自动转成新任务。
