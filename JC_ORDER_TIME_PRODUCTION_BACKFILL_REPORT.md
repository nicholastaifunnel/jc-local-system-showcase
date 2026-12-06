# JC Local System 正式订单下单时间 Backfill 报告

## 1. 最终结论

本次正式订单下单时间 Backfill 已成功完成。

- 最终状态：`ORDER_TIME_PRODUCTION_BACKFILL_COMPLETED`
- 已批准目标：453
- 实际写入：453
- 写入字段：仅 `orders.ordered_at`
- 事务：`BEGIN IMMEDIATE`
- COMMIT：成功
- 冲突：0
- 缺失：0
- 回填后逐秒一致：453/453
- 第二次幂等 Dry Run：would update 0、already exact 453

## 2. Git 与授权范围

- 开始 HEAD：`ac07e0c`
- 实现完成 HEAD：`4771c5d`
- 实现 Commit：`4771c5d feat: backfill recovered order timestamps`
- 报告 Commit message：`docs: record production order time backfill`
- Branch：`master`
- Push：未执行

本次用户明确授权：

- 使用已通过完整 Dry Run 的 453 笔结果；
- 只回填订单真实下单时间；
- 创建并验证正式备份；
- 执行字段级、数据库完整性、幂等性和排序只读验收；
- 创建审计报告。

没有把授权扩大到任何其他生产操作。

## 3. 正式输入

- 机器报告：`C:\jc-local-system\reports\order-time-recovery-dry-run.json`
- 人工审计报告：`C:\jc-local-system\JC_ORDER_TIME_MULTIPLE_PDF_EXCEPTION_AUDIT_REPORT.md`
- 输入记录：453
- 唯一 order ID：453
- 唯一订单号：453
- 无重复订单号
- 时间格式：453 笔均为 `YYYY-MM-DD HH:mm:ss`

输入分类：

| 分类 | 数量 |
|---|---:|
| `RECOVERABLE_EXACT` | 449 |
| `DUPLICATE_PDF_COPIES_SAME_ORDER_TIME` | 4 |
| 其他可恢复分类 | 0 |
| 阻断分类 | 0 |

四笔重复 PDF 订单保持已批准结果：

| 订单号 | 下单时间 |
|---|---|
| `5120964396789015620` | `2026-06-21 22:19:20` |
| `5125021200766006438` | `2026-07-18 21:28:20` |
| `5124770678055133649` | `2026-07-18 23:13:54` |
| `5125612033710006438` | `2026-07-22 08:52:59` |

没有重新猜测、下载或选择 PDF，也没有使用文件时间、发货时间、文件夹顺序或用户勾选顺序推断。

## 4. 正式数据库与 Schema 审计

- 正式数据库：`C:\jc-local-system\data\jc-local.db`
- 订单表：`orders`
- 主键：`orders.id INTEGER PRIMARY KEY AUTOINCREMENT`
- 订单号：`orders.order_no_original TEXT NOT NULL`
- 下单时间：`orders.ordered_at TEXT`
- `orders` trigger：0
- `orders.updated_at`：不存在
- 自动排序字段：不存在
- Schema Migration 权威版本：`schema_migrations MAX(version) = 17`
- `PRAGMA user_version`：0
- Journal mode：WAL

项目从未使用 `PRAGMA user_version` 表示 Migration；本次保持 `user_version=0` 和正式 Migration 17 都不变。

回填前正式库状态：

- 总订单：454
- 正式目标订单：453
- 手工订单：1（`__manual__`，不在目标内）
- 目标 date-only：453
- 目标完整 datetime：0
- 目标 NULL：0
- 无法解析：0
- 453 笔目标全部存在且各自只匹配一行

## 5. 回填前数据库指纹

- 主 DB size：4,239,360 bytes
- 主 DB mtime UTC：`2026-07-25T13:52:29.6729859Z`
- 主 DB SHA256：`7691836C6FB7D0EFEB41B491ED94C4C77FA570EAB88E24D97D4B2BFB58409028`
- 逻辑数据库序列化 SHA256：`41B326C4FCF6B1C5A97810662FB5D52743CA8A2469531542BAAF0A2F1D7CCF2A`
- integrity：`ok`
- foreign key errors：0
- Journal mode：`wal`
- `schema_migrations`：17
- `PRAGMA user_version`：0

