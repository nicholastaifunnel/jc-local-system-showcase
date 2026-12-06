# 1688 Order Collector Status Color Validation Report

## Git evidence

1. 开始 HEAD：`5b156de82295f4c842396d3da690f83b45b62359`
2. 完成 HEAD（实现提交）：`de10bf7`
3. 实现 Commit：`de10bf7 style: color-code collector order statuses`
4. 当前分支：`master`
5. Push：未执行
6. 用户已有 dirty / untracked 文件：全部保留，未暂存、未覆盖、未清理

## Actual status audit

7. 实际 1688 状态字段：`orders.normalized_status`
8. 原始来源字段：`orders.raw_status`
9. 实际 normalized 状态：
   - `WAITING_PAYMENT`
   - `WAITING_SHIPMENT`
   - `PARTIALLY_SHIPPED`
   - `READY_TO_COLLECT`
   - `COMPLETED`
   - `WAITING_REVIEW`
   - `CLOSED`
   - `REFUND_REVIEW`
   - `REFUND_COMPLETED`
   - `UNKNOWN`
10. 状态组件位置：`tools/1688-order-collector/src/ui.ts` 的 `collectorHtml()` 与 `renderOrders()`，桌面表格和移动卡片共用严格的 `orderStatusTone(normalized_status)` 视觉映射
11. 中文显示文字来源：既有 `normalizedLabels`
12. 原颜色来源：桌面和移动端的 1688 状态 Badge 原本固定使用 `.tone-neutral`
13. 共享 Badge：`.status-badge,.pill` 共用尺寸规则
14. 既有 success 视觉：`.tone-ready,.tone-complete` 的 `#8bd2aa` 文字与 `#153426` 背景
15. 收集状态组件：独立的 `collectionTone(status)`
16. Filter Tabs：独立的 `.filters button` / `.filters button.active` 样式与 `matches()` 逻辑，不与订单状态 Badge 共用 tone 映射

## New 1688 order status colors

| Normalized status | 显示文字 | Visual tone | 文字 | 背景 |
|---|---|---|---|---|
| `READY_TO_COLLECT` | 待收货 | `order-tone-receipt` | existing success `#8bd2aa` | existing success `#153426` |
| `WAITING_SHIPMENT` | 待发货 | `order-tone-shipment` | `#fbbf24` | `rgba(245,158,11,.16)` |
| `CLOSED` | 交易关闭 | `order-tone-closed` | `#f87171` | `rgba(239,68,68,.16)` |
| `WAITING_PAYMENT` | 待付款 | `order-tone-payment` | `#93c5fd` | `rgba(59,130,246,.12)` |
| `REFUND_REVIEW` | 退款需检查 | `order-tone-refund` | `#c084fc` | `rgba(168,85,247,.16)` |
| `UNKNOWN` | 状态未知 | `order-tone-neutral` | `#cbd5e1` | `rgba(100,116,139,.16)` |
| `PARTIALLY_SHIPPED` | 部分发货 | `order-tone-neutral` | `#cbd5e1` | `rgba(100,116,139,.16)` |
| `COMPLETED` | 交易完成 | `order-tone-neutral` | `#cbd5e1` | `rgba(100,116,139,.16)` |
| `WAITING_REVIEW` | 待评价 | `order-tone-neutral` | `#cbd5e1` | `rgba(100,116,139,.16)` |
| `REFUND_COMPLETED` | 退款完成 | `order-tone-neutral` | `#cbd5e1` | `rgba(100,116,139,.16)` |
| 未识别新值 | 保留后端原值 | `order-tone-neutral` fallback | `#cbd5e1` | `rgba(100,116,139,.16)` |

17. 待收货颜色：绿色，复用既有 success CSS variables
18. 待发货颜色：琥珀色
19. 交易关闭颜色：红色
20. 待付款颜色：低强调灰蓝色
21. 退款检查颜色：紫色
22. 未知颜色：中性灰色
23. 未识别状态 fallback：中性灰色，不猜测成功或失败含义，显示内容保持原值
24. `订单关闭`：现有 normalizer 会精确归一为 `CLOSED`，因此使用同一红色
25. `未发货`：代码中不存在该 raw-status alias，本任务没有凭空新增

## Scope preservation

26. 收集状态颜色：未改变。`COLLECTED_COMPLETE` / `LEGACY_IMPORTED` 仍为既有绿色，`COLLECTING` 仍为蓝色，`REVIEW_REQUIRED` 仍为黄色，`FAILED` 仍为既有红色，其他仍为既有中性色
27. 筛选按钮：样式、选中颜色、Hover、Border、大小与排列均未改变
28. 状态文字：未改变
29. Badge 尺寸：未改变，仍为 `min-height:24px; padding:3px 8px; border-radius:999px; font-size:12px; font-weight:650`
30. 表格布局：未改变，列宽、单元格 padding、行高来源和 `table-layout` 均保持原样
31. 后端 API：未修改
32. status normalizer：未修改
33. eligible 规则：未修改
34. 排序：未修改
35. 最近 7 天规则：未修改
36. 点击查看：桌面 Playwright 验证通过
37. PDF、图片、Retry、Review、系统订单编号、Google Sheets、Formal Export、Hotsnet：均未修改

## Automated validation

