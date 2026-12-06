# PDF Tracking 订单查找调查与修复报告

## 1. 问题复现

- 基线：`a5c3e3d`。
- 目标海运批次：`60978115｜第一批`（shipment_id 2）。
- 输入 PDF 原 Tracking：`YT7625124332934`。
- 修复前返回订单 11（1款）和订单 12（5款）；订单 11 的 1款已在当前批次，却被错误显示为“部分商品已进入”。
- 本报告不记录商品名称、客户、电话、地址或图片等私人资料。

## 2. 查找订单完整调用链

`/shipments` → `ManualWholeOrderPullCard.findOrders()` → `GET /api/orders/by-pdf-tracking` → `normalizeTracking()` → `findOrdersByPdfTracking()` → 当前有效商品锚定订单 → 读取订单全部当前有效商品 → 当前 shipment 有效 link + 可见 receiving 计数 → Modal DTO → Modal 状态文字和 checkbox。

## 3. 正式数据库只读事实

- 所有调查 SQL 均通过 `better-sqlite3` 的 `readonly: true` 连接执行，仅使用 SELECT。
- schema migration 最新版本为 `010_manual_whole_order_pull.sql`，应用时间 `2026-07-11 14:29:30`。
- 两份不同 SHA-256、不同 import source 的正式 PDF 都在文字层明确写有完整运单 `YT7625124332934`：
  - order 11，来源 `订单 - Copy (12)`，1款当前有效商品，product_id 26。
  - order 12，来源 `订单 - Copy (11)`，5款当前有效商品，product_id 27、28、29、30、31。
- 六款商品均为 `active=1`、`source_type=import`、`parent_product_id IS NULL`；不是失效父商品、回滚子商品或重复历史副本。
- schema 没有独立 deleted/archived 字段；商品池与海运匹配共同采用 `active=1 AND source_type!='split_parent'` 作为当前有效商品口径。

## 4. 五款商品对应的真实 order ID

用户指出的五款商品是 product_id 27–31，全部属于 order_id 12（订单号 `5118855877435060812`），均已在商品池中。

但正式源资料还证明 product_id 26 也完整匹配同一 Tracking，属于 order_id 11。因此正式数据的完整精确匹配总数是 6，不是 5。

## 5. 一款订单出现的确切原因

order_id 11 不是由 substring、LIKE、文件名、同文件夹、同 import batch、fallback 或错误 JOIN 带入。其独立源 PDF 和正式 `order_identifiers` 记录都保存了完全相等的 `tracking_no=YT7625124332934`，product_id 26 又是当前有效商品，所以它是合法的共享 Tracking 命中。

## 6. 查询错误与历史数据结论

- 查询代码缺陷：旧 SQL 从 `order_identifiers` 直接反向取得订单，没有先要求当前有效商品锚定；这会让只有失效商品的历史订单进入结果。
- 状态代码缺陷：旧逻辑只判断 `linked > 0`，没有比较 existing 与 total，导致 `1/1` 被错误归为 partial。
- 目标 order 11 并非解析器误挂或库内孤立脏值；源 PDF 本身确实含目标 Tracking。若业务上仍认为它“不相关”，需另行确认 1688 源资料业务含义或批准正式 Tracking repair，本任务未改正式数据。

## 7. Tracking normalization

统一复用 `normalizeTracking()`：NFKC、trim、删除内部空白、ASCII 字母转大写，并保留前导零、连字符和下划线。查询只使用 `oi.type='tracking_no' AND oi.normalized_value=?`，不使用 substring、includes、前后缀或 SQL LIKE。

## 8. 修复后的精确匹配与订单锚定

1. 从 `products` 出发。
2. 连接同订单的 `tracking_no` 标识并做规范化完整相等。
3. 限定当前有效商品：`active=1 AND source_type!='split_parent'`。
4. 取得 distinct `order_id`。
5. 再读取这些订单的全部当前有效商品用于预览与整单服务端验证。

整单拉入 API 的服务端归属验证复用同一锚定函数；“一个订单只能有一个 active pull”和同批商品唯一规则未改变。

## 9. 当前有效商品 Source of Truth

订单卡片 `productCount`、`totalActiveProductCount`、数量汇总和状态判断都来自同一个 `getActiveProducts()` 集合。无图片、无短名不影响计数；失效商品和 `split_parent` 被排除。

## 10. 当前 shipment membership 与数学状态

existing 只统计目标 `shipment_id` 中同时存在：

- `shipment_product_links` 的当前 product identity；
- 同 shipment、同 product、`is_hidden=0` 的 receiving record。

