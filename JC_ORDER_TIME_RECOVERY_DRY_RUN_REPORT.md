# JC Order Time Recovery Dry Run Report

## 结论

本阶段已经修复未来订单的真实下单时间解析，并让旧 `YYYY-MM-DD` 与新
`YYYY-MM-DD HH:mm:ss` 值可以同时查询、显示和排序。正式数据库没有回填。

453 笔真实 1688 订单的只读 Dry Run 结果：

- `RECOVERABLE_EXACT`: 449
- `MULTIPLE_PDFS`: 4
- 其他异常分类：0
- 排除系统内部 `__manual__`: 1

因为 4 笔订单各有两份受管理 PDF，本阶段状态为：

`ORDER_TIME_BACKFILL_REQUIRES_EXCEPTION_DECISION`

不得在未取得下一阶段明确授权前回填全部或部分订单。

机器可读结果：

`reports/order-time-recovery-dry-run.json`

## Git 与范围

- 开始 HEAD：`ee86766`
- 实现 commit：`626f384` — `fix: preserve source order time for chronological exports`
- 报告 commit：由本文件提交后记录
- Branch：`master`
- Push：未执行
- Migration：未执行
- 正式订单时间回填：未执行

## 原始根因与 Parser 修复

根因位于 `lib/pdf-parser-core.ts`：

- 通用标签值读取逻辑会按空白切割；
- `2026-07-22 21:16:58` 因此只留下 `2026-07-22`；
- `lib/pdf-parser.ts` 和 import 写入链随后只能得到日期。

修复后：

- 直接从 `订单日期`、`下单时间`、`创建时间` 标签读取完整来源值；
- 支持秒级、分钟级、`-`/`/` 日期分隔和 `T`/空格日期时间分隔；
- 所有值规范成无时区语义的来源本地时间；
- 只有日期时保留原日期，并加入 `ORDER_TIME_MISSING`；
- 不使用 OCR、PDF mtime、Import 时间、当前时间，也不伪造 `00:00:00`；
- 多个不同候选时间会加入 `MULTIPLE_ORDER_TIMES`。

`lib/pdf-parser.ts` 的既有 `factsToOrder`、`lib/import-service.ts` 和
`lib/import-repair.ts` 会继续把 parser 的 `orderedAt` 原样写入，因此未来正式导入会保存完整时间。

## ordered_at 调用方审计

### 写入

- `lib/pdf-parser-core.ts`：提取来源下单时间。
- `lib/pdf-parser.ts`：映射到 `ParsedOrder.orderedAt`。
- `lib/import-service.ts`：新订单 insert。
- `lib/import-repair.ts`：隔离修复流程 insert。
- 测试 fixtures / seed：混合日期与日期时间。

### 查询和排序

- `lib/order-product-excel.ts`：产品资料页面、selected-only Excel、Google Sheets
  canonical order builder。
- `app/api/export/order-products/orders/route.ts`：页面订单清单。
- `app/api/export/order-products/excel/route.ts`：Excel 下载。
- `lib/google-sheets/sync-engine.ts`：本次选中批次预览和同步。
- `app/api/pdf-library/route.ts`：PDF 资料库日期事实与下载名称。
- `app/api/pdf-library/download/route.ts`：选中 PDF ZIP 的文件顺序。
- `lib/pdf-download-name.ts`：来源日期下载名称，避免浏览器/服务器时区转换。
- `scripts/real-data-acceptance.ts`、`scripts/real-data-e2e.ts`：只读报告/验收。

### 显示

- `app/export/page.tsx`：显示“下单日期／时间”；date-only 显示“时间缺失”。
- `app/settings/page.tsx`：PDF 日期依据的“下单日期”设置标签，语义不变。

### 不受影响

- `lib/export.ts` 的 Formal Live Export 不以 `orders.ordered_at` 排列本任务订单清单；
  本阶段未修改或执行 Formal Export。
- Hotsnet、Collector、Product Pool、Receiving、Shipment 的业务代码未修改。

全文搜索没有发现仍用于“查询某一天”的 `ordered_at = ?`、`date(ordered_at)`、
`substr(ordered_at)` 或 `strftime(ordered_at)` 路径。

## 数据模型与日期查询

`orders.ordered_at` 是无强制日期格式约束的 `TEXT`。保存
`YYYY-MM-DD HH:mm:ss` 不需要新列、索引或 Migration。