## 6. 正式备份

使用 `better-sqlite3` Online Backup API 创建一致性备份，没有在 WAL 活跃时粗暴复制主 DB。

- 备份目录：`C:\jc-local-system\backups\order-time-backfill\2026-07-27T13-48-03-261Z`
- 备份文件：`C:\jc-local-system\backups\order-time-backfill\2026-07-27T13-48-03-261Z\jc-local.db`
- Size：4,263,936 bytes
- mtime UTC：`2026-07-27T13:48:03.2849289Z`
- SHA256：`F0B6475686119F83441FA82C73EA55D6E31B90044BC293795F4BBE43AEFF44D8`
- integrity：`ok`
- foreign key errors：0
- Migration：17
- `PRAGMA user_version`：0

备份的 schema、订单数、全部业务资料（排除待授权修改字段的比较方式）和完整订单时间 hash 均与事务前正式库一致。备份没有提交到 Git。

## 7. 正式事务

执行顺序：

1. 严格验证 453 笔机器输入。
2. 检查正式 DB 主文件 SHA256 与批准基线。
3. 使用 `busy_timeout=0` 取得 `BEGIN IMMEDIATE`，确认当时没有 active writer。
4. 在锁内检查 DB 健康、schema、当前值和完整回填计划。
5. ROLLBACK 只读锁探测，不留下变化。
6. 创建并验证 SQLite Online Backup。
7. 再次取得正式 `BEGIN IMMEDIATE`。
8. 确认备份后基线和逐笔计划没有发生变化。
9. 逐笔使用 order ID + 原始订单号 + 旧值精确匹配。
10. 验证每个 UPDATE 恰好修改一行。
11. 在同一事务内确认 453 笔全部逐秒一致。
12. 比较所有授权外业务不变量。
13. COMMIT。

结果：

| 状态 | 数量 |
|---|---:|
| `UPDATED_FROM_NULL` | 0 |
| `UPDATED_FROM_DATE_ONLY` | 453 |
| `ALREADY_EXACT` | 0 |
| `CONFLICT` | 0 |
| `MISSING` | 0 |
| 实际 UPDATE | 453 |

所有 453 笔都是“当前 date-only 日期与恢复日期一致”的安全升级。没有覆盖任何不同日期或不同完整时间。

## 8. 回填后数据库验收

- 总订单：454（不变）
- 正式目标：453
- 目标完整 datetime：453
- 目标 date-only：0
- 目标 NULL：0
- 目标无法解析：0
- 逐秒匹配机器报告：453/453
- 不匹配：0
- 手工订单 `__manual__`：仍为 NULL
- integrity：`ok`
- foreign key errors：0
- Migration：17
- `PRAGMA user_version`：0

回填后物理文件：

- 主 DB size：4,239,360 bytes
- 主 DB mtime UTC：`2026-07-25T13:52:29.6729859Z`
- 主 DB SHA256：`7691836C6FB7D0EFEB41B491ED94C4C77FA570EAB88E24D97D4B2BFB58409028`
- WAL size：4,185,952 bytes
- WAL mtime UTC：`2026-07-27T13:48:03.6081529Z`
- WAL SHA256：`D27C78FBD9B4343F0F8110D265AC06A39936F73D0140034D4E9506A271FDDA2E`
- 回填后逻辑数据库 SHA256：`D3F871A59317949864467EDD2F9D9A605ADC75426F5ECDC9DBD0ED3D7C10EA1D`

说明：正式服务持有 WAL 连接，因此已提交变化位于 WAL；主 `.db` 文件的物理 size、mtime 和 SHA 暂时保持旧值是正常 SQLite WAL 行为。逻辑数据库 SHA 和 WAL 指纹已经变化，并且重新打开只读连接可以读取全部 453 个新时间。

## 9. 字段级变更证据

机器审计：

`C:\jc-local-system\reports\order-time-production-backfill-audit.json`

其中包含 453 笔逐行证据：

