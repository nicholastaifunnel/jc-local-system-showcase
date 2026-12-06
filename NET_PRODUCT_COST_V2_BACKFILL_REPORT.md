# JC Local System Net Product Cost V2 正式回填报告

执行日期：2026-07-16（Asia/Kuala_Lumpur）  
最终数据库判定：`FORMAL_NET_COST_BACKFILL_PASS`

## 1. 正式授权与执行边界

用户正式授权原文：

> 允许执行正式商品净成本回填；  
> 允许覆盖现有 Product、Receiving 及 Bundle 相关运营成本；  
> 历史正式 Export 必须保持不变；  
> 全部验证通过后允许 commit；  
> 禁止 push。

起始 HEAD：`c17b3f580aad89df85ca41f97d5a78bc42969fba`（`fix: pin bulk actions and preserve list context`）。所有既有 dirty files 均保留；未执行 reset、checkout、clean、stash、Migration、Repair、DeepSeek 或 push。

## 2. 冻结公式

唯一公式：

`original_line_total_rmb / original_quantity / orders.exchange_rate_snapshot`

`exchange_rate_snapshot` 的方向为 CNY per MYR。历史订单没有使用当前 `app_settings` 汇率，也没有使用 `original_unit_price_rmb`、`received_quantity`、运费、实付金额或再次折扣。

重点订单 `5121694945153015620`：`55 / 20 / 1.60 = 1.71875 MYR`，持久化及显示精度为 `RM1.72`。

## 3. 执行前正式库与一致性备份

正式数据库：`C:\JC-Local-System\data\jc-local.db`

执行前证据：

- SHA-256：`d3bfd5f613e1ff1fe918761961d5e87d446afe39e897bc3e239cd0cbb1f005e8`
- mtime UTC：`2026-07-16T05:04:37.0353685Z`
- length：`2,183,168` bytes
- WAL：存在，`4,202,432` bytes
- SHM：存在，`32,768` bytes
- `localhost:3847` 当时没有监听服务，Apply 期间没有启动应用服务。

使用 SQLite Backup API 创建的最新一致性备份：

- 路径：`C:\JC-Local-System\backups\before_formal_net_cost_v2_20260716_174727.db`
- SHA-256：`6b888be079bfc3d35ff92f8a536185e57c6ede6d0282894ee10f29caaed8babf`
- mtime UTC：`2026-07-16T09:47:27.347Z`
- length：`2,289,664` bytes
- `PRAGMA integrity_check`：`ok`
- 与正式库的关键表计数、重点订单、Export 全行 hash 完全相同。

## 4. 正式 Dry-run 与 Apply

正式 Dry-run 打印的 `resolvedDatabasePath` 为 `C:\JC-Local-System\data\jc-local.db`，前后 SHA 不变。结果：

| 分类 | Dry-run | 正式 Apply |
|---|---:|---:|
| 基础 Product 更新 | 433 | 433 |
| Bundle Product 更新 | 17 | 17 |
| Receiving 同步 | 413 | 413 |
| Transformation snapshot 成本字段 | 48 | 48 |
| Product 无变化 | 587 | 587 |
| 无法计算 | 0 | 0 |

计算成本 Map 共 1,037 件商品；Transformation 25 条；Split 0 条。总旧成本为 `2753.639999999995`，总新成本为 `2571.0100000000057`，差额按两位小数为 `-RM182.63`。

最初一次正式 Apply 尝试因 Windows 路径大小写（`C:\JC...` / `C:\jc...`）被正式路径安全门在打开数据库前拒绝。确认正式库 SHA、mtime、length 和表计数完全未变后，路径比较改为 Windows 大小写不敏感；同时只读验证器增加明确的正式库只读确认参数。完整测试矩阵重新通过后，才执行唯一一次成功的正式 Apply。成功 Apply 使用单一 SQLite transaction；没有执行第二次正式 Apply。

实际写入范围仅为：

- `products.reference_unit_cost_myr`
- `receiving_records.reference_unit_cost_myr`
- `product_transformations.before_snapshot_json` / `after_snapshot_json` 内的 `referenceUnitCostMyr`

## 5. Apply 后数据库验证

- 正式 DB `PRAGMA integrity_check`：`ok`
- 基础 Import 商品：1,010；raw exact 73；按持久化精度匹配 937；mismatch 0；uncomputable 0。
- Bundle 商品：27；成本守恒 mismatch 0；无 cycle、缺失 source、孤儿关系或 legacy 成本恢复。
- Receiving：923；与当前 Product 成本 mismatch 0；orphan 0。
- Split：正式库及历史快照中需要处理的 Split 为 0。
- 去除允许成本字段后，Products、Receiving、Transformations、Undo snapshots、Orders、Shipment links 的前后 hash 全部相同。
- `received_quantity`、采购数量、商品编号、状态、确认时间、shipment/product 关系、transformation 身份与数量全部未变。

Apply 后最终 Dry-run：基础 Product 0、Bundle 0、Receiving 0、Snapshot 0；1,037 件 Product 全部计为 unchanged，证明幂等。没有执行第二次 Apply。

## 6. 重点订单硬性结果

