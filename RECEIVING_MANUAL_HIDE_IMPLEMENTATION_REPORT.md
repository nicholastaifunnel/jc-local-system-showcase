# JC Local System Shipment-scoped Receiving Manual Hide 实现报告

执行日期：2026-07-16（Asia/Kuala_Lumpur）

## 1. 版本与授权边界

- 起始 HEAD：`bb7b4dc3056c435b4838f4f780810a00d2b9e181`
- Implementation HEAD：`55ec1a6248ec7b55c7db10dc6c903d77b3b6c6a9`
- 最终 Report commit hash：由 `docs: record receiving visibility validation` 提交生成后在最终交付中记录；Git commit 无法在自身内容中预写最终 hash。
- 本轮只实现隐藏所选、已隐藏分类、解除隐藏、OPTION B Export 过滤。
- 未实现“带入其他海运批次”。
- 项目没有 remote；未 push。

既有 dirty files 全部保留，未执行 reset、checkout、clean、stash 或覆盖。

## 2. Export OPTION B

用户已明确选择 OPTION B：人工隐藏商品排除当前 Shipment 未来的 Export Preview 和 Formal Export，历史 Export 永远不变。

过滤只在 `lib/export.ts::getExportPreview()` 增加。Formal Export 的 `runExport()` 继续调用同一 `getExportPreview()`，没有在 route 层复制第二套逻辑，也没有修改 Export 格式或 snapshot schema。

## 3. Migration 015

新增：`migrations/015_add_manual_hidden_to_shipment_product_links.sql`

只执行：

```sql
ALTER TABLE shipment_product_links
  ADD COLUMN is_manually_hidden INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_shipment_product_links_manual_hidden
  ON shipment_product_links(shipment_id, is_manually_hidden);
```

没有新增 Product 全局字段、Receiving 人工隐藏字段、visibility 表、reason、timestamp 或 user 字段。现有 `receiving_records.is_hidden/hidden_reason` 完全未改，继续只属于 Bundle/Split/Undo 形态隐藏。

## 4. 修改文件

Implementation commit 共 10 个文件：

- `migrations/015_add_manual_hidden_to_shipment_product_links.sql`
- `lib/receiving-visibility.ts`
- `app/api/receiving/visibility/route.ts`
- `app/api/receiving/route.ts`
- `app/receiving/page.tsx`
- `lib/receiving-ui.ts`
- `lib/export.ts`
- `tests/unit/receiving-ui.test.ts`
- `tests/integration/receiving-manual-visibility.test.ts`
- `tests/integration/product-transformation.test.ts`（只补齐既有 Export fixture 的必要 Shipment link）

没有修改 Parser、Repair、Tracking Alias Group、Matching业务逻辑、Product Pool、成本、Receiving数量/编号、Bundle/Split transaction、图片、短名或 Export 格式。

## 5. Receiving GET 与四个分类

Receiving GET 仍以 `receiving_records` 为驱动，继续要求：

- `rr.is_hidden = 0`
- `activeProductShapePredicate()` 有效

它不再排除人工隐藏 item，而是通过精确 `(shipment_id, product_id)` link 返回 `isManuallyHidden`，由 UI 分类：

- 待点货：非 confirmed 且未人工隐藏
- 已点货：confirmed 且未人工隐藏
- 所有商品：全部未人工隐藏有效商品
- 已隐藏：全部人工隐藏有效商品

URL 支持 `status=hidden`；search、quantity filter、Shipment、workflow 和 scroll context 均继续参与现有 context key。Hard refresh 不保存 selection/modal。

## 6. Hide/Unhide API

新增 `POST /api/receiving/visibility`：

```json
{
  "shipmentId": 3,
  "receivingIds": [1681],
  "action": "hide"
}
```

服务器在同一 transaction 内重新验证：

- Shipment 存在且按现有规则可写
- Receiving id 正整数、非空、无重复
- Receiving 属于请求 Shipment
- 精确 link 存在
- `rr.is_hidden=0`
- Product 仍满足当前 effective shape resolver

唯一 UPDATE 是 `shipment_product_links.is_manually_hidden = 0/1`，使用明确赋值而非 toggle。返回 `succeeded[]`、`skipped[]`、`failed[]`，每项带 receiving/product/code/status/reason。

