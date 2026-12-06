# JC Local System 补货流程实现与隔离验证报告

报告时间：2026-07-16（Asia/Kuala_Lumpur）
项目：`C:\JC-Local-System`

## 1. Git 与执行边界

- 起始 HEAD：`37ff476e01ffef34ee74b31eafbab887513049d0`（`fix: restore receiving scroll after data load`）
- 实现 commit：`a6759e4`（`feat: add restock workflow`）
- 报告 commit：本文件所在的 `docs: record restock workflow validation` commit；完整 hash 由最终交付信息记录。
- 项目没有 remote；未 push。
- 未 reset、checkout、clean 或 stash；任务开始前已有的 tracked/untracked dirty files 均未覆盖、未暂存、未提交。
- 未启动正式 3847 服务；结束检查无 3847 listener。
- 未在正式数据库执行 Migration 016、转入补货、退款、取消退款、跨 Shipment 带入、Receiving 写入、Export、Matching、Repair 或 DeepSeek。

## 2. Migration 016 与数据模型

新增 `migrations/016_restock_workflow.sql`，在 `shipment_product_links` 增加：

- `restock_status TEXT NOT NULL DEFAULT 'none'`，CHECK 限制为 `none/pending/refunded/transferred`；
- `restock_target_shipment_id INTEGER NULL`；
- `restock_target_receiving_id INTEGER NULL`；
- 索引 `idx_shipment_product_links_restock_status_shipment(restock_status, shipment_id)`。

补货状态独立于 `is_manually_hidden`、`receiving_records.is_hidden`、Receiving status、Product active 与 Matching evidence。没有新增复杂补货表，也没有复制 Product/Receiving/Order/Shipment 资料。

## 3. 点货转入补货

- 点货批量栏顺序为“合并为配套 / 隐藏所选 / 转入补货 / 取消选择”。
- 仅允许当前有效 Product shape、draft Receiving、非 Transformation hidden、非 manual hidden、`restock_status=none` 且 Shipment 可写的完整记录。
- 确认框显示当前 Shipment、所选件数、逐项商品名与 `default_quantity`，并说明来源点货/未来 Export 排除及历史资料保留。
- 服务端先验证整个 selection；混入任何不合格项时整批零写入，不静默部分处理。
- 成功只把来源 link 更新为 `pending`，Receiving 全行不变；重复请求稳定 skip。
- 成功后捕获 list context、重载 Receiving、清 selection，不自动跳页。

## 4. 全局补货页面

- 新增 `/restock`，侧边栏顺序为“点货 / 补货 / 导出”。
- 只有“待处理”和“已退款”两个分类；成功转移不保留第三个分类。
- Source of Truth 为 `shipment_product_links`，JOIN Product、来源 Receiving、Order、Shipment 和 Product image。
- 页面继续验证来源 Receiving pair、`rr.is_hidden=0` 与 `activeProductShapePredicate()`。
- 每行显示图片、商品名、订单号、来源海运、完整数量、实收数量、参考成本、商品编号、Receiving 状态和补货状态。
- 支持 search、稳定 URL、scroll restoration、hard refresh 清 selection/modal、固定批量操作栏和现有图片 fallback。

## 5. 退款与取消退款

- `pending -> refunded` 只更新 `restock_status`；重复退款稳定 skip。
- `refunded -> pending` 只更新 `restock_status`；重复取消退款稳定 skip。
- 取消退款只返回补货待处理，不恢复原 Shipment 点货。
- Product、Receiving、数量、成本、编号、status、confirmed_at、Shipment 关系和历史 Export 均不变。

## 6. 跨 Shipment bootstrap

从 `linkProductToShipment()` 抽取共享 `ensureShipmentProductReceiving(db, input)`：

- Matching wrapper 继续传原 `matched_order_id` / `matched_identifier_id`，行为不变；
- Restock transfer 传 NULL matching evidence，不调用 rematch、whole-order pull、Alias Group、attach document、manual Product creation 或 Transformation link 服务；
- 使用同一个 Product，不创建 Product；
- 目标 Link 独立且默认 `restock_status=none`、`is_manually_hidden=0`；
- 目标 Receiving 的 default/received quantity 均以来源 `default_quantity` bootstrap；
- 目标成本读取当前 `Product.reference_unit_cost_myr`；
- `product_code=NULL`、`status=draft`、`confirmed_at=NULL`、`is_hidden=0`；不复制来源实收人工修改、code、confirmed、notes、quantity mode、manual hidden 或补货状态。

