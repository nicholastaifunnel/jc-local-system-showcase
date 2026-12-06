# JC Local System — Google Sheets 最近 7 天 PDF 产品资料上传验收报告

## 结论

本任务已在不连接真实 Google、不写正式 Google Sheet、不修改正式业务数据库的条件下完成。产品资料 Google Sheets 页面新增“上传最近 7 天 PDF 资料”入口，并通过 fake Google Sheets、临时数据库、完整 Unit、Integration、Playwright、lint、typecheck、build 与差异检查。

最终状态：

`READY_FOR_USER_RECENT_7_DAY_SHEET_UPLOAD_TEST`

## 交付与事实来源

1. 开始 HEAD：`67ed012672d183f9116f69dfa0a95bc030805cfd`。
2. 代码完成 HEAD：`b086799`。
3. Commit：
   - `b086799` — `feat: upload recent seven-day PDF data to Google Sheets`
   - `docs: record recent seven-day Sheets upload validation` — 本报告所在的独立文档提交。
4. 用户需求最终定义：新增独立按钮，直接处理 Malaysia 最近 7 个日历日内、按现有页面规则可显示的成功 PDF 订单；无需选择日期、查询或勾选订单。
5. 当前页面资格 SoT：`listOrderProductExportOrders()`；其查询要求订单关联 `source_documents.parse_status = 'success'`、存在原始采购商品、真实 `ordered_at` 位于日期范围内且订单编号非空。
6. 新按钮通过 `listOrderProductExportOrdersInRange()` 复用同一 SQL、同一产品资格、同一 canonical 产品资料 builder；原单日函数也委托给该范围函数。
7. 是否重新解析 PDF：否。
8. 是否读取 Collector：否；没有调用 Collector API、Collector DB 或 Collector 状态。
9. Malaysia 最近 7 天定义：Malaysia 今天加前 6 个完整日历日。
10. 日期范围使用半开区间：`ordered_at >= start AND ordered_at < endExclusive`。
11. 唯一日期依据：订单真实 `ordered_at`；不使用 PDF、收集、导入、发货或 Collector 时间。
12. Google Sheet 当前可见 `JC产品资料` 分页中的正式订单编号列是唯一去重依据。
13. 是否读取本地上传记录：否。
14. 是否写入本地上传记录：否；未新增表、字段、JSON 索引或 Migration。
15. 订单编号列定位：从正式 `PRODUCT_DATA_HEADERS` 取得标题，要求标题存在且唯一，同时验证 A:G 正式表头；不模糊扫描其它列。
16. 长订单号保护：全程保持 string，只允许外侧 `trim()`，不调用 `Number`、`parseInt` 或 `parseFloat`。
17. 科学计数法处理：数字 cell 或科学计数法字符串在写入前阻断，绝不猜测还原。
18. Sheet 存在订单号至少一次：`SHEET_ORDER_EXISTS_SKIP_ENTIRE_ORDER`，整单跳过。
19. 即使 Sheet 仅留下该订单部分产品行，也整单跳过；这是冻结业务规则，不自动补齐。
20. 新增订单排序：复用 chronological helper，旧到新；同日早到晚；缺时间最后；稳定 tie-breaker 保持。
21. 历史 Sheet 不重排、不移动、不插入旧资料中间；只 append，本次新增订单之间保持顺序。
22. 每个订单先建立完整 A:G rows，并以一个 `values:append` API 请求写入。
23. 多订单严格串行；一个订单完成确认后才处理下一订单。
24. 首个失败或未确认结果立即停止后续订单，保留前面已确认成功的订单。
25. timeout、connection reset 或不确定响应后先重新读取 Sheet；订单号已出现则记为 `UPLOAD_CONFIRMED_BY_SHEET_READBACK`，否则停止且不盲目重试。
26. 批次结束后再次回读，验证成功订单存在、跳过订单原本存在，且本次没有重复增加；失败状态为 `GOOGLE_SHEET_UPLOAD_POST_VERIFY_FAILED`。
27. 上传锁：手动 Checkbox 上传和最近 7 天上传共用单实例锁；冲突返回 `GOOGLE_SHEETS_UPLOAD_ALREADY_RUNNING`。

## UI 与现有功能回归

28. UI 按钮位置：产品资料 Google Sheets 设置区的“PDF 产品资料快速上传”区域。
29. UI 确认：显示 Malaysia 日期范围、符合资格订单、Sheet 已存在、准备新增订单、预计产品行、目标文件/分页与排序说明；不会绕过确认。
30. UI 进度与结果：显示当前订单进度、成功/跳过/失败统计，并可展开查看各类订单编号；390×844 验证无横向破版。
31. 单日查询回归：原日期输入、查询 API、结果与下载 Excel 流程保持；完整 E2E 通过。
32. Checkbox 上传回归：原选择、全选、预览、更新确认和同步流程保持；新流程不会清空当前日期、查询结果或选中状态。
33. Service Account 回归：认证解析顺序和凭证存储不变，继续优先使用 Service Account。
34. OAuth fallback 回归：OAuth resolver、token、scope 与连接流程均未修改。

## 自动测试与质量关卡

