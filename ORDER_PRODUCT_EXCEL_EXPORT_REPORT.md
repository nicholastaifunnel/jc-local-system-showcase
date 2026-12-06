# Order Product Excel Export Validation Report

## 1. 起始 HEAD

`f3cbb992174d144c4d42171591f73e04b2311179` — `fix: add restock image preview`。起始 HEAD 与任务指定值一致。

## 2. 最终 HEAD

报告撰写时的 implementation HEAD 为 `57714fce5ce2058ffc777e23efe1f78dd38fbb0b`。本报告会以独立 docs commit 提交。

## 3. Source of Truth 审核

已审阅现有导出页面、API、`lib/export.ts`、orders/products schema、Product/Tracking 关系、Transformation 结构以及现有 XLSX 依赖。新功能不调用、修改或导入 `getExportPreview()`、`runExport()` 或 `lib/export.ts`。

## 4. 下单日期字段

权威字段为 `orders.ordered_at`，来自订单 PDF 的真实下单日期；未使用 `created_at`、导入时间、文件上传时间或 Shipment 时间。

## 5. 日期 timezone 语义

正式库中的当前订单日期均为 `YYYY-MM-DD` date-only 值，直接精确比较。服务也对带明确时区的 timestamp 按来源 +08:00 业务日期转换；不会经浏览器 UTC 转换。

## 6. 订单筛选 API

新增只读 `GET /api/export/order-products/orders?orderDate=YYYY-MM-DD`。缺日期或无效日期返回 400，绝不退化为返回全部订单；查询参数使用绑定参数。

## 7. 初始不加载全部订单

产品资料 Excel tab 初始显示“请选择下单日期以查看订单”，不请求订单列表、不预填今天、不恢复选择。URL 给定 `mode=product-excel&orderDate=...` 时才加载该精确日期结果。

## 8. Order checkbox selection

订单列表按一订单一行显示；每行可单选/取消。日期变化或重新查询会清空选择；下载成功后也清空选择，失败时保留选择。

## 9. 选择当前筛选结果

“选择当前筛选结果”只使用当前日期 API 的可见订单 ID；sticky action bar 显示“已选择 N 个订单”，可取消所有选择。

## 10. Excel 商品行粒度

选择按 Order，生成按原始 Product：每个原始采购商品一行，不合并同一订单的多个商品。稳定排序为日期、order ID、PDF 商品行序号、Product ID。

## 11. 原始采购 Product 边界

读取 `products` 的 `pdf_item_index` 原始订单行；不会从 Receiving 或当前 active shape 读取。原始根商品即使后来被 Bundle/Split 隐藏仍保留。

## 12. Transformation output 排除

排除 `bundle`、`split_child`、`manual_receiving` 以及 `product_splits.child_product_id` 所代表的 transformation output；不依名称、创建时间或猜测判断。

## 13. Tracking 来源与 multiple Tracking 规则

优先读取不可变 `product_source_logistics` 产品级事实，按 section/id 稳定排序、去重后以换行放入同一单元格。只有产品级事实缺失且该订单存在唯一 `order_identifiers` Tracking 事实时才回退；不使用 Shipment Matching、Receiving 或当前 Shipment 推断。

## 14. 短名来源

只读取 `products.short_name`。缺失时保持空白，不回退原始名称，不调用 DeepSeek，不生成短名。

## 15. 数量来源

只读取 `products.original_quantity`，写入为 number 单元格，格式 `0`；不读取 received、Shipment、Restock、Bundle、Split 或 Export 数量。

## 16. 本钱来源

只读取当前 `products.reference_unit_cost_myr`，写入为 number 单元格，格式 `RM 0.00`；不重算公式，也不读取历史 Export snapshot、运费或旧 RM3.62。

## 17. Workbook 格式

服务端内存生成真正的 `.xlsx`，工作表唯一且名为“产品资料”。列依次为：下单日期、订单单号、包裹 Tracking、直播短名、数量、本钱/件（RM）。首行冻结、`A1:F1` 自动筛选、深色 header、合理列宽，Tracking/短名换行；无公式、无隐藏工作表、无内部 ID。

## 18. 订单号／Tracking 文本保护

订单号和 Tracking 均以文本格式写入，保留长号码与前导零。实际隔离下载中订单号 `5123687184134015620` 与两条 Tracking 完整保留。

## 19. 公式注入保护

订单号、Tracking 与短名以 `=`, `+`, `-`, `@` 开头时会加安全文本前缀；服务端不信任客户端 Product、Tracking、数量或成本。

## 20. Selected-only 服务端验证

