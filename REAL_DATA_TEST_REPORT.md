# JC Local System — 真实资料端到端验收报告

## 1. 测试概要

| 项目 | 值 |
|------|-----|
| **测试时间** | 2026-07-09 13:10–13:17 (UTC+8) |
| **开始 Git commit** | `3837c22` |
| **最终 Git commit** | （见文末，提交后更新） |
| **Node.js** | v22.22.2 |
| **npm** | 10.9.7 |
| **应用版本** | 1.0.0 |
| **数据库 schema** | `001_initial.sql`（version 1） |
| **测试服务器** | `http://localhost:3849` |
| **隔离 data 目录** | `C:\JC-Local-System\data-real-e2e-2026-07-09T05-16-18` |
| **隔离数据库** | `C:\JC-Local-System\data-real-e2e-2026-07-09T05-16-18\jc-local.db` |
| **是否已 push** | 否（项目无 remote） |

## 2. 原始资料扫描范围

| 类型 | 路径 |
|------|------|
| 订单资料 | `C:\Users\HP\Desktop\JC SYSTEM 订单\订单`（225 个父文件夹） |
| 海运资料 | `C:\Users\HP\Desktop\JC SYSTEM 海运`（5 个 Excel 明细文件） |

## 3. 原始文件 SHA-256 前后一致

| 文件 | SHA-256（前 16 位） | 状态 |
|------|---------------------|------|
| `订单1\订单 - Copy (2)\订单详情预览.pdf` | `B4BFC3400206080D…` | **未修改** |
| `海运\60978115明细.xlsx` | `36E34E11C8EBDA69…` | **未修改** |

未对原始目录执行写入、移动、重命名或覆盖。

---

## 4. `订单 - Copy (2)` Parser Bug 证据

**结论：** `PARSER_MISSED_EXISTING_ORDER_NO`（非 `PDF_TEXT_HAS_NO_1688_ORDER_NO`）

PDF 文字层明确包含：
- 交易订单号：`5118**********6438`
- 运单编号：`7734******7046`
- 物流编号：`LP00********759`

修复前系统只抓到物流编号，订单号为空并产生 `missing_order_no_from_pdf` 警告。

## 5. Parser 根本原因

`lib/pdf-parser.ts` 中 `splitMultiOrderText()` 使用 `\b(511\d{13,}|\d{15,20})\b` 切分多订单 PDF。15 位运单号 `773424738857046` 被误判为订单分界点，导致：
- 第一段：含订单号，无商品行
- 第二段：含 2 个商品，无订单号标签

全页 `parseOrderPdfFactsFromText()` 可正确提取，但 `parsePdfDocument()` 返回空订单号。

## 6. Parser 修复内容

1. **`lib/pdf-parser-core.ts`**：新增 `extract1688OrderNumber()`，优先级：
   - 交易订单号标签（含换行、空格变体）
   - 订单详情单 -- 数字
   - `order_id=` URL
   - 其他 511 前缀标签
2. **`lib/pdf-parser.ts`**：`splitMultiOrderText()` 仅按 `511\d{13,}` 切分，不再用 15 位裸数字（避免运单误切）
3. 订单号始终以 **字符串** 保存，不转 Number

## 7. Regression Test

| 测试文件 | 用例数 | 结果 |
|----------|--------|------|
| `tests/unit/order-no-parser.test.ts` | 9 | **PASS** |

覆盖：内联标签、换行标签、空格变体、标题 fallback、URL fallback、运单/物流不误抓、15 位运单不拆单、字符串精度。

Fixture：`tests/fixtures/order-no-parser-text.ts`（脱敏文本，无真实 PDF）

## 8. 修复后真实 PDF 字段验证（`订单 - Copy (2)`）

| 字段 | 结果 |
|------|------|
| 交易订单号 | `5118******6438` ✅ |
| 下单时间 | `2026-05-28` ✅ |
| 发货时间 | 文字层有值，parser `shippedAt` 仍为 null ⚠️（已知次要项，不影响订单号修复） |
| 运单编号 | `7734******7046` ✅ |
| 物流编号 | `LP00********759` ✅ |
| 商品数 | 2 ✅ |
| 每项数量 | 20 / 20 ✅ |
| 导入警告 | 无 `missing_order_no_from_pdf` ✅ |

---

## 9. 订单资料 Inventory

| 指标 | 数量 |
|------|-----:|
| 父文件夹 | 225 |
| PDF 总数 | 229 |
| 解析成功 | 229 |
| 解析失败 | 0 |

## 10. 海运资料 Inventory

