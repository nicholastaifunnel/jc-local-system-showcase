# 同 Tracking 多独立订单自动匹配修复报告

## 1. 问题定义

同一个 1688 PDF 原 Tracking 可以由多张独立订单共享。旧自动匹配只处理第一张命中的订单，导致海运 Excel 已包含 Tracking 时，后续订单的有效商品不能进入同一海运批次和点货流程。

基线：`a753488a498618aa8b994eb595872e866e81391f`。

## 2. 目标 Tracking 正式事实与修改前覆盖矩阵

正式库只读审计结果：

| 范围 | 候选订单 | 候选商品 | 已关联 | 缺少 |
|---|---:|---:|---:|---:|
| 订单 A | 1 | 1 | 1 | 0 |
| 订单 B | 1 | 5 | 0 | 5 |
| 总计 | 2 | 6 | 1 | 5 |

- 订单 A 的1款和订单 B 的5款均为 `active=1`、`source_type=import`、非拆分父商品。
- 六款商品的订单级 `tracking_no` 都规范化后完整等于目标 Tracking。
- 订单 A 的既有 link 来源为 automatic，存在可见 receiving，商品编号、已收数量和 confirmed 状态齐全。
- 订单 B 五款没有目标 shipment link 或 receiving。
- 报告不复制正式商品名称、私人资料或完整 dry-run product ID 明细。

## 3. 修改前自动匹配调用链

海运页面“重新匹配” → `POST /api/shipments/[id]/match` → completed shipment 写保护 → `runShipmentMatching()` → 从 `shipment_tracking_items` 读取 Excel Tracking → `findOrderByTracking.get()` → 读取该订单当前有效商品 → `INSERT OR IGNORE shipment_product_links` → `INSERT OR IGNORE receiving_records` → 更新 `shipments.last_matched_at` → 返回匹配统计。

首次导入也通过 `/api/shipments/import` 调用同一个 `runShipmentMatching()`，因此初次自动匹配和重新匹配共享同一根因。

## 4. 确切根因

旧 `lib/matching.ts` 存在：

```sql
SELECT oi.order_id, oi.id AS identifier_id
FROM order_identifiers oi
WHERE oi.normalized_value = ?
LIMIT 1
```

并通过 `query.get()` 只取得一行。随后只调用一次 `getProductsByOrder(hit.order_id)`。因此：

- 存在 `LIMIT 1` 和 single-row `get()`；
- 不是商品查询本身只取一件，而是订单发现阶段只取第一张订单；
- 没有 Map 覆盖、array.find、文件名推断或同 import batch 扩散；
- 每个 Tracking 循环仍会执行，但候选集合永远只有第一张订单；
- “是否未匹配”的旧统计只检查是否存在任意 `order_identifiers`，只要有一张订单/一件商品就把 partial 误当完整。

schema 不存在阻止多订单/多商品的一对一约束。现有约束是：

- `shipment_tracking_items`: `UNIQUE(shipment_id, tracking_normalized)`；
- `shipment_product_links`: `UNIQUE(shipment_id, product_id)`；
- `receiving_records`: `UNIQUE(shipment_id, product_id)`。

这些约束正好支持一个 Tracking 下多个商品，并保证同批商品和点货行唯一。

## 5. 修复后的候选集合算法

对每个 shipment Tracking：

1. 使用现有 `normalizeTracking()`：NFKC、trim、删除内部空白、ASCII 大写，保留前导零、连字符和下划线。
2. 对 `tracking_no` 和 `logistics_order_no` 做 `normalized_value = tracking_normalized` 完整精确相等。
3. 从所有直接订单商品及 `product_inherited_identifiers` 继承商品构造完整候选行。
4. 限定 `active=1 AND source_type!='split_parent'`。
5. 按 product_id 去重，不按 order_id 截断；订单集合仅用于审计和匹配统计。
6. 对每个唯一候选执行 shipment + product 增量 upsert。
7. 已有 link 和 receiving 保持；只有缺少商品新增。

没有 substring、LIKE、findFirst、LIMIT 1 或“找到第一张订单后停止”。三张合法订单共享同 Tracking 的测试同样全部纳入。

## 6. 当前有效商品 Source of Truth

自动匹配复用商品池和既有 shipment 逻辑的条件：`p.active=1 AND p.source_type!='split_parent'`。

- 包括普通有效商品、当前有效拆分子商品、回滚后恢复父商品、无图片、无短名、无 `live_name_suffix` 商品。
- 通过 inherited identifier 包含当前有效 bundle/转换结果。
- 排除失效商品、被取代的 `split_parent`、回滚后失效子商品和历史非活动结果。

## 7. 去重、状态与 partial 可收敛性

状态按唯一候选商品计算：

- `complete`: candidate > 0 且 missing = 0；
- `partial`: linked > 0 且 missing > 0；
- `unmatched`: candidate > 0 且 linked = 0；
- `no_candidate`: candidate = 0。

`linked <= candidate`，`missing = candidate - linked`。partial、unmatched 和 no_candidate 都计入 shipment 的未完成 Tracking；active manual target 继续按既有补救规则视为已处理。

统计最初采用逐 Tracking 查询后在 E2E 暴露重渲染性能回归，已改为单次 CTE 集合查询。正式 shipment 2 的完整性统计约 10ms；页面加载恢复稳定。

## 8. 增量 upsert 与 receiving 资料保护

