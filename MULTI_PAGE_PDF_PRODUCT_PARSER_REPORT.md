# 多页 1688 PDF 商品续表解析修复报告

## 1. 问题复现

- 基线：`cf1b15f3891fec71d38d3f2aac0b007ea1386d09`。
- 目标资料：`订单 - Copy (80)`，正式文档 id 69。
- 正式 DB 修改前及最终均为：1订单、7款商品、商品行数量780。
- 旧 parser dry-run：1订单、7款、780，并产生 `declared_total_quantity_mismatch:880:780`。
- 正确 PDF 事实：1订单、8款、商品行数量880、PDF 声明总量880。

## 2. Copy (80) 真实 PDF 结构

使用正式 PDF 的现有文字层逐页读取，没有 OCR。`pdf-parse` 返回 `pages.length=2`，两页文本均进入 parser。

| 页 | 序号 | 货号 | 数量 | 简化名称 |
|---|---:|---|---:|---|
| 1 | 1 | yxmg-05 | 100 | 熊猫滚珠迷宫 |
| 1 | 2 | xkslopdyx | 120 | 拼豆材料包 |
| 1 | 3 | 623khw | 120 | 凤仙花种植礼品 |
| 1 | 4 | xmxpz-sj02 | 120 | 熊猫盆栽摆件 |
| 1 | 5 | 24rcypdtz-sjyh | 100 | 盒装拼豆套装 |
| 1 | 6 | mnhdxpz | 120 | 种植盲盒盆栽 |
| 1 | 7 | xwcq-sj | 100 | 烟斗吹球玩具 |
| 2 | 8 | mnfzpt-sj | 100 | 迷你小房子拼图 |

- 第1页：序号1–7，共7款，数量780。
- 第2页：没有订单头，只有重复表头、序号8、订单合计和页脚；共1款，数量100。
- 合并：序号1–8各一次，共8款，数量880。
- 第8行真实字段：SKU `mnfzpt-sj`、数量100、单价0.14、调整 `+0.01`、金额14.01，名称和规格均跨行。

## 3. 修改前 parser 调用链

PDF上传或重读 → `importSubfolderAsync()` / `recheckSourceDocument()` → `parsePdfBuffer()` → `extractPdfText()` → `parsePdfDocument()` → 按 distinct 订单号分段 → `parseOrderPdfFactsFromText()` → buyer-preview 商品表头检测 → logistics/table section → row block 收集 → quantity/price tail 提取 → 名称/规格拆分 → 商品行校验 → `factsToOrder()` 分配 `pdfItemIndex` → 预览、导入或 repair plan。

调查结果：

- PDF文字提取完整包含第2页，未使用 `pages[0]`。
- 订单 block 没有在第一页 URL/页脚截止；第2页文本仍属于同一个 active order。
- parser 检出两个商品表头，第二个表头不会终止文档。
- 第2页无需重复订单号或物流头即可形成 continuation section。
- 重复表头、打印时间、URL、页码、合计和买家留言都有噪音/边界处理。
- 第2页序号8已被正确收集为 row block，但金额 tail 提取失败。

## 4. 确切根因

第8行的调整字段是正号：

```text
100 0.14 元/个 +0.01 14.01
```

旧 standalone/embedded tail 正则只接受 `-?`，即无符号或负数，不接受 `+0.01`。因此：

1. 第二页表头被识别；
2. 序号8、SKU、跨行名称和规格都进入同一 block；
3. `extractTailFromRowBlock()` 返回 null；
4. row 被丢弃；
5. 最终只剩第一页7款/780。

根因不是 page[0]、缺少订单头、重复表头、提前 footer、row regex 不能跨页或只扫描第一个 table，而是续表唯一行使用了旧 tail grammar 未支持的显式正号。

## 5. 修复后的跨页算法

- 金额 tail 的 standalone 和 embedded 模式都改为接受 `[+-]?`，真实解析 `+0.01`，没有从880与780差额虚构商品。
- 保留现有 continuation 模型：检测所有表头，每个表头开启 table section；页面 artifact 被跳过；下一表头开启续表；全局合计/买家留言结束商品表。
- 第2页即使没有订单头或物流信息，仍由同一订单分段包含并解析。
- 重复表头只作为 section 边界，不会成为商品或终止 active order。
- 打印时间、URL、`1/2`、`2/2` 页码被 page artifact 规则忽略。
- 商品行保留 parser-only `sourceRowIndex`，跨页按 `sequence + sku + normalized specification` 去重；不单独以 SKU 去重。
- parser 版本提升为 `deterministic-parser-v5`，便于 recheck/repair 审计。