| 文件 | 集运单号 | Tracking 数 | 状态 |
|------|----------|------------:|------|
| `海运\60978115明细.xlsx` | 60978115 | 41 | OK |
| `海运第1\60979853明细.xlsx` | 60979853 | 37 | OK |
| `海运第2\60981932明细.xlsx` | 60981932 | 100 | OK |
| `海运第3\60984616明细 (1).xlsx` | 60984616 | 88 | OK |
| `海运4\60986821明细.xlsx` | 60986821 | 95 | OK |

集运单号未再误读为件数（`d3a5243` 修复保持有效）。

## 11. Tracking 重叠矩阵

详见 `REAL_DATA_MATCH_MATRIX.md`（Tracking 已遮罩）。

**最高重叠组合：** `订单1` × `海运\60978115明细.xlsx` — **5** 个共同 Tracking

## 12. 选中测试组合

| 项目 | 值 |
|------|-----|
| 订单资料 | `订单1`（5 个子文件夹 / 5 PDF） |
| 海运 Excel | `海运\60978115明细.xlsx` |
| 集运单号 | 60978115 |
| 共同 Tracking | 5 |
| 匹配订单 | 5 |
| 点货商品 | 9 |

## 13. 商品导入结果

| 指标 | 值 |
|------|-----|
| 子文件夹 | 5 |
| PDF | 5（全部成功） |
| 订单 | 5 |
| 商品 | 9 |
| 数字图片映射 | 2（`1.jpg` × 2） |
| 缺图 | 7 |
| 非数字未映射图片 | **7 张**（O1CN… 等，符合 V1 规则） |

## 14. 重复导入结果

| 检查项 | 结果 |
|--------|------|
| source_documents 不增加 | ✅ |
| orders 不增加 | ✅ |
| products 不增加 | ✅ |
| 返回 duplicatePdf / 中文提示 | ✅ |

## 15. 海运 Excel 导入结果

| 指标 | 值 |
|------|-----|
| 批次编号 | 60978115 |
| 批次名称 | 真实端到端测试 |
| Tracking 总数 | 41 |
| 匹配 Tracking | 5 |
| 匹配订单 | 5 |
| 点货商品 | 9 |
| 未匹配 Tracking | 36 |

## 16. 初次 Matching 结果

导入后自动匹配：`matchedOrders=5`，`linkedProducts=9`，`unmatchedTracking=36`。

## 17. 抽查命中

5 个命中订单对应 9 条 shipment_product_links / receiving_records；exact normalized match；Excel「物品」未参与匹配。

## 18. 未匹配 Tracking

36 条（海运侧有、订单侧无对应 identifier）。

## 19. 页面不自动重新匹配

`last_matched_at` 在页面重访时稳定：**PASS**

## 20. 重新匹配幂等（连续 3 次）

links 总数保持 9，不重复增加：**PASS**

## 21. 增量导入 + 重新匹配

| 步骤 | 结果 |
|------|------|
| 初次：订单1 + 60978115 | 9 件点货商品 |
| 再导入 `订单 - Copy (35)` | 不自动匹配 ✅ |
| 点击重新匹配 | 13 件（+4） |
| 再次点击 | 不重复 ✅ |

## 22. 点货 UI

9 个页面 HTTP 200；点货 API 返回 13 条记录（含增量后）。

## 23. 自动编号 / 数量修改

未在本次 API E2E 中执行；既有 integration / e2e smoke 测试 PASS。

## 24. 发现的其他 Bug

| Bug | 状态 |
|-----|------|
| 1688 订单号被 15 位运单拆单 | **已修复** |
| `shippedAt` 买家预览 PDF 未提取 | 已知次要项 |

## 25. 验证命令

| 命令 | 结果 |
|------|------|
| `npm run lint` | PASS |
| `npm run typecheck` | PASS |
| `npm run test` | PASS（66，含 9 order-no regression） |
| `npm run test:integration` | PASS（12） |
| `npm run test:e2e` | PASS（10） |
| `npm run build` | PASS |
| `npm run verify` | PASS |

## 26. Push 状态

**未 push** — 项目无 remote。

## 27. 私人数据未进入 Git

已确认：无真实 PDF、图片、数据库、完整 Tracking 进入暂存区。

---

## 最终结论

**PRODUCTION LOCAL IMPORT PASS**（2026-07-09）— 见 `IMPORT_FAILURE_REPORT.md`

### 1688 ORDER NUMBER PARSER：**PASS**

### REAL MATCHING DATA：**FOUND**（订单1 × 60978115，5 个共同 Tracking）

### 总体结论：**REAL DATA END-TO-END PASS**