只有目标 Link 与 Receiving 都成功建立后，来源才更新为 `transferred` 并写入目标 Shipment/Receiving id。

## 7. Duplicate skip、事务、并发与幂等

预检与执行均逐项区分并显示：

- 目标已有待点货；
- 目标已有已确认点货；
- 目标 manual hidden；
- 目标 Transformation hidden；
- 目标处于补货状态；
- Link-only；
- Receiving-only；
- target 等于 source；
- completed target；
- 当前 Product 不是有效形态；
- 来源不在 pending 或来源 Receiving 缺失。

已知业务阻断为 skip，其他候选仍可在同一个 transaction 内成功；skip 项保持 pending 且目标资料不被覆盖。未知 SQLite/程序错误使全部本次成功候选与来源状态整体 rollback。

并发/重试验证确认：两个重复 transfer API 请求最终只有一个成功、一个稳定 skip；目标 `(shipment_id, product_id)` 最终各只有一个 Link 和一个 Receiving，Product 数量不增加。

## 8. 来源 Shipment、完成度与 Export

- 普通 Receiving GET 对存在 Link 的记录要求 `restock_status=none`；pending/refunded/transferred 不再出现在待点货、已点货、所有商品或已隐藏。
- 为保持既有 orphan Receiving 兼容规则，使用 `LEFT JOIN + COALESCE(restock_status,'none')`；完整 Integration 首轮发现并修复了强制 JOIN 导致的 4 个既有回归。
- Shipment completion summary 同样排除非 none 补货记录，不把补货解释成 confirmed、completed、hidden 或 deleted。
- `getExportPreview()` 新增 `spl.restock_status='none'`；Formal Export 继续复用该 Preview，因此来源 pending/refunded/transferred 不进入未来 Export。
- `export_runs`、`export_items`、`snapshot_json` 和历史文件没有更新或重算。

## 9. Manual hide、Bundle/Split/Undo 与 Matching 保护

- manual hide API 未改；补货服务不写 `is_manually_hidden`，hide/unhide 不写 `restock_status`。
- 补货记录被 Receiving GET 排除，因此不会进入点货 Bundle selection。
- active Bundle component、active Split parent、inactive output 和其他无效 shape 均被拒绝；普通 Product、有效 Bundle output 与有效 Split child 可进入补货。
- Bundle/Split/Undo 事务、数量、身份和 71 条 `consumed_by_bundle` 语义未修改；测试证明现有 source link 的 restock state 不会被 Bundle/Split/Undo 重置，Undo 后补货 source 仍不会回到来源 Receiving GET。
- Matching 继续使用共享 bootstrap 的 INSERT OR IGNORE；重复 Matching 不重置来源 restock state，也不重复 Link/Receiving。
- Restock transfer 不写 matching evidence 或 `last_matched_at`。

## 10. 成本、数量与编号保护

- 未修改 Product 净成本公式或成本 helper。
- 来源 `default_quantity`、`received_quantity`、`reference_unit_cost_myr`、`product_code`、status 和 confirmed_at 保持原值。
- 补货数量严格使用来源 `default_quantity`，不使用来源人工修改后的 `received_quantity`。
- 目标成本使用当前 Product 参考成本；目标 code 永远为空并进入目标 Shipment 自己的编号流程。
- 未修改 next-code suggestion、编号唯一性、confirmed 行为或 completed code edit。

## 11. Migration 015 一致性副本验证

一致性源备份：

- 路径：`C:\JC-Local-System\tmp\restock-20260716150508\migration015-source.db`
- SHA-256：`3c924563306be5fac1677fda653d873739525c1b5050829841f566d899c42265`
- length：2,306,048 bytes
- integrity：ok；Migration 15

Migration 016 隔离副本：