## 6. 总量交叉验证保持

商品行仍是唯一数量事实来源。`货品总量` 只参与校验：

- 修复前：真实解析780 vs 声明880 → mismatch warning，不产生写入补差额。
- 修复后：真实读取第8行后，行数量合计880 = 声明880 → 完整。

没有修改前7款数量，没有把差额分给任意商品，没有创建 unknown 商品。

## 7. Copy (80) 正式只读 dry-run

```json
{
  "orderCount": 1,
  "productCount": 8,
  "quantitySum": 880,
  "declaredQuantityTotal": 880,
  "sequenceNumbers": [1, 2, 3, 4, 5, 6, 7, 8],
  "pageCounts": [
    { "page": 1, "productCount": 7, "quantitySum": 780 },
    { "page": 2, "productCount": 1, "quantitySum": 100 }
  ],
  "completeness": "complete"
}
```

`recheckSourceDocument(69, readonlyDb)` 结果：

- parsed orders 1 / parsed products 8；
- DB orders 1 / DB products 7；
- missing products 1；
- repairability `pdf_reparse_repairable`；
- blocked reasons 0；
- warnings 0。

因此用户后续自行执行正式“重新读取/修复导入”时，repair plan 会新增真实第8款；本任务没有执行该写入。

## 8. 旧 Copy 与自动化回归

正式 PDF 只读回归：

| Copy | 订单 | 商品 | 数量 | Warning |
|---|---:|---:|---:|---|
| 23 | 1 | 1 | 15 | 0 |
| 25 | 1 | 18 | 228 | 0 |
| 27 | 1 | 5 | 23 | 0 |
| 29 | 1 | 8 | 260 | 0 |
| 31 | 1 | 5 | 720 | 0 |
| 33 | 1 | 1 | 150 | 0 |
| 80 | 1 | 8 | 880 | 0 |

新增 synthetic multi-page fixture 覆盖：单页7款、第二页无订单头、重复表头、页眉页脚、URL页码、跨行名称/规格、正号调整、第8行字段、数量880、声明总量、序号1–8唯一、页边界重复行去重、合计/留言不成为商品。

完整验证：

- `npm run lint`：PASS，0 error，仅原有10 warning。
- `npm run typecheck`：PASS。
- `npm run test`：26 files / 177 tests PASS。
- `npm run test:integration`：18 files / 84 tests PASS。
- `npm run test:e2e`：隔离数据全套退出码0，43 passed / 1个既有条件跳过。
- `npm run build`：PASS。
- `npm run verify`：PASS，退出码0。

## 9. 视觉回归

本任务没有修改 UI、CSS、布局、颜色、字体、按钮或 Modal。既有 E2E 在1920、1600、1440、1366覆盖商品池、海运/手动整单拉入和点货布局，最终完整套件通过。

## 10. 正式资料保护

- 正式 Copy (80) DB 最终仍为7款/780；未执行正式重读或 repair。
- 未新增正式第8款，未修改正式7款数量、价格、图片或短名。
- 未执行正式海运重新匹配、点货、确认或 Export。
- 正式 `export_runs` 最新记录未因本任务变化。
- 首次按要求运行 E2E 时，既有商品池测试因正式首行短名为空而临时写入“ E2E”且无法自行恢复；该副作用已立即按运行前已观测值精确回滚为空短名、pending、revision 0及原更新时间。最终 E2E 改在隔离 DB 副本运行并删除临时副本，正式库没有残留变更。
- 未调用 DeepSeek。
- 未提交 PDF、数据库、图片、Export、截图、备份或私人资料。

## 11. 修改文件

- `lib/pdf-parser-core.ts`
- `lib/import-parser-version.ts`
- `tests/fixtures/multi-page-buyer-preview-text.ts`
- `tests/unit/multi-page-pdf-parser.test.ts`
- `MULTI_PAGE_PDF_PRODUCT_PARSER_REPORT.md`

## 12. Git

- Commit：本报告提交后由 Git 生成，最终 hash 见最终回复。
- 未 push；项目没有 remote。

## 13. 最终判定

- MULTI PAGE ORDER DETECTION：PASS
- CONTINUATION TABLE PARSING：PASS
- SECOND PAGE PRODUCT ROW：PASS
- EIGHT PRODUCT COUNT：PASS
- QUANTITY SUM 880：PASS
- DECLARED TOTAL CROSS CHECK：PASS
- NO DUPLICATE PRODUCT ROWS：PASS
- EXISTING PDF REGRESSION：PASS
- FULL FUNCTION REGRESSION：PASS
