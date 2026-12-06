# 1688 Order Collector 最旧优先实施与真实验收报告

## 1. 结论

独立 1688 Order Collector 已从“最新订单先处理”改为：

```text
1688 页面扫描：最新 → 最旧
实际收集队列：最旧 → 最新
系统订单编号：按成功收集顺序递增
```

自动测试、真实最近 7 天完整收集、排序单调性检查、文件验证、两次彻底归零及归零后只读 UI 验收均已通过。

最终 Collector 状态：

```text
READY_FOR_USER_OLDEST_FIRST_CLEAN_TEST
```

## 2. Git 与范围

- 实际开始 HEAD：`5e26748`
- Branch：`master`
- 实现 Commit：`1b9f420de8045503e79421a2cb9b36d0f588e1da`
- Commit message：`feat: collect 1688 orders from oldest to newest`
- 实现修改：16 个 Collector 代码、测试及 README 文件
- Push：未执行
- 用户原有 dirty/untracked 文件：全部保留，未纳入提交

未修改：

- 正式 JC Import
- `deterministic-parser-v11`
- Google Sheets
- Formal Export
- Hotsnet
- 正式 JC 数据库 schema

## 3. 实现

### 3.1 扫描与收集分离

1688 页面继续从第 1 页开始，以网站的“最新 → 最旧”顺序扫描。每页 100 条、7 日 cutoff、旧订单缓冲页、真实下一页按钮和页面稳定验证均保持不变。

完成扫描、去重和已处理排除后，才由单一函数：

```text
sortCollectionCandidatesOldestFirst(...)
buildCollectionQueue(...)
```

建立实际收集队列。

### 3.2 排序规则

第一排序：

```text
orderTime ASC
```

同时间稳定排序：

```text
sourcePage ASC
sourceCardIndex DESC
orderNumber ASC（缺少 source rank 时）
```

无效时间不会进入自动队列；已有订单会进入 `REVIEW_REQUIRED / ORDER_TIME_PARSE_FAILED`。

### 3.3 适用模式

- 完整收集：最旧 → 最新。
- 测试收集 1 单：选择最旧的尚未处理 eligible 订单。
- 只重试失败：失败集合按最旧 → 最新。
- 历史待追踪：与本轮候选合并后共同按时间升序。
- 恢复中断：读取原 run 的持久化 `queuePosition`，不重新扫描或重新排序。

### 3.4 持久队列

新增 `run_queue`，保存：

- `queue_position`
- `order_number`
- `order_time`
- `source_page`
- `source_card_index`
- `status`
- `final_sequence`

`runs` 同时保存：

- `processing_order = OLDEST_FIRST`
- `queue_created_at`
- `queue_candidate_count`
- `oldest_candidate_time`
- `newest_candidate_time`

运行中发现的新订单不会插入已冻结队列，留待下一轮。

### 3.5 系统订单编号

- 成功后才分配编号。
- 最旧成功订单取得 `系统订单 1`。
- 失败订单不占编号。
- 后续成功订单继续使用下一个号码。
- 失败订单日后重试成功时取得当时的新号码，不重排已发布目录。

### 3.6 UI

UI 明确区分：

```text
扫描顺序：最新 → 最旧
收集队列：最旧 → 最新
表格显示：最新优先
实际收集：最旧优先
```

运行中显示 queue 位置、当前订单日期、队列最早时间和最新时间。桌面与 390×844 手机视口均通过只读检查。

## 4. 自动测试

### 4.1 Collector

- lint：PASS
- typecheck：PASS
- build：PASS
- Unit：14 个测试文件，162 项 PASS
- Integration：4 个测试文件，79 项 PASS
- Playwright：11 项 PASS
- `git diff --check`：PASS

覆盖：

- 时间升序及跨日期
- 同时间稳定 tie-breaker
- 无 source rank 的订单号 fallback
- 测试收集 1 单选择最旧候选
- 完整收集 A → B → C
- 中间失败不占系统订单编号
- 失败重试仍为最旧优先
- 持久 queuePosition
- 中断重启恢复原队列
- 运行中新订单不插队
- 普通 reset 与 reset:zero
- 候选去重、7 日过滤、缓冲页、watchdog
- 图片下载、PDF 生成及编号文件夹
- 危险交易按钮点击 0 次

### 4.2 主系统回归

