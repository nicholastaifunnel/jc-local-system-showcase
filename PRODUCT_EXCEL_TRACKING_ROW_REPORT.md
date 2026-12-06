# 产品资料 Excel Tracking 行与边框验收报告

## 范围与版本

- 起始 HEAD：`65928fd97106116eb65c368faaaa5490f79cedfd` (`docs: record grouped product excel validation`)。
- 最终实现 HEAD：`b21e5154b10532e5d69fc7c4f40b8cfababc4620` (`fix: align tracking rows in product excel`)。
- 报告提交：本报告以 `docs: record product excel row validation` 提交；未推送。
- 修改文件：`lib/order-product-excel.ts`、`tests/unit/order-product-excel.test.ts`、`tests/integration/order-product-excel.test.ts`、`tests/e2e/order-product-excel.spec.ts`，以及本报告。
- 未修改页面、API payload、PDF Preview、Formal Export、数据库 schema、依赖或 lockfile。

## 已实现的 XLSX 布局

1. 工作簿仍只有 `产品资料` 工作表，仍为 A:F 六列：下单日期、订单单号、包裹 Tracking、直播短名、数量、本钱/件（RM）。
2. 日期仍仅写在整份工作簿的第一条数据行；每个订单编号仍仅写在该订单第一行，订单号继续以文本格式及加粗显示。
3. Tracking 事实来源与稳定去重逻辑保持不变：`product_source_logistics` 与 `order_identifiers` 的真实 Tracking；未使用 Matching、Receiving、当前 Shipment 或推测关系。
4. 每个 Tracking 现在独占一个 C 列 cell 和一行，不再以换行、逗号、斜线、富文本或合并单元格组合。
5. 每个订单输出行数为 `max(products.length, trackingNumbers.length)`：Tracking-only 行的 D:F 为空；Product-only 行的 C 为空。产品、数量和成本均不会因 Tracking 数量增加而复制。
6. D 列宽度为 48；Tracking 与产品名称均为左对齐、垂直居中、单行（`wrapText: false`），数据行固定高度 24；未使用 shrink-to-fit。
7. 表头和所有数据行（包括空白 cell）的 A:F 都有 top/left/right/bottom 完整可见细边框：`thin FF64748B`。每个订单最后一行 A:F 均为完整 `medium FF475569` 底边。
8. 保持首行冻结、无 AutoFilter、无公式、无合并 cell、无 hidden rows、无 outline/group、无 hidden sheet、无额外汇总或空白分隔行。此结构不依赖 Excel outline 或 merged cells，可直接导入 Google Sheets。

## 自动化验证

- Unit：`npm run test` 通过（221/221）。覆盖 1/1、1/2、1/3、4/2、2/4、4/0 的 Product/Tracking 行数，以及 Tracking-only、不重复产品/数量/成本、日期与订单号规则。
- Integration：`npm run test:integration` 通过（131/131）。验证真实 Tracking 事实、selected-only、转换输出排除、Product 579/580 的 RM1.72、历史 Export/快照无变化、完整网格及订单末行粗线。
- 质量 Gate：`npm run lint`（0 errors）、`npm run typecheck`、`npm run build`、`npm run verify`、`git diff --check` 全部通过。lint 仅有既有测试产物相关 warnings。
- 定向 Playwright：`npx playwright test tests/e2e/order-product-excel.spec.ts --project=chromium --reporter=list` 通过（1 passed）。

## 隔离下载验收

- 使用 SQLite Backup API 一致性副本：`C:\jc-local-system\tmp\tracking-row-excel-isolated-20260717T073519\jc-local.db`；副本 SHA-256 为 `37f33ae1284af331161a9a03f8d71738c46fb0b848ec788e1373ad68bf2cb2a6`，`integrity_check = ok`。
- 隔离服务仅监听 `127.0.0.1:3854`，未停止、替换或重启正式 `localhost:3847`；验收结束后已停止隔离服务。
- 1366×768 页面验收选择两个实际订单 `5123687184134015620`（4 个 Product / 2 个 Tracking）和 `5123754253433006438`（3 个 Product / 2 个 Tracking）。下载得到 7 条数据行：前单 4 行、后单 3 行。
- 第一单 C2/C3 分别为 `YT7632257009660`、`LP00830677585684`，C4/C5 为空且仍显示两个未重复 Product；第二单 C6/C7 分别为 `YT7632389051388`、`LP00829330863477`，C8 为空且仍显示未重复 Product。每个 Tracking cell 无换行。
- ExcelJS 重读确认：单一工作表、首行冻结、无 AutoFilter/merge/hidden/outline，D 列宽 48；数据行高度均为 24；A:F 的每个普通 cell 是完整细网格；第 5、8 行的 A:F 全部为 medium 底边。
- 浏览器网络仅有页面及订单查询 GET，和一次受控 `POST /api/export/order-products/excel` 下载；没有 Formal Export POST、Matching、PDF 导出或其他业务写入请求。控制台错误为 0；PDF tab 和 selected-only 页面流程正常。

## 正式数据库只读保护

- 正式库：`C:\jc-local-system\data\jc-local.db`。
- 开始与结束均为：SHA-256 `da08487463ef79dceedbc69435f44741dfae81a6b92f133fe90cd70b19c92089`；mtime `2026-07-16T15:45:30.253Z`；长度 `2326528`；migration `16`；`integrity_check = ok`。
- 开始与结束表计数一致：orders 332、products 1052、receiving_records 923、product_transformations 25、shipment_product_links 923、export_runs 9、export_items 526。
- 开始与结束内容哈希一致：orders `95310e31a83cb557e0f9d86cc71c44132ce09082f8838a1be2a126444b2ca981`；products `d5c8ee2ed6c2bc175c4f8d3d253acf8a33e29f2c44aca098fb9d44379e937923`；receiving `2641222ed23571a035a1d9f7b35c8844c02231ac35c7481bbb6e5122fc4c5673`；export_runs `6b25aad946c66bf2e97dfbd3941d924e60df7b7f1ab8be9b58c6fd347d30d92c`；export_items `59107dfc4433ed2b7722b390d1755aeda25c56c45ae1b9d1465ab7b404c1f696`；snapshot_json `a27fc989f5e2321d9dabe1fb30105e00bcd855dbdc0e01aecc577ac19a19f05e`。
- 当前库并不存在 restock 或 receiving-manual-hidden 对应表；开始和结束均为同一 schema，因此这些状态为 N/A（未新增、删除或修改任何表）。
- 未对正式库执行 Excel 下载、业务写入、Formal Export 或服务重启；历史 Export、export_runs、export_items 与 snapshot_json 均保持不变。

## 最终判定

TRACKING ONE ROW PER NUMBER PASS

PRODUCT ROWS NOT DUPLICATED PASS

COMPLETE CELL BORDERS PASS

ORDER END THICK BORDER PASS

PRODUCT NAME SINGLE LINE PASS

DATE ORDER LAYOUT UNCHANGED PASS

GOOGLE SHEETS COMPATIBLE PASS

SELECTED ORDERS ONLY PASS

QUANTITY COST RULES UNCHANGED PASS

PDF EXPORT RULES UNCHANGED PASS

HISTORICAL EXPORT IMMUTABLE PASS

FORMAL DATABASE UNCHANGED PASS