35. Unit：53 个测试文件、391 项全部通过；新增覆盖 Malaysia 日期、长订单号、科学计数法与共享锁。
36. Integration：40 个测试文件、229 项全部通过；最终修正后目标集成测试再次 7/7 通过。
37. Playwright：87 项中 83 通过、4 项按既有 fixture 条件跳过；新增最近 7 天流程通过，最终修正后目标 E2E 再次通过。
38. Google mock：所有上传测试使用 `FakeGoogleSheetsAdapter`，验证 append 次数、每订单单一请求、严格顺序、失败停止、回读与空批次。
39. lint：PASS，0 error；存在 321 个项目既有 warning，主要来自用户未跟踪的 `.playwright-cli` trace 和既有旧文件。
40. typecheck：PASS。
41. build：PASS；Next.js 16.2.10 完成 77 个页面，存在 12 个既有 Turbopack broad-pattern warning。
42. `git diff --check`：PASS；代码提交前 staged 差异检查无错误。

## 正式资料保护证据

43. 正式 DB 开始与结束证据完全一致：
   - 路径：`C:\jc-local-system\data\jc-local.db`
   - Size：`4,386,816`
   - mtime UTC：`2026-07-28T12:53:27.3242150Z`
   - SHA256：`CC9B699A40AD7614AF525D738F232F0E96D5853EA030ABA629957B191EB4198B`
   - `PRAGMA integrity_check = ok`
   - `PRAGMA foreign_key_check = 0`
   - `PRAGMA user_version = 0`
   - Orders：`467`
   - Products：`1695`
   - Customers：表不存在，因此无可变计数
   - `ordered_at` 非空完整时间数量：`466`
   - WAL/SHM 存在；同时以只读逻辑检查、业务计数和主 DB 指纹验证未变化。
44. 正式 schema migration max：`17`，保持不变。
45. 是否真实 Google 读取：否。
46. 是否真实 Google 写入：否。
47. 是否清空、删除、排序或格式化真实 Sheet：否。
48. 是否执行真实最近 7 天上传：否。
49. 是否上传 453 笔或任何正式订单：否。
50. 是否执行 Migration：否。
51. 是否执行 Collector 操作：否。
52. 是否执行 Formal Export：否。
53. 是否执行 Hotsnet 操作：否。
54. 是否 Push：否。
55. 用户 dirty/untracked：全部保留；5 个既有 tracked dirty 报告、备份、runtime、output、tmp、Playwright trace 与历史资料均未 stage、未改写、未删除。

## 冻结结论

- THE RECENT SEVEN-DAY BUTTON USES THE SAME SUCCESSFUL PDF ELIGIBILITY SOURCE AS THE EXISTING PAGE
- PDF FILES ARE NOT RESCANNED
- PDF FILES ARE NOT REPARSED
- COLLECTOR STATUS IS NOT READ
- GOOGLE SHEET ORDER IDS ARE THE ONLY DEDUPLICATION SOURCE
- LOCAL UPLOAD HISTORY IS NOT READ
- LOCAL UPLOAD HISTORY IS NOT WRITTEN
- AN EXISTING ORDER ID SKIPS THE ENTIRE ORDER
- A MISSING ORDER ID UPLOADS ALL PRODUCT ROWS FOR THAT ORDER
- ORDER IDS REMAIN EXACT STRINGS
- NEW ORDERS ARE PROCESSED OLDEST TO NEWEST
- SAME-DAY ORDERS ARE PROCESSED EARLIEST TO LATEST
- EXISTING GOOGLE SHEET HISTORY IS NOT REORDERED
- EACH ORDER IS APPENDED IN ONE API REQUEST
- ORDERS ARE APPENDED STRICTLY SERIALLY
- THE FIRST UNCONFIRMED FAILURE STOPS THE BATCH
- AMBIGUOUS RESULTS ARE VERIFIED BY READING THE SHEET
- THE EXISTING SINGLE-DAY MANUAL FLOW IS UNCHANGED
- THE EXISTING CHECKBOX FLOW IS UNCHANGED
- SERVICE ACCOUNT AUTHENTICATION IS UNCHANGED
- OAUTH FALLBACK IS UNCHANGED
- PRODUCTION DATABASE WAS NOT MODIFIED
- MIGRATION REMAINS 17
- NO PRODUCTION GOOGLE SHEET WRITE
- NO PRODUCTION SHEET DATA WAS CLEARED
- NO 453-ORDER UPLOAD
- NO COLLECTOR OPERATION
- NO FORMAL EXPORT
- NO HOTSNET OPERATION
- USER DIRTY AND UNTRACKED FILES WERE PRESERVED
- NOT PUSHED

## 用户下一步真实测试

1. 重新启动 JC Local System，使新版本生效。
2. 打开产品资料 Google Sheets 页面，确认现有连接测试仍通过。
3. 点击“上传最近 7 天 PDF 资料”。
4. 先只检查预览中的日期范围、符合资格数量、跳过数量、新增数量与产品行数。
5. 确认目标 Spreadsheet 与 `JC产品资料` 分页正确后，才由用户本人点击“确认上传”。
6. 完成后核对新增订单从旧到新、同日从早到晚，且旧历史行没有移动。
7. 再次打开预览，确认已存在订单全部整单跳过且不产生空 append。