- 主系统 lint：PASS（只有既有 warning，0 error）
- 主系统 typecheck：PASS
- 主系统 Unit：46 个测试文件，331 项 PASS
- 主系统 Integration：36 个测试文件，214 项 PASS
- 主系统 build：PASS
- Product Pool / Receiving / Google Sheets / Hotsnet 浏览器回归：18 项 PASS

上述完整套件覆盖 source-image-reconciliation、subfolder import、PDF import、Product Pool、Receiving、Google Sheets fake 与 Hotsnet fake。

## 5. 第一次彻底归零

归零前旧真实资料：

- 最近 7 天发现：68
- 可收集：50
- 完成：50
- 系统订单：1–50
- PDF：50
- 图片：157
- unknown items：0

执行：

```text
reset:zero Dry Run
RESET_COLLECTOR_TO_ZERO
```

结果：

- Collector orders/revisions/runs/events/allocations 全部为 0
- 系统订单文件夹 0
- index 不存在
- next = 系统订单 1
- Profile 保留
- 账号绑定保留

一致性审计：

```text
C:\jc-local-system\data\1688-order-collector\backups\
reset-zero-audit-2026-07-24T10-08-25-709Z.json
```

## 6. 真实最近 7 天最旧优先验收

### 6.1 Run

- runId：`1784887748065-3cc56f`
- 开始：`2026-07-24T10:09:08.066Z`
- 完成：`2026-07-24T10:19:55.744Z`
- 状态：`COMPLETED`
- processingOrder：`OLDEST_FIRST`
- queueCreatedAt：`2026-07-24T10:09:49.681Z`
- cutoff（Asia/Kuala_Lumpur）：约 `2026-07-17 18:09:08`
- 页面每页：100
- 7 日发现：70
- 缓冲页读取但不保存：230
- eligible：50
- 完成：50
- 需检查：0
- 失败：0
- active run：0
- COLLECTING：0
- queue pending/processing：0

与旧运行相比多发现 2 笔近期订单，但 eligible 仍为 50。

### 6.2 队列范围

- 最旧候选：`2026-07-17 21:31:58`
- 最新候选：`2026-07-24 07:11:06`
- 候选总数：50
- 同时间 tie 组：5
- 中断恢复次数：0
- 当前 run 新订单插队次数：0
- 失败：0
- 失败占号：0

### 6.3 前 5 笔

| Queue | 下单时间 | 订单尾号 | sourcePage | sourceCardIndex | 系统订单 |
|---:|---|---:|---:|---:|---:|
| 1 | 2026-07-17 21:31:58 | 015620 | 1 | 69 | 1 |
| 2 | 2026-07-17 21:35:49 | 006438 | 1 | 68 | 2 |
| 3 | 2026-07-17 21:50:29 | 006438 | 1 | 67 | 3 |
| 4 | 2026-07-17 22:07:11 | 006438 | 1 | 66 | 4 |
| 5 | 2026-07-17 22:07:11 | 006438 | 1 | 65 | 5 |

### 6.4 后 5 笔

| Queue | 下单时间 | 订单尾号 | sourcePage | sourceCardIndex | 系统订单 |
|---:|---|---:|---:|---:|---:|
| 46 | 2026-07-23 11:57:18 | 142831 | 1 | 14 | 46 |
| 47 | 2026-07-23 11:57:18 | 051630 | 1 | 13 | 47 |
| 48 | 2026-07-23 12:18:34 | 060812 | 1 | 12 | 48 |
| 49 | 2026-07-23 12:26:28 | 142831 | 1 | 11 | 49 |
| 50 | 2026-07-24 07:11:06 | 097639 | 1 | 10 | 50 |

### 6.5 排序断言

对所有连续成功 allocation 自动检查：

```text
previous.orderTime <= current.orderTime
```

结果：

- 时间单调性违反：0
- queuePosition / systemOrderNumber 不一致：0
- queue `final_sequence` 不一致：0
- 非 COMPLETE queue 项目：0
- 第一笔是否最旧：是
- 最后一笔是否最新：是

5 组相同时间订单均按 `sourceCardIndex DESC` 稳定排列。

### 6.6 文件验收

- 系统订单文件夹：50
- PDF：50
- PDF 总页数：64
- 商品图片：157
- 总大小：67,054,988 bytes
- `.part`：0
- 未识别文件：0
- PDF/图片/Manifest 哈希错误：0
- 图片解码或尺寸错误：0

所有 50 份 PDF 均验证：

- `%PDF` 文件头
- 页数大于 0
- 文字层
- 正确订单号
- 商品名称、规格和数量