- 路径：`C:\JC-Local-System\tmp\restock-20260716150508\migration016-isolated.db`
- SHA-256：`9aa279fc97edadf3a33c70bd43f62d1c806d65368efca809f03c8d87bcdfc85d`
- length：2,326,528 bytes
- integrity：ok；Migration 16
- 既有 Link：923；`restock_status=none`：923；两个 target id 非 NULL：0/0
- manual hidden 非零：13，和 Migration 15 源一致
- 业务表计数前后相同：orders 332、products 1052、shipments 6、links 923、receiving 923、transformations 25、export_runs 8、export_items 339
- 未转补货前 Preview：205 项；前后 hash 均为 `e3c7b2a594712320d1f3c23a7b9b83c9cf4da5236bd73fa29c06ba842cd6805f`
- Export runs/items hash 前后分别为 `eb82a6...e282` / `ffffc2...e6bc`
- 第二次 migration：成功；Migration 016 记录仍为 1 条；Link 仍为 923

## 12. 自动化验证结果

- `npm run lint`：PASS，0 errors；2307 个 warning 均来自既有 Playwright trace/output 或既有未使用符号，本任务文件无 lint error。
- `npm run typecheck`：PASS。
- `npm run test`：PASS，32 files / 221 tests。
- `npm run test:integration`：PASS，25 files / 131 tests；其中 Restock 13 条 Integration 全部 PASS。
- `npm run build`：PASS，Next.js 16.2.10 production build 成功；`/restock` 与 5 个 restock API route 均进入产物。
- `npm run verify`：PASS（lint + typecheck + Unit + Integration + build）。
- `git diff --check`：PASS。
- 定向 Playwright：PASS，1/1；最终隔离 root 为 `C:\Users\HP\AppData\Local\Temp\jc-playwright-vM6i0D`。

Playwright 实际覆盖：点货勾选 draft、转入确认、来源消失、补货即时出现、待处理、1366×768 无横向溢出、sticky bar、URL/scroll restoration、hard refresh 清 selection/modal、目标预检、duplicate reason、部分成功、退款、已退款、刷新持久化、取消退款、目标 Receiving 出现、目标数量/成本/code/status 数据库核对。未调用 Formal Export、Matching、Repair 或 DELETE。

## 13. 正式数据库结束保护

正式主 DB 开始与结束一致：

- 路径：`C:\JC-Local-System\data\jc-local.db`
- SHA-256：`eb9b8116c874d867aefa89ea30726e0a22fd208cde1f4d7e382ef2777c0128ff`
- length：2,306,048 bytes
- mtime UTC：`2026-07-16T13:00:58.2162437Z`
- WAL length：107,152 bytes；mtime UTC：`2026-07-16T14:02:07.5969933Z`
- integrity：ok；Migration 15；`restock_status` 字段不存在
- counts：orders 332、products 1052、shipments 6、links 923、receiving 923、transformations 25、export_runs 8、export_items 339、lightweight audit logs 3
- manual hidden 非零：13
- 所有业务表 hash 与开始基线逐项一致
- Export runs hash：`eb82a6aed44594bb71d9fc16c0eaf353def18191d0bf265eb9f4cf71a7c6e282`
- Export items hash：`ffffc259d93bfae7f7be85c06683508f3085cdea262fdef36e554cb96214e6bc`
- snapshot_json hash：`a154f40d3013d56901376b3230edf853992fd63f7e82a7ea744be3ac2706ee41`

只读 SQLite 连接会触碰 32 KiB SHM 锁文件的 mtime；主 DB、WAL、所有逻辑内容和业务 hash 均未变化。这不是 Migration 或业务写入。

## 14. 最终判定

- RESTOCK WORKFLOW PASS
- SOURCE SHIPMENT RULES PASS
- REFUND REVERSIBLE PASS
- CROSS SHIPMENT TRANSFER PASS
- DUPLICATE SKIP WITH REASONS PASS
- BUNDLE SPLIT RULES UNCHANGED PASS
- MATCHING RULES UNCHANGED PASS
- MANUAL HIDE RULES UNCHANGED PASS
- COST QUANTITY CODE RULES UNCHANGED PASS
- HISTORICAL EXPORT IMMUTABLE PASS
- FORMAL DATABASE UNCHANGED PASS
- READY_FOR_FORMAL_RESTOCK_MIGRATION

正式 Migration 016 仍未执行。后续必须由用户单独明确授权，并继续采用正式备份、停服、迁移、完整校验与可回退流程。