重复 hide/unhide 稳定 skip；两个重复 API 请求一个成功、一个 skip，最终只收敛到目标状态。未知 SQLite 错误会抛出并使整批 transaction rollback；TEMP trigger 故障测试证明第一项更新也会回滚。

## 7. confirmed 商品与原业务资料保护

confirmed row 现在可勾选进行 hide/unhide。隔离正式副本实际验证 Receiving 1681/1682：

- status：confirmed，前后不变
- Product code：A5937/A5938，前后不变
- received/default quantity：20，前后不变
- reference cost：RM1.72，前后不变
- confirmed_at：前后不变
- Product、Receiving、link非隐藏字段 hash：前后相同

另一 Shipment 中同一 Product 的 link flag 不受影响。没有删除 Product、link 或 Receiving。

## 8. Bundle selection、Bundle/Split/Undo

checkbox 扩展到 pending、confirmed、manual hidden，但现有 Bundle payload/API/createBundle/quantity rule 未改。

Bundle button 只有“完整 selection 至少2件，且所有 selected 都是未confirmed、未人工隐藏、仍在当前列表”才启用；不允许混合 selection 静默取 draft 子集。禁用原因优先明确显示：

- 已点货商品不能建立配套
- 已隐藏商品不能建立配套，请先解除隐藏
- 至少选择两件
- stale selection

集成测试对人工隐藏 source 执行 Bundle+Undo 和 Split+Undo，原 source link 的 `is_manually_hidden` 始终保持；transformation snapshot 没有增加人工隐藏语义，`activeProductShapePredicate()` 未修改，正式库既有 `consumed_by_bundle` 语义不变。

## 9. Export OPTION B 验证

`getExportPreview()` 新增：

```sql
JOIN shipment_product_links spl
  ON spl.shipment_id = rr.shipment_id
 AND spl.product_id = rr.product_id
...
AND rr.is_hidden = 0
AND spl.is_manually_hidden = 0
```

隔离 Product 579/Receiving 1681 验证：

- hide 前 Preview：Product 579、580 均存在；eligible 187
- hide 579 后：579 排除、580保留；eligible 186
- unhide 579 后：579恢复；eligible 187

没有执行 Formal Export；Formal Export 继续复用已验证的共享 Preview。

## 10. 历史 Export 保护

隔离操作前后：

- export_runs 全行 hash：`eb82a6aed44594bb71d9fc16c0eaf353def18191d0bf265eb9f4cf71a7c6e282`
- export_items 全行 hash：`ffffc259d93bfae7f7be85c06683508f3085cdea262fdef36e554cb96214e6bc`
- snapshot_json ordered hash：`a154f40d3013d56901376b3230edf853992fd63f7e82a7ea744be3ac2706ee41`
- changedExportRuns：0
- changedExportItems：0

正式 Export 文件共16个；聚合路径/length/mtime/SHA证据 hash 为 `377d5213b73fa5c18e9ceab2cf9a3fa212fb10728510327bc1f4abc440c4139d`，最新 mtime 仍为 `2026-07-16T06:32:01.9720826Z`，早于本任务；changedExportFiles=0。

## 11. Matching 保护

隐藏保留原 link 与 Receiving。集成测试在 flag=1 后调用现有 matching bootstrap `linkProductToShipment()`；其 `INSERT OR IGNORE` 没有重置 flag，link/Receiving 各保持一条。没有修改 Matching service、route、触发边界、matched evidence 或 `last_matched_at`。

## 12. Code、下一建议编号与 Shipment workflow

- hide/unhide 不修改 product_code；隐藏不释放 A5937/A5938。
- Receiving GET 仍返回人工隐藏 row，因此现有 used-code/suggested-code 计算继续看到其 code。
- 隔离 UI 前后下一建议编号均为 A6104。
- code uniqueness、conflict 和 completed code edit 代码未改。
- `computeCompletionSummary()` 前后对象完全相同；它仍只处理 transformation `rr.is_hidden`。
- completed Shipment 继续被现有写保护拒绝；workflow_status/completed_at 不变。
- 隐藏不会确认 Receiving、不会自动完成 Shipment。

## 13. Migration 隔离验证

隔离库：`C:\JC-Local-System\tmp\manual-hide-v1\manual-hide.db`