| 对象 | 回填前 | 回填后 | 保持不变的资料 |
|---|---:|---:|---|
| Product 579 | RM3.62 | RM1.72 | order 204、PDF qty 20、current qty 20、名称/短名/active |
| Product 580 | RM3.62 | RM1.72 | order 204、PDF qty 20、current qty 20、名称/短名/active |
| Receiving 1681 | RM3.62 | RM1.72 | Shipment 3、received qty 20、A5937、confirmed、`2026-07-15 07:40:07` |
| Receiving 1682 | RM3.62 | RM1.72 | Shipment 3、received qty 20、A5938、confirmed、`2026-07-15 07:40:14` |

该 schema 没有独立 `completed` / `completed_at` Receiving 字段；Shipment workflow 和相关非成本字段 hash 均未变化。

## 7. 历史 Export 保护

| 证据 | Apply 前 | Apply 后 |
|---|---|---|
| export_runs 全行 SHA-256 | `eb82a6aed44594bb71d9fc16c0eaf353def18191d0bf265eb9f4cf71a7c6e282` | 相同 |
| export_items 全行 SHA-256 | `ffffc259d93bfae7f7be85c06683508f3085cdea262fdef36e554cb96214e6bc` | 相同 |
| ordered snapshot_json SHA-256 | `a154f40d3013d56901376b3230edf853992fd63f7e82a7ea744be3ac2706ee41` | 相同 |
| export_runs 行数 | 8 | 8 |
| export_items 行数 | 339 | 339 |

`changedExportRuns = 0`，`changedExportItems = 0`。run 7 和 8 中 Product 579、580 的 `unit_cost_myr` 均继续为 `RM3.62`，quantity 20，编号 A5937/A5938。

正式 Export 文件共 16 个（8 个 XLSX、8 个 ZIP）；其所有 mtime 均早于本轮 17:47 开始时间，最新为 `2026-07-16T06:32:01.9720826Z`，路径、数量、length 和 SHA-256 盘点后均未被本轮操作触碰。没有调用 Formal Export 路径、没有创建新 Export 文件，因此 `changedExportFiles = 0`。

## 8. 表计数和正式库结束证据

| 表 | 执行前 | 执行后 |
|---|---:|---:|
| orders | 332 | 332 |
| products | 1,052 | 1,052 |
| receiving_records | 923 | 923 |
| product_transformations | 25 | 25 |
| shipment_product_links | 923 | 923 |
| export_runs | 8 | 8 |
| export_items | 339 | 339 |
| lightweight_audit_logs | 3 | 3 |

执行后（重启服务前）证据：

- SHA-256：`5bf9b9759ba5b4484d630d7a8b7960bb4d49d3aa0a9c88002e2bfec52dd78e1d`
- mtime UTC：`2026-07-16T09:53:24.2422793Z`
- length：`2,289,664` bytes
- WAL：存在，0 bytes
- SHM：存在，`32,768` bytes

除允许的成本值和 Transformation 快照成本字段外，所有业务表计数、关系、状态和非成本字段均未变化。

## 9. 正式服务与只读页面验收

production build 以 `npx next start -p 3847` 重新启动，健康检查返回 `{"ok":true,"version":"1.0.0"}`，正式服务保留在 `localhost:3847`。

- 商品池（1366×768）：Product 579/580 各显示 MYR 1.72，数量 20、A5937/A5938；刷新后仍为 1.72；旧值 3.62 未出现；无横向溢出。
- 点货（1366×768）：Receiving 1681/1682 各显示 `参考成本：RM1.72`，采购/收到数量 20、A5937/A5938、confirmed 状态不变；“修改编号”入口仍在但未使用；下一建议编号 A6104；无横向溢出。
- Export Preview：只调用 `GET /api/export/preview?shipmentId=3`；eligible 187；Product 579/580 分别为 A5937/A5938、quantity 20、unitCostMyr 1.72。
- 浏览器网络审计：只有 GET；POST 0、PATCH 0、DELETE 0。没有保存、确认、编号/成本修改、Bundle、Split、Repair、重新匹配或 Formal Export。
- Preview 前后 export_runs 8、export_items 339，Export 全行 hash 不变；历史 run 7/8 仍为 RM3.62。

截图仅留在 `output/playwright/` 作为本地临时验收证据，不提交 Git。

## 10. 自动化验证

正式路径安全修正后重新执行完整矩阵：

- lint：PASS，0 errors（316 个既有 warnings）
- typecheck：PASS
- unit：31 files / 212 tests PASS
- integration：23 files / 108 tests PASS
- build：PASS（保留既有 Turbopack/NFT tracing warnings）
- verify：PASS
- `git diff --check`：PASS

## 11. 修改范围与提交

Implementation commit：`67e0f4245a7619b8df23dd514a332e638dda2f8a`（`fix: calculate product cost from net line amount`）。包含共享 helper、未来 Import 公式、Receiving 数量成本保护、manual_cost_edit 审计、一次性 backfill/只读验证脚本及直接测试，共 11 个文件。

Report commit：本文件所属 `docs: record net product cost backfill` commit；准确 hash 在提交生成后由最终交付记录（Git commit 无法在自身内容中预先包含其最终 hash）。

必要验证文档：`NET_PRODUCT_COST_V2_AUTOMATED_GATES_REPORT.md`、`NET_PRODUCT_COST_V2_ISOLATED_UI_REPORT.md`、本报告。

没有提交数据库、WAL、SHM、备份、隔离数据库、完整成本 CSV、Playwright trace、截图或其他既有 dirty files。没有修改 PDF Parser、Shipment matching、PDF Repair、Bundle 身份/数量规则、Export 格式/历史写入逻辑、商品编号、点货确认、Receiving 数量或 migrations。

未 push。