因此其他 shipment、孤儿 receiving、隐藏/移除关系不计入。计数钳制在 `0..total`，并计算 `missing=total-existing`：

- `0/Y`：available；
- `0<X<Y`：partial，显示“当前批次已有 X / Y款商品”；
- `Y/Y` 且 `Y>0`：all_present；
- `Y=0`：empty_invalid。

一款订单只可能 `0/1 available` 或 `1/1 all_present`，不可能 partial。

## 11. 目标资料修复后结果

- order 11：`1/1`，`all_present`，不可选；product_id 26 通过 matched_identifier_id 31 进入 shipment 2，存在可见 receiving 25、商品编号 5553、状态 confirmed。点货页面的数据源可找到该商品。
- order 12：`0/5`，`available`，可选；product_id 27–31 均在商品池，当前 shipment 无 link/receiving。
- 正确结果仍包含两个订单，因为两个源 PDF 合法共享完全相同 Tracking。没有硬编码排除订单或 Tracking。

## 12. UI 与视觉回归

未调整 Modal 的背景、宽度、标题、卡片、checkbox、按钮、字体或间距，只替换状态数据和文字。去敏数据的 1920、1600、1440、1366 自动化验收均确认：Modal 在 viewport 内、无横向溢出、`1/1` 显示 all_present、`0/5` 显示 available、checkbox enabled/disabled 正确。

去敏截图：`output/playwright/pdf-tracking-modal-{1920,1600,1440,1366}.png`（截图不纳入 Git 提交）。

## 13. 自动化测试

- `npm run lint`：PASS，退出码 0；仅原有 10 条 warning，无新增 warning。
- `npm run typecheck`：PASS。
- `npm run test`：25 files / 169 tests PASS。
- `npm run test:integration`：17 files / 82 tests PASS。
- `npm run test:e2e`：退出码 0；39 PASS / 4 条既有条件跳过。首次完整运行有一个任务外海运选项加载超时，单测复跑通过，完整套件复跑通过。
- `npm run build`：PASS。
- `npm run verify`：PASS，退出码 0。

覆盖完整匹配、大小写/空白规范化、前缀/后缀/子串不匹配、同 PDF/同批次不扩散、失效商品不锚定、合法共享 Tracking、多种 existing/total 状态、其他 shipment、孤儿与隐藏 receiving、服务端归属验证和既有导出/完成规则。

## 14. 人工只读验收与正式资料保护

- 对正式只读 GET 查询，返回 order 11=`1/1 all_present`、order 12=`0/5 available`；未调用 POST 整单拉入。
- 目标两个订单的 manual pull 记录数为 0。
- 全库 active manual pull 在本任务首次调查时已为 1：它是另一订单于 `2026-07-12 00:49:25` 建立的既存记录，本任务未创建、修改或删除。故“全库仍为0”无法据实判定 PASS。
- 正式 active 商品 179款的 `live_name_suffix` 非空数仍为 0。
- 未执行正式 Export；`export_runs` 最新时间仍为 `2026-07-10 13:31:29`。
- 未修改正式商品、Tracking、order、shipment、receiving、商品编号、PDF 或图片；未调用 DeepSeek。

## 15. 修改文件

- `lib/manual-whole-order-pull.ts`
- `components/ManualWholeOrderPullCard.tsx`
- `tests/integration/manual-whole-order-pull.test.ts`
- `tests/e2e/manual-whole-order-pull.spec.ts`
- `PDF_TRACKING_ORDER_LOOKUP_REPORT.md`

## 16. Git

- Commit：本报告与修复将以 `fix: make PDF tracking order lookup exact` 提交；最终 hash 由 Git 在提交后生成，见最终回复。
- 未 push。

## 17. 最终判定

- EXACT PDF TRACKING MATCH：PASS
- UNRELATED ORDER EXCLUDED：不适用／用户前提与正式源 PDF 冲突；禁止伪造 PASS
- ORDER ANCHORING：PASS
- ACTIVE PRODUCT COUNT：PASS（正式精确总数为6，五款目标订单为 order_id 12）
- SINGLE PRODUCT STATUS INVARIANT：PASS
- CURRENT SHIPMENT MEMBERSHIP：PASS
- TARGET TRACKING FIVE PRODUCTS：FAIL（正式源 PDF 证明为1+5共6款；未获准修正式数据）
- MANUAL PULL REGRESSION：PASS（目标订单 pull=0；全库已有另一条 active pull）
- SHIPMENT MODAL VISUAL REGRESSION：PASS
- FULL FUNCTION REGRESSION：PASS