- 来源：正式库通过 SQLite Backup API 生成的一致性副本
- Migration 前 SHA：`668e2d225ad5087b20be2df900db26d533527fdb4227d9e186f4eae0302e7894`
- Migration 015 连续执行两次：均成功；第二次没有重复加列或报错
- 923 个既有 link：`is_manually_hidden=0`
- 所有业务表计数：不变
- Migration/功能验收后 integrity_check：`ok`
- 最终隔离 DB SHA：`d7f19189760bc57d3b035081113e5ce2314270e471bfc12ff35bb2839bf36fdb`
- 最终人工隐藏数：0（所有 UI/API 测试 item 已解除）

## 14. 自动化测试

最终完整矩阵（最后一次代码变化后重新执行）：

- lint：PASS，0 errors；316 个既有 warnings
- typecheck：PASS
- Unit：31 files / 216 tests PASS
- Integration：24 files / 118 tests PASS
- build：PASS；只有既有 Turbopack/NFT tracing warning
- verify：PASS
- `git diff --check`：PASS

新增单元测试覆盖四tab、search+quantity、hidden分类和混合selection Bundle保护。新增集成测试覆盖 hide/unhide draft/confirmed、幂等、错误关系、transformation-hidden/invalid shape、跨Shipment隔离、Matching、OPTION B、历史 Export、Bundle/Split/Undo、code/suggestion、workflow、warm GET、rollback 和重复 API 收敛。

## 15. 隔离 Playwright 验收

- 服务：`http://127.0.0.1:3851`
- DB：只连接隔离 `manual-hide.db`
- viewport：1366×768；clientWidth=scrollWidth，无横向溢出
- 四tab：待点货23、已点货187、所有商品210、已隐藏0
- confirmed Receiving 1681 可勾选
- sticky bar 保留“已选择N件”、固定位置、合并为配套、隐藏所选/解除隐藏、取消选择
- confirmed selection 时 Bundle disabled；hidden selection 时精确显示“已隐藏商品不能建立配套，请先解除隐藏”
- 隐藏确认明确 Shipment、数量、只影响当前批次、排除未来 Export、不删除资料/不影响历史 Export
- hide 后普通 confirmed tab 移除 row，hidden count=1，selection清除
- `status=hidden&q=A593` 切换并 hard reload 后仍保留，row/flag持久化
- unhide 后 hidden count=0，row离开 hidden tab并恢复 Preview
- 网络只有预期 visibility POST、Receiving/Shipment/Preview GET 和静态prefetch/image GET；没有 Matching、Repair、Bundle、Split、Receiving save 或 Formal Export
- 隔离资料目录没有复制图片，因此焦点图像 GET 的404属于预期测试环境现象，不影响功能/数据库。

## 16. 正式数据库开始/结束Gate

正式 DB：`C:\JC-Local-System\data\jc-local.db`

开始与结束完全相同：

- SHA-256：`5bf9b9759ba5b4484d630d7a8b7960bb4d49d3aa0a9c88002e2bfec52dd78e1d`
- mtime UTC：`2026-07-16T09:53:24.242Z`
- length：`2,289,664` bytes
- integrity_check：`ok`
- orders 332
- products 1,052
- shipments 6
- shipment_product_links 923
- receiving_records 923
- product_transformations 25
- export_runs 8
- export_items 339
- max schema migration：14
- `is_manually_hidden` column present：false

正式 localhost:3847 没有被冷启动或重启；没有执行 Migration 015、hide/unhide、Export、Bundle/Split、Receiving save、Matching、Repair 或 DeepSeek。

## 17. Commit与发布状态

- Implementation commit：`55ec1a6248ec7b55c7db10dc6c903d77b3b6c6a9`
- Report commit：本文件所属 `docs: record receiving visibility validation` commit；准确 hash 在最终交付中记录。
- 未提交正式DB、WAL、SHM、backup、隔离DB、截图、trace、CSV或既有无关dirty files。
- 未 push。
- 未执行正式 Migration。

## 18. 最终判定

- `MANUAL_HIDE_IMPLEMENTATION PASS`
- `EXPORT OPTION B PASS`
- `BUNDLE RULES UNCHANGED PASS`
- `MATCHING RULES UNCHANGED PASS`
- `CODE RULES UNCHANGED PASS`
- `SHIPMENT WORKFLOW UNCHANGED PASS`
- `HISTORICAL EXPORT IMMUTABLE PASS`
- `FORMAL DATABASE UNCHANGED PASS`
- `READY_FOR_FORMAL_MANUAL_HIDE_MIGRATION`