- order ID
- order number
- before
- after
- recovery classification
- recovered source
- changed
- update status

核心全库不变量：

| 不变量 | 回填前 | 回填后 | 结果 |
|---|---|---|---|
| 总订单数 | 454 | 454 | 相同 |
| 正式订单数 | 453 | 453 | 相同 |
| order ID 集合 hash | `3dac9f74089cdf94c281345922ad2137ac14dad94d3e7f5eddb4920e38cb1f1e` | 同左 | 相同 |
| order number 集合 hash | `e5b1c4301fb5ab1fc46aebc47c6f7adfb18ed9c2707befb774af8117b14bf70f` | 同左 | 相同 |
| 产品数 | 1,641 | 1,641 | 相同 |
| Schema hash | `1e2a726f7eabf7f1017b10e00296a7f98f6fd6bfb8e580192714c08644126912` | 同左 | 相同 |
| orders 除 `ordered_at` 外 hash | `9c39afb5ac32a707c7e8b6663e266a704b63223099d3ff74fac7ea51bfe0c6ae` | 同左 | 相同 |
| 非目标 order time hash | `fe1f00049ddbcad8277f68cdec4bf7fd0c5b803dbd7ad1a6db48240acace2808` | 同左 | 相同 |
| 全库除 `orders.ordered_at` 外业务 hash | `2877cda02367c5b0aedfe2d75f65d64675b416ea0b0cd0d73d62f0925f1f968f` | 同左 | 相同 |

订单金额汇总前后相同：

- `original_total_rmb`：108,306.26
- `domestic_freight_rmb`：3,921.94
- `discount_rmb`：2,941.46

其他业务证据：

- 所有业务表 row count 前后相同。
- `export_runs`：25 行，前后相同。
- `export_items`：2,528 行，前后相同。
- `app_settings`：11 行，前后相同。
- `source_documents`：458 行，前后相同。
- 数据库没有独立 customer table，因此客户数为 N/A；全库授权外 hash 证明现有客户相关字段未改变。
- `orders` 没有 status 字段，因此订单状态分布为 N/A；orders 授权外 hash 证明其他订单字段未改变。
- `export_runs` 没有 status 字段；Formal Export 表内容由全库授权外 hash 与 row count 证明未改变。
- Google Sheets sync log 位于 Google Sheet，OAuth/settings 位于 repo 外本机资料，不在正式 DB；本轮没有调用 Google API，`app_settings` 也未改变。
- Hotsnet 状态不在正式 DB 的独立表内；本轮没有运行 Hotsnet，正式 DB 全库授权外 hash 未改变。

完整 order-time hash 从：

`231a16a2d0d1bec9e45a1aa414559f8d4df2760071668f97fbd3364441394720`

变为：

`52ab7b4cf402c824437e1c5c8a4d41fb6bd5750f3b35362d86934f0c1c04aa5e`

这是唯一获授权变化。

## 10. 幂等 Dry Run

正式 COMMIT 后重新运行同一个 Backfill runner 的只读模式：

- target：453
- would update：0
- already exact：453
- conflicts：0
- missing：0
- duplicates：0
- 状态：`ORDER_TIME_BACKFILL_ALREADY_APPLIED`

没有执行第二次写入。

## 11. 排序只读验收

只使用正式数据库的只读连接及共享排序函数，没有创建真实 PDF/Excel，也没有连接 Google Sheets。

### 页面订单批次

`2026-07-18` 共 4 笔，按旧到新、同日早到晚排列。

特别验证：

1. `5125021200766006438` — `2026-07-18 21:28:20`
2. `5124770678055133649` — `2026-07-18 23:13:54`

顺序正确。

### 产品 Excel 批次准备

- 当选择顺序为 23:13 → 21:28 时，canonical 结果仍为 21:28 → 23:13。
- 当选择顺序本身为 21:28 → 23:13 时，结果相同。
- Checkbox 顺序不控制输出顺序：PASS。

### PDF 资料库批次准备

共享 PDF chronological sorter 输出：

1. `5125021200766006438`
2. `5124770678055133649`

PASS。

### Google Sheets 当前批次

当前批次使用与 Excel 相同的 canonical ProductDataOrder 顺序：