- link 使用现有 `INSERT OR IGNORE`，由 `UNIQUE(shipment_id, product_id)` 保证幂等。
- receiving 对每个候选执行 `INSERT OR IGNORE`，可以补齐缺少行，但不会 UPDATE 已有行。
- 不删除 shipment 关系，不重建已确认点货，不覆盖商品编号、已收数量、成本、状态、备注、短名、图片或 `live_name_suffix`。
- 隔离历史1/6测试证明：已有 confirmed 行的编号、已收数量、成本和备注保持，新增恰好5行；第二次匹配新增0。

## 9. 同 Tracking 收敛与 manual whole-order pull 回归

schema 以唯一 `shipment_tracking_items` 行表示一个 shipment 内的 Tracking；没有需要另建的 package 表。所有新增 link 的 `matched_identifier_id` 均指向规范化值相同的源标识，receiving 展示因此收敛为同一 Tracking。测试确认只有一个 tracking item，不形成重复包裹或 receiving 行。

自动匹配不会读取 manual pull 作为原始候选事实，也不会删除/修改 `shipment_manual_order_pulls` 或其 product 审计。隔离测试中已有 manual product 与自动候选按 shipment + product 收敛为一行，active pull 审计保持不变。`a5c3e3d` 和 `a753488` 功能未回滚。

## 10. 正式只读 dry-run

使用新 `getTrackingMatchDryRun(shipmentId, tracking, readonlyDb)` 对正式库执行，结果：

```json
{
  "candidateOrderCount": 2,
  "candidateProductCount": 6,
  "existingProductCount": 1,
  "missingProductCount": 5,
  "duplicateProductCount": 0,
  "wouldAddProductIds": ["missing-1", "missing-2", "missing-3", "missing-4", "missing-5"],
  "status": "partial"
}
```

dry-run 使用 readonly SQLite 连接，只执行 SELECT；未创建 link、receiving 或 bundle。

## 11. 隔离验收与自动化测试

- 初始 1+5：候选2订单/6商品；第一次关联6、receiving 6、tracking item 1。
- 历史 partial：已有1、补入5、最终6；旧 receiving 全字段保持。
- 第二次重新匹配：新增0；link、receiving 仍各6。
- 三订单共享 Tracking：全部订单和全部有效商品进入；前缀、后缀、子串、失效商品、`split_parent` 不进入。
- manual audit：active pull 及 product 审计保持。
- exact PDF order lookup、编号绑定、不自动填下一编号、export preview/Excel 名称、`code.jpg`、无编号不导出、completed export 等既有测试均通过。

完整命令：

- `npm run lint`: PASS，0 error，原有10 warning，无新增。
- `npm run typecheck`: PASS。
- `npm run test`: 25 files / 172 tests PASS。
- `npm run test:integration`: 18 files / 84 tests PASS。
- `npm run test:e2e`: 退出码0，40 passed / 4个既有条件跳过。
- `npm run build`: PASS。
- `npm run verify`: PASS，退出码0。

## 12. 视觉回归

没有修改页面 JSX、CSS、列、按钮或 Modal。E2E 在 1920、1600、1440、1366 验证海运页面、手动整单拉入卡片和点货布局：无横向溢出、无列宽变化、无按钮跑位、无新增原生白色控件。商品池四宽度回归也通过。

## 13. 修改文件

- `lib/matching.ts`
- `app/api/shipments/route.ts`
- `app/api/dashboard/route.ts`
- `lib/shipment-workflow.ts`
- `tests/unit/matching.test.ts`
- `tests/integration/multi-order-tracking-matching.test.ts`
- `tests/e2e/shipment-workflow.spec.ts`
- `MULTI_ORDER_TRACKING_AUTO_MATCH_REPORT.md`

## 14. Migration 与正式资料保护

- 不需要 migration；最新正式 migration 仍为 `010_manual_whole_order_pull.sql`。
- 未执行正式重新匹配或 Refresh matching。
- 未执行正式整单拉入；目标两个订单 manual pull 数仍为0。
- 未修改正式 receiving；目标仍只有订单 A 的既有 confirmed 行，字段与修改前一致。
- 全库 active manual pull 仍为任务开始前既有的1条，时间未变，本任务没有创建、删除或撤销。
- 未修改正式商品编号、Tracking、shipment、短名、图片或 `live_name_suffix`。
- 未执行正式 Export；最新 `export_runs` 仍为 `2026-07-10 13:31:29`。
- Commit：本报告提交后由 Git 生成，最终 hash 见最终回复。
- 未 push；项目没有 remote。

## 15. 最终判定

- MULTI ORDER SAME TRACKING DISCOVERY：PASS
- ALL MATCHING ORDERS INCLUDED：PASS
- ALL ACTIVE PRODUCTS INCLUDED：PASS
- HISTORICAL PARTIAL MATCH REPAIRED IN TEST：PASS
- PARTIAL TRACKING REMAINS RECONCILABLE：PASS
- SHIPMENT PRODUCT UNIQUENESS：PASS
- IDEMPOTENT INCREMENTAL MATCH：PASS
- SAME TRACKING BUNDLE CONVERGENCE：PASS
- EXISTING RECEIVING DATA PRESERVED：PASS
- MANUAL WHOLE ORDER PULL REGRESSION：PASS
- TARGET TRACKING DRY RUN：PASS
- SHIPMENT PAGE VISUAL REGRESSION：PASS
- RECEIVING PAGE VISUAL REGRESSION：PASS
- FULL FUNCTION REGRESSION：PASS
