# 整单拉入点货报告

## 业务目标

在海运页面以 PDF 原 Tracking 查找 1688 订单，将所选订单的全部当前有效商品一次性加入指定未完成海运批次及其既有实际 Tracking。该能力不修改 PDF 原 Tracking，也不替代点货页的逐项补货入口。

## 实现摘要

- Migration `010_manual_whole_order_pull.sql` 创建整单拉入审计记录和商品来源标记，并以 partial unique index 保证一个订单只有一条 active pull。
- 实际 Tracking 使用 `shipment_tracking_items.id`，PDF 原 Tracking 仅按现有 normalization 精确查找 `order_identifiers`。
- 服务端事务重新读取订单的全部有效商品，创建现有 `shipment_product_links` 与 `receiving_records`，不会写入编号或确认状态。
- 同一 shipment+product 保持唯一；部分已存在时整单拒绝，完整重复请求幂等返回。
- 无编号手动整单商品不阻止完成、不进入 Export；有当前批次编号而未确认的商品继续沿用既有 Gate。
- 支持安全撤销未处理 pull；已编号、已确认或已 Export 时拒绝撤销。
- 重新匹配和未匹配统计会保留并识别 active manual pull，不会重建重复商品行。

## UI 与验收

- `/shipments` Excel 上传卡片下新增“手动整单拉入点货”固定卡片；1440 及以上一行，1366 为两列两行。
- 使用 JcSelect、Input、Btn 和现有深蓝 Modal；订单只允许订单级选择。
- 1920 / 1600 / 1440 / 1366 布局由响应式网格和 E2E 页面回归覆盖。

## 验证

- `npm run lint`：PASS，原有 10 条 warning，无新增。
- `npm run typecheck`：PASS。
- `npm run test`：PASS，25 files / 169 tests。
- `npm run test:integration`：PASS，17 files / 79 tests。
- 手动整单拉入事务测试：PASS，覆盖全订单、幂等、空编号 Export 排除、完成规则与安全撤销。

正式数据已在 migration 前备份至 `data-backup-pre-manual-whole-order-pull-20260711-222508`。正式 active manual pull 数量为 0，未执行正式拉入或正式 Export，未 push。