`POST /api/export/order-products/excel` 只接受 `orderDate` 和去重后的正整数 IDs（最多 500）。它重新验证日期、存在性、归属该日期、每单有原始采购商品，并完全从数据库重新查询输出内容。

## 21. PDF／Formal Export 隔离

PDF 面板代码和行为保持原样，仅被 tab 包裹；`getExportPreview()`、`runExport()`、`lib/export.ts`、PDF 按钮、Shipment 筛选、历史 Export 页面均未修改。Excel 逻辑位于独立的 `lib/order-product-excel.ts` 及独立 API。

## 22. export_runs/items 不变

隔离下载前后 `export_runs=8`、`export_items=339`，两表全行 hash 分别保持 `eb82a6aed44594bb71d9fc16c0eaf353def18191d0bf265eb9f4cf71a7c6e282` 与 `ffffc259d93bfae7f7be85c06683508f3085cdea262fdef36e554cb96214e6bc`。没有创建 Export artifact、run、item、snapshot 或 audit log。

## 23. Historical Export 不变

历史 snapshot hash 前后均为 `4bc3bbe1e274f216ed141a8cd57494a56e558e9699413ebbd29f678af672dc69`；历史 export rows、成本与 snapshot 未改变。

## 24. Unit 结果

`npm run test`：33 files、224 tests 全部通过。新增单元测试覆盖日期/时区、选择校验、原始商品识别、Tracking 去重、公式注入、文件名与排序。

## 25. Integration 结果

`npm run test:integration`：26 files、134 tests 全部通过。新增集成测试验证精确日期、selected-only、XLSX 类型/内容、历史 Export hash 与业务表无变化。

## 26. Build／Verify

`npm run lint`、`npm run typecheck`、`npm run build`、`npm run verify`、`git diff --check` 全部以 exit 0 通过。生产构建成功；Turbopack 仅保留既有动态文件追踪 warnings。全仓 lint 同时报告既存 trace 产物 warnings，新增任务文件单独 lint 为零问题。

## 27. Playwright 结果

定向 `tests/e2e/order-product-excel.spec.ts` 通过（1/1）。隔离库真实浏览器验收（1366×768）确认：初始不取全量订单；2026-07-10 显示 4 个订单；单选、全选、取消、日期切换清选择、hard refresh 保留 mode/date 并清选择均通过；下载 `.xlsx` 成功、选中订单仅输出 4 个商品行；无横向溢出、console 0 error。网络只出现读取请求与一次 `POST /api/export/order-products/excel`；无 Formal Export POST、PATCH、DELETE、Matching 或其他业务写入。

实际下载订单 `5123687184134015620` 的 4 行产品均使用产品级事实 Tracking `YT7632257009660\nLP00830677585684`、原始数量 `50`、当前成本 `RM 0.41`。解析确认：Sheet `产品资料`、冻结首行、自动筛选、数值数量/成本、无公式、无隐藏表。

## 28. 正式数据库不变

所有下载/浏览器测试使用 SQLite backup API 创建的一致性隔离库：`C:\jc-local-system\tmp\order-product-excel-isolated-20260717T011124\jc-local.db`，`integrity_check=ok`。未停止或重启正式 `localhost:3847`，未对正式库执行下载测试或写入。

正式库开始/结束完全一致：SHA-256 `da08487463ef79dceedbc69435f44741dfae81a6b92f133fe90cd70b19c92089`；mtime `2026-07-16T15:45:30.253Z`；length `2,326,528`；migration `16`；orders/products/receiving/transformations/shipment links/export runs/export items = `332/1052/923/25/923/8/339`；restock pending/refunded/transferred = `10/0/0`；manual hidden = `13`。orders/products/receiving/export runs/export items/snapshot hashes 也逐项一致。

## 29. Commit hashes

Implementation commit：`57714fce5ce2058ffc777e23efe1f78dd38fbb0b` — `feat: add selected order product excel export`。

本报告随后以 `docs: record order product excel export validation` 单独提交；该 commit hash 因自引用性质在最终 Git log 与交付汇报中记录。

## 30. 未 push

项目没有 remote；未执行 push。

## 最终判定

ORDER DATE FILTER PASS

ORDER CHECKBOX SELECTION PASS

SELECTED ORDERS ONLY PASS

PRODUCT EXCEL CONTENT PASS

TRACKING SOURCE OF TRUTH PASS

QUANTITY COST RULES PASS

PDF EXPORT RULES UNCHANGED PASS

HISTORICAL EXPORT IMMUTABLE PASS

FORMAL DATABASE UNCHANGED PASS