38. Collector lint：通过
39. Collector typecheck：通过
40. Collector Unit / UI component / status mapping：18 files，232 tests，通过
41. Collector Integration：6 files，94 tests，通过
42. Collector Playwright：15 tests，通过，使用临时 Collector DB 与 Fake 1688
43. Responsive：桌面与 `390×844` 通过；移动卡片复用相同 tone，未发生横向破版
44. Collector build：通过，提交后复验 build commit `de10bf7`
45. 根项目 lint：通过，0 errors；321 个既有 warnings，主要来自用户已有 `.playwright-cli` 跟踪资料
46. 根项目 typecheck：通过
47. 根项目 Unit：55 files，402 tests，通过
48. 根项目 Integration：41 files，236 tests，通过
49. 根项目 Next.js 16.2.10 production build：通过；12 个既有 Turbopack 宽文件追踪 warnings
50. `git diff --check`：通过
51. 自动测试访问真实 1688：否
52. 自动测试执行真实收集：否

## Read-only visual acceptance

53. 本地 Collector 使用现有正式订单列表只读启动，端口 `3858`
54. 真实待收货：`pill order-tone-receipt`，computed `rgb(139, 210, 170)` / `rgb(21, 52, 38)`，高度 `24px`
55. 同一行真实已完成：`pill tone-complete`，computed `rgb(139, 210, 170)` / `rgb(21, 52, 38)`，高度 `24px`
56. 真实交易关闭：`pill order-tone-closed`，computed `rgb(248, 113, 113)` / `rgba(239, 68, 68, 0.16)`，高度 `24px`
57. 当前真实列表没有待发货行，因此待发货由 Fake fixture 的桌面和 `390×844` computed-style 测试验收
58. 截图：已生成于未跟踪的 `.playwright-cli` 目录，仅用于本地验收，未暂存、未提交
59. 视觉验收后 Collector 与浏览器均已关闭，端口 `3858` 已释放
60. 真实收集：未执行
61. Retry：未执行
62. Reset：未执行

## Production database evidence

### 正式 JC DB

路径：`C:\jc-local-system\data\jc-local.db`

| 时点 | Size | mtime UTC | SHA256 | integrity_check | foreign_key_check | user_version | Orders | Products |
|---|---:|---|---|---|---|---:|---:|---:|
| 开始 | 4,710,400 | `2026-08-02T09:56:38.6485818Z` | `0641FA08F8B5FBD9BCE253299A8C67F0B50BFE1830479CDC447D4EFFA4F4BC4F` | `ok` | empty | 0 | 498 | 1,823 |
| 自动测试后 | 4,710,400 | `2026-08-02T09:56:38.6485818Z` | `0641FA08F8B5FBD9BCE253299A8C67F0B50BFE1830479CDC447D4EFFA4F4BC4F` | `ok` | empty | 0 | 498 | 1,823 |
| 实现提交与只读验收后 | 4,710,400 | `2026-08-02T09:56:38.6485818Z` | `0641FA08F8B5FBD9BCE253299A8C67F0B50BFE1830479CDC447D4EFFA4F4BC4F` | `ok` | empty | 0 | 498 | 1,823 |

### Collector 正式 DB

路径：`C:\jc-local-system\data\1688-order-collector\collector.db`

| 时点 | Size | mtime UTC | SHA256 | integrity_check | foreign_key_check | user_version | Orders | Allocations | Processed history | Active run |
|---|---:|---|---|---|---|---:|---:|---:|---:|---|
| 开始 | 2,207,744 | `2026-08-02T10:14:25.2228580Z` | `741DA9E65F6F009B9113D86E229609CA4E8824AB2ECAFBBAD94F6F8CB2D092B3` | `ok` | empty | 0 | 129 | 95 | 0 | none |
| 自动测试后 | 2,207,744 | `2026-08-02T10:14:25.2228580Z` | `741DA9E65F6F009B9113D86E229609CA4E8824AB2ECAFBBAD94F6F8CB2D092B3` | `ok` | empty | 0 | 129 | 95 | 0 | none |
| 实现提交与只读验收后 | 2,207,744 | `2026-08-02T10:14:25.2228580Z` | `741DA9E65F6F009B9113D86E229609CA4E8824AB2ECAFBBAD94F6F8CB2D092B3` | `ok` | empty | 0 | 129 | 95 | 0 | none |

两份正式数据库在开始、自动测试后、实现提交与只读验收后完全一致。

## Required final assertions

ONLY THE 1688 ORDER STATUS BADGE COLORS WERE CHANGED

ORDER STATUS TEXT IS UNCHANGED

ORDER STATUS VALUES ARE UNCHANGED

STATUS NORMALIZATION IS UNCHANGED

ELIGIBILITY RULES ARE UNCHANGED

FILTER RULES ARE UNCHANGED

SORTING RULES ARE UNCHANGED

RECENT SEVEN-DAY RULES ARE UNCHANGED

COLLECTION STATUS COLORS ARE UNCHANGED

FILTER TAB COLORS ARE UNCHANGED

BADGE SIZE IS UNCHANGED

TABLE LAYOUT IS UNCHANGED

WAITING_RECEIPT USES THE EXISTING SUCCESS GREEN

WAITING_SHIPMENT USES AMBER

CLOSED ORDERS USE RED

PENDING_PAYMENT USES MUTED BLUE-GRAY

REFUND_REVIEW USES PURPLE

UNKNOWN STATUS USES NEUTRAL GRAY

PDF RULES ARE UNCHANGED

IMAGE RULES ARE UNCHANGED

RETRY AND REVIEW RULES ARE UNCHANGED

SYSTEM ORDER NUMBERING IS UNCHANGED

JC LOCAL SYSTEM IS UNCHANGED

GOOGLE SHEETS IS UNCHANGED

FORMAL EXPORT IS UNCHANGED

HOTSNET IS UNCHANGED

PRODUCTION DATABASES WERE NOT MODIFIED

NO REAL COLLECTION

NO RETRY

NO RESET

USER DIRTY AND UNTRACKED FILES WERE PRESERVED

NOT PUSHED

## Final status

READY_FOR_USER_COLLECTOR_STATUS_COLOR_TEST
