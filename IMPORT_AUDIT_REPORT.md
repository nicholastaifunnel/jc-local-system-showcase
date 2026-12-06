# Import Audit Report

## 1. 为什么原页面“完成”不能证明完整
旧页面只表示接口处理结束。重复 PDF 分支只按 `source_documents.sha256` 判断“PDF 已存在”，然后直接显示成功或补图结果；它没有重新验证订单、商品行、事实字段和图片关联是否完整。因此绿色“完成”不能证明第一次导入完整，也不能证明第二次重复导入补齐了第一次的缺口。

## 2. 当前25文件夹／103文件调查范围
审计对象是 `订单 - Copy (16)` 至 `订单 - Copy (40)`，共 25 个文件夹，截图选择文件数约 103。旧系统没有保存浏览器 FileList 的原始本机路径和每个文件夹原始图片清单，本次按数据库 `source_documents.source_subfolder` 定位已存 PDF，并只读解析内部 PDF 副本。

## 3. Source of Truth
本次 Source of Truth 为：内部 PDF 副本、PDF sha256、当前确定性 parser 输出、`orders`、`products`、`product_images`、`files/image-candidates`。商品匹配键为 `document_id + pdf_item_index + original_name + original_color + original_spec + original_quantity + original_unit_price_rmb + original_line_total_rmb`。

## 4. 逐文件夹Coverage Matrix
详见 `IMPORT_COVERAGE_REPORT.md` 和 `IMPORT_COVERAGE_REPORT.csv`。汇总：25 个文件夹、25 个 PDF、预期商品 86、DB 商品 86、完整导入 20、完成但需检查/不完整需检查 5、失败 0。

## 5. 预期商品与数据库商品比较
`deterministic-parser-v3` 重新解析后：
- Copy(23)：解析商品 1，DB 0（可修复）
- Copy(33)：解析商品 1，DB 0（可修复）
- Copy(29)：解析商品 8，DB 2（可修复，缺 6）
- Copy(31)：解析商品 5，DB 3（可修复，缺 2）
- Copy(27)：解析商品 4，DB 5（人工检查）
旧报告中的“预期=DB=86 且 23/33 为 0”已被新 Parser 否定。

## 6. 图片完整性
内部当前已关联主图 68。无图商品属于正常可选状态；历史无原始图片清单时标记 unknown，不阻止 PDF 事实修复。

## 7. 四个现有warning调查
- `订单 - Copy (23)`：根因是 Parser 不支持单独成行的序号；现已修复，PDF 可读出 1 商品，DB 仍缺，待批准修复。
- `订单 - Copy (33)`：根因是 `元/` 空单位；现已修复，PDF 可读出 1 商品，DB 仍缺，待批准修复。
- `订单 - Copy (31)`：旧 720:360 来自漏读商品；现解析 5 行合计 720，与声明一致；DB 仍缺 2。
- `订单 - Copy (29)`：旧 260:20 来自漏读商品；现解析 8 行合计 260，与声明一致；DB 仍缺 6。

## 8. 重复PDF完整性验证
已新增重复导入验证，并进一步支持重新核对／Repair Plan。完整才 `duplicate_verified`；缺商品返回 `duplicate_partial` + `pdf_reparse_repairable`。

## 9. 是否存在部分导入
是。最新只读重新核对确认至少 Copy(23)/(29)/(31)/(33) 存在 parser 已能读取但 DB 缺少的商品。

## 10. 是否存在重复商品
Copy(27) 出现 DB 商品数多于最新解析数，已标 `manual_review`，不自动删除。

## 11. 是否存在缺失商品
是：Copy(23) 缺 1、Copy(29) 缺 6、Copy(31) 缺 2、Copy(33) 缺 1。

## 12. 是否存在缺失图片
Copy(25) 仍有大量无主图商品；按新规则这不等于 PDF 导入失败。图片来源历史未知。

## 13. 新导入历史数据模型
`006_import_audit_history.sql`：`import_runs` / `import_run_items`。  
`007_import_repair.sql`：`repairability`、`parser_version`、`import_repair_batches`、`import_repair_attempts`。

## 14. 页面改造
保留结果摘要／需检查／历史；新增“重新核对全部”与“重新读取并一键修复”Action Panel 与确认 Modal。正式写入默认阻断。

## 15. 重复导入未来规则
完整：`duplicate_verified`。不完整：`duplicate_partial` + `pdf_reparse_repairable`。冲突：`manual_review`。详见 `PDF_IMPORT_REPAIR_REPORT.md`。

## 16. 自动化测试
新增 buyer-preview 去敏 fixture、repair plan／事务／幂等／formal_write_blocked／parser_fix_required 立即停止、recheck 只读测试。

## 17. 功能回归
在 25cfdb1 上扩展，不推翻既有导入系统；DeepSeek 仍只处理短名。

## 18. 验证命令
- `npm run lint`：通过（10 个既有 warning，无新增）
- `npm run typecheck`：通过
- `npm run test`：22 files / 134 tests 通过
- `npm run test:integration`：15 files / 72 tests 通过
- `npm run test:e2e`：重跑后 40 passed / 1 skipped
- `npm run build`：通过
- `npm run verify`：通过

## 19. commit
`feat: add PDF reread and import repair`

## 20. Push状态
不 push。

## 21. 需要用户处理的项目
- 批准后对可修复项执行正式一键修复：Copy(23)/(25)/(29)/(31)/(33)
- Copy(27) 人工检查 DB 多出的商品
- 图片仍为可选；Copy(25) 无主图不阻止 PDF 修复

## Final Verdict
- CURRENT 25-FOLDER IMPORT COVERAGE FAIL（仍有可修复缺口，正式未写入）
- DUPLICATE IMPORT COMPLETENESS FAIL（缺口已识别，待批准修复）
- PRODUCT ROW COVERAGE FAIL
- IMAGE COVERAGE FAIL（按可选规则不再等同导入失败）
- IMPORT WARNING CLASSIFICATION PASS
- IMPORT HISTORY PASS
- IMPORT RESULT UI PASS
- PDF REREAD / REPAIR WORKFLOW PASS
- FULL FUNCTION REGRESSION PASS