1. `5125021200766006438`
2. `5124770678055133649`

没有调用 Google API，没有写入或重排历史行。

### 缺时间

把真实同日订单与缺时间的手工订单一起交给共享 sorter，缺时间订单仍排最后：PASS。

## 12. 自动测试与 Gates

正式写入前：

| Gate | 结果 |
|---|---|
| Unit | 50 files / 359 PASS |
| Integration | 38 files / 219 PASS |
| Playwright | 81 PASS / 4 条件性 SKIP |
| order-time recovery | PASS |
| parser | PASS |
| datetime/date-only | PASS |
| half-open date range | PASS |
| chronological / same-day / missing-last | PASS |
| checkbox independence | PASS |
| Excel / PDF batch preparation | PASS |
| Google Sheets current batch / history preservation | PASS |
| rollback / idempotency / conflict detection | PASS |
| lint | PASS，0 error；321 个既有 warning |
| typecheck | PASS |
| build | PASS；12 个既有 Turbopack warning |
| `git diff --check` | PASS |

新增安全测试覆盖：

- NULL 与 date-only 计划分类。
- already exact 跳过 UPDATE。
- 日期冲突、完整时间冲突和无效格式阻断。
- 单一 `BEGIN IMMEDIATE` 事务更新。
- 只修改 `ordered_at`。
- 任一冲突整批 ROLLBACK。
- 目标缺失整批 ROLLBACK。
- 第二次计划全部 `ALREADY_EXACT`。

## 13. 禁止操作确认

- Migration：未执行
- Schema 变更：未执行
- 新增/删除订单：未执行
- Product 修改：未执行
- Customer 修改：未执行
- 金额修改：未执行
- 订单状态修改：未执行
- 重新抓取/下载 1688：未执行
- 真实 PDF 导出：未执行
- 真实产品 Excel 导出：未执行
- Google Sheets 写入：未执行
- Google Sheets 历史重排：未执行
- JC Import：未执行
- Formal Export：未执行
- Hotsnet：未执行
- Collector：未执行
- Reset：未执行
- 自动恢复备份：未执行
- Push：未执行
- 用户原有 dirty/untracked：全部保留，未纳入提交

## 14. 最终状态声明

- `ALL 453 RECOVERED ORDER TIMES WERE VALIDATED`
- `THE PRODUCTION ORDER TIME BACKFILL WAS COMMITTED`
- `ALL TARGET ORDERS NOW HAVE THE EXPECTED TIMESTAMP`
- `THE BACKFILL IS IDEMPOTENT`
- `A SECOND DRY RUN WOULD UPDATE ZERO ORDERS`
- `NO ORDER TIME CONFLICTS REMAIN`
- `NO ORDERS WERE ADDED OR DELETED`
- `NO PRODUCT DATA WAS MODIFIED`
- `NO CUSTOMER DATA WAS MODIFIED`
- `NO ORDER AMOUNTS WERE MODIFIED`
- `NO ORDER STATUS WAS MODIFIED`
- `DATABASE SCHEMA WAS NOT MODIFIED`
- `MIGRATION VERSION REMAINS 17`
- `DATABASE INTEGRITY IS OK`
- `FOREIGN KEY ERRORS ARE ZERO`
- `CHRONOLOGICAL SORTING IS VALIDATED`
- `SAME-DAY ORDERS SORT EARLIEST TO LATEST`
- `MISSING TIMES SORT LAST`
- `CHECKBOX SELECTION ORDER DOES NOT CONTROL EXPORT ORDER`
- `GOOGLE SHEETS HISTORY WAS NOT REORDERED`
- `NO REAL PDF EXPORT`
- `NO REAL EXCEL EXPORT`
- `NO GOOGLE SHEETS WRITE`
- `NO JC IMPORT`
- `NO FORMAL EXPORT`
- `NO HOTSNET OPERATION`
- `NO COLLECTOR OPERATION`
- `NO RESET`
- `PRODUCTION BACKUP WAS CREATED AND VERIFIED`
- `USER DIRTY AND UNTRACKED FILES WERE PRESERVED`
- `NOT PUSHED`