共享工具 `lib/order-chronology.ts` 提供：

- `parseSourceOrderedAt`
- `getOrderedDate`
- `getOrderedTime`
- `buildOrderedDateRange`
- `compareOrdersChronologically`
- `sortOrdersChronologically`

日期查询统一使用半开范围：

```sql
ordered_at >= :date
AND ordered_at < :nextDate
```

它同时匹配 date-only 和完整 datetime，并通过纯日历逻辑正确处理月末、年末和闰年；
不会把 Malaysia 来源本地时间转换成 UTC。

## 页面、PDF、Excel 与 Google Sheets

统一顺序：

1. 日期从旧到新；
2. 同日有时间的订单从早到晚；
3. 同日 date-only 排在有时间订单之后；
4. 缺日期排在正常订单之后；
5. 完全同时间按订单号，再按 order ID 稳定排序。

落实结果：

- Export 产品资料页面使用同一排序并显示真实时间/“时间缺失”。
- Product Excel 不受 checkbox 顺序影响；每个订单的商品行保持连续，内部 ordinal 不变。
- PDF Library 当前选中 ZIP 批次按同一来源时间排列；PDF 文件内容没有改变。
- Google Sheets 当前选中批次按同一排序建立预览和新 `dateSequence`。
- `orderedAt` 不进入产品资料 payload hash，A:G 没有改变。
- 既有 Sheet 行继续按既有 `dateSequence`；没有清空或重排历史行。
- 没有执行真实 PDF、Excel 或 Google Sheets 输出。

## Dry Run 方法

Dry Run 使用 `better-sqlite3` 的 `readonly: true`、`fileMustExist: true` 与
`PRAGMA query_only = ON` 打开正式数据库。

每笔真实订单：

1. 从 `orders.document_id` 取得正式绑定来源。
2. 只读取受管理相对路径下的 PDF。
3. 验证实际 PDF SHA256 与 `source_documents.sha256`。
4. 读取 PDF 文字层并使用修复后的正式 parser。
5. 核对数据库订单号、PDF 订单号、当前 DB 日期和完整来源时间。
6. 扫描其他受管理 PDF，发现同订单号多来源时严格归入 `MULTIPLE_PDFS`。
7. 每笔只允许进入一个分类。

历史 `parse_failed` 来源也以当前 parser 只读重试；两笔先前因商品完整性 Gate 标记
`parse_failed` 的 PDF 均可读取真实时间，因此不再被错误列为 `PDF_NOT_FOUND`。

## 分类统计

| 分类 | 数量 |
|---|---:|
| RECOVERABLE_EXACT | 449 |
| PDF_NOT_FOUND | 0 |
| MULTIPLE_PDFS | 4 |
| ORDER_NUMBER_MISMATCH | 0 |
| ORDER_TIME_NOT_FOUND | 0 |
| MULTIPLE_ORDER_TIMES | 0 |
| DATE_MISMATCH | 0 |
| PDF_TEXT_INVALID | 0 |
| DUPLICATE_DATABASE_ORDER | 0 |
| UNSUPPORTED_FORMAT | 0 |
| 总真实订单 | 453 |

## 全部异常订单

### 5120964396789015620

- 当前值：`2026-06-21`
- 候选时间：`2026-06-21 22:19:20`
- 分类：`MULTIPLE_PDFS`
- PDF #228：`files/pdfs/5e7dc717f86ed765_订单详情预览.pdf`
- PDF #333：`files/pdfs/65f7ad1cf0fc5e74_订单详情预览.pdf`

### 5124770678055133649

- 当前值：`2026-07-18`
- 候选时间：`2026-07-18 23:13:54`
- 分类：`MULTIPLE_PDFS`
- PDF #404：`files/pdfs/5f0802ea93576cda_订单详情预览.pdf`
- PDF #467：`files/pdfs/55ed2df96fce59ea_5124770678055133649.pdf`

### 5125021200766006438

- 当前值：`2026-07-18`
- 候选时间：`2026-07-18 21:28:20`
- 分类：`MULTIPLE_PDFS`
- PDF #405：`files/pdfs/43048743b6ae67b0_订单详情预览.pdf`
- PDF #478：`files/pdfs/69d0164c7af3dce9_5125021200766006438.pdf`

### 5125612033710006438