另对系统订单 1、25、50 的 PDF 第一页进行真实 PNG 渲染及视觉检查，版面、订单表格与商品内容均正常。

## 7. 第二次彻底归零

真实验收完成后停止 Collector，并再次执行：

```text
reset:zero Dry Run
RESET_COLLECTOR_TO_ZERO
```

Dry Run：

- orders：70
- queue：50
- allocations：50
- 系统订单文件夹：50
- PDF：50
- 图片：157
- unknown items：0

归零结果：

- orders：0
- order_revisions：0
- runs：0
- run_queue：0
- events：0
- processed history：0
- allocations：0
- 系统订单文件夹：0
- index：不存在
- staging/metadata/partial/failures/runtime/logs/locks：全部 0
- next：系统订单 1
- Profile：保留
- 账号绑定：保留

一致性审计：

```text
C:\jc-local-system\data\1688-order-collector\backups\
reset-zero-audit-2026-07-24T10-23-32-762Z.json
```

归零后只读 UI 启动会建立进程锁。关闭 UI 后发现一份已确认进程不存在的 stale lock；使用同一套 Dry Run + confirm 清理，最终 locks = 0。审计：

```text
C:\jc-local-system\data\1688-order-collector\backups\
reset-zero-audit-2026-07-24T10-25-56-875Z.json
```

## 8. 归零后只读 UI

未点击扫描或收集。

桌面及手机视口确认：

- Collector 版本：`1b9f420`
- 1688 登录：已验证 / 待运行
- 绑定账号：保留
- Collector：就绪
- 处理顺序：最旧订单 → 最新订单
- 最近 7 天发现：0
- 可收集：0
- 完成：0
- 需检查：0
- 失败：0
- 已分配：0
- 永久已处理：0
- 下一个系统订单：系统订单 1
- 订单列表：空
- 当前 run：无
- 最近错误：无

UI 验收后 Collector 已关闭，端口 3858 已释放。

## 9. 正式 JC 数据库四阶段证据

四次检查结果完全一致：

| 阶段 | Size | mtime UTC | SHA256 | Migration | integrity | FK errors |
|---|---:|---|---|---:|---|---:|
| 开始 | 3,551,232 | 2026-07-22T06:34:43.6997160Z | `54EE0D9E2624714059F6532554EEFB109F7D533431DB29B6A72A41E221D6F1C5` | 17 | ok | 0 |
| 第一次归零后 | 3,551,232 | 同上 | 同上 | 17 | ok | 0 |
| 真实收集后 | 3,551,232 | 同上 | 同上 | 17 | ok | 0 |
| 第二次归零后 | 3,551,232 | 同上 | 同上 | 17 | ok | 0 |

## 10. 最终声明

- 1688 PAGES ARE STILL SCANNED NEWEST TO OLDEST
- COLLECTION QUEUE IS SORTED OLDEST TO NEWEST
- TEST ONE ORDER SELECTS THE OLDEST UNPROCESSED ORDER
- FULL COLLECTION PROCESSES OLDEST ORDERS FIRST
- RETRY QUEUE IS OLDEST FIRST
- SAME-TIME ORDERS HAVE A STABLE TIE BREAKER
- RUN RESTART PRESERVES THE ORIGINAL QUEUE ORDER
- NEW ORDERS DO NOT INTERRUPT AN ACTIVE RUN
- THE OLDEST SUCCESSFUL ORDER RECEIVES 系统订单 1
- FAILED ORDERS DO NOT CONSUME NUMBERS
- REAL SEVEN-DAY OLDEST-FIRST VALIDATION PASSED
- SYSTEM ORDER TIMES WERE NON-DECREASING
- ALL COLLECTOR DATA WAS CLEARED AFTER VALIDATION
- ALL SYSTEM ORDER FOLDERS WERE DELETED
- NEXT SYSTEM ORDER IS 系统订单 1
- ORDER LIST IS EMPTY
- LOGIN PROFILE WAS PRESERVED
- ACCOUNT BINDING WAS PRESERVED
- PRODUCTION JC DATABASE WAS NOT MODIFIED
- NO REAL JC IMPORT
- GOOGLE SHEETS UNCHANGED
- FORMAL EXPORT UNCHANGED
- HOTSNET UNCHANGED
- NO MIGRATION
- NOT PUSHED
- READY_FOR_USER_OLDEST_FIRST_CLEAN_TEST