- 当前值：`2026-07-22`
- 候选时间：`2026-07-22 08:52:59`
- 分类：`MULTIPLE_PDFS`
- PDF #427：`files/pdfs/40e2c4f6a71452c9_5125612033710006438.pdf`
- PDF #451：`files/pdfs/f167a1f5e3381c7c_5125612033710006438.pdf`

上述 4 笔不得自动视为可回填。下一阶段需要明确决定每笔唯一权威 PDF，或批准只回填
449 笔 `RECOVERABLE_EXACT` 并继续保留异常。

## 测试与 Gates

- Unit：49 files / 344 tests PASS。
- Integration：36 files / 215 tests PASS。
- Playwright 受影响流程：3 tests PASS。
- Playwright 全回归：81 PASS / 4 conditional SKIP。
- 390×844 产品资料页面：PASS。
- lint：PASS（0 errors；321 条既有 warning，主要来自未跟踪 Playwright trace 和旧代码）。
- typecheck：PASS。
- build：PASS（Next.js 16；既有 Turbopack broad-file-pattern warnings）。
- `git diff --check`：PASS。

测试全部使用临时数据库、临时 storage、Fake Google Sheets 和 Fake Hotsnet。

## 正式数据库五次指纹

五个检查点完全一致：

| 检查点 | Size | mtime UTC | SHA256 | Migration | integrity | FK |
|---|---:|---|---|---:|---|---:|
| 开始 | 4,239,360 | 2026-07-25T13:52:29.6729859Z | 7691836C6FB7D0EFEB41B491ED94C4C77FA570EAB88E24D97D4B2BFB58409028 | 17 | ok | 0 |
| 代码完成 | 4,239,360 | 同上 | 同上 | 17 | ok | 0 |
| 测试完成 | 4,239,360 | 同上 | 同上 | 17 | ok | 0 |
| Dry Run 完成 | 4,239,360 | 同上 | 同上 | 17 | ok | 0 |
| 最终 | 4,239,360 | 同上 | 同上 | 17 | ok | 0 |

## 后续正式回填计划（本阶段未执行）

1. 先解决 4 笔 `MULTIPLE_PDFS`，形成唯一批准清单。
2. 使用 SQLite Backup API 建立：
   `data/backups/db/pre-order-time-backfill-YYYYMMDD-HHMMSS.db`。
3. 计算并记录备份 SHA256；备份失败则停止。
4. 再次记录正式 DB size、mtime、SHA256、Migration、integrity 和 FK。
5. 从已批准 JSON 冻结精确 `order_id / old / new` allowlist。
6. 在单一事务中逐笔执行：

   ```sql
   UPDATE orders
      SET ordered_at = :newValue
    WHERE id = :orderId
      AND ordered_at = :oldValue
   ```

7. 每笔 affected rows 必须为 1；总更新数必须等于批准清单，否则 rollback。
8. 事务内逐笔重读；commit 后再次逐笔重读。
9. 执行 `integrity_check`、`foreign_key_check`。
10. 使用临时/Fake 验证页面、PDF Library、Excel 和 Google 当前批次顺序。
11. 回滚方案：优先执行精确 old/new 反向事务；若验证失败则停止服务并从已验证备份恢复。

禁止使用无 `WHERE` 的 UPDATE，禁止在下一阶段授权前生成或执行正式写入。

## 明确声明

- PDF PARSER NOW PRESERVES REAL ORDER TIME
- DATE-ONLY AND DATETIME ORDER VALUES ARE BOTH SUPPORTED
- DATE FILTERING WORKS WITH FULL DATETIME VALUES
- EXPORT ORDERS ARE CHRONOLOGICAL
- SAME-DAY ORDERS ARE SORTED EARLIEST TO LATEST
- CHECKBOX ORDER DOES NOT CONTROL OUTPUT ORDER
- PDF ORDER IS CHRONOLOGICAL
- PRODUCT EXCEL ORDER IS CHRONOLOGICAL
- GOOGLE SHEETS CURRENT BATCH ORDER IS CHRONOLOGICAL
- EXISTING GOOGLE SHEETS ROWS WERE NOT REORDERED
- NO PRODUCTION ORDER TIME WAS BACKFILLED
- PRODUCTION DATABASE WAS NOT MODIFIED
- NO MIGRATION
- NO REAL GOOGLE SHEETS WRITE
- NO REAL EXPORT
- NO JC IMPORT
- NO FORMAL EXPORT
- NO HOTSNET ACTION
- COLLECTOR UNCHANGED
- NOT PUSHED
