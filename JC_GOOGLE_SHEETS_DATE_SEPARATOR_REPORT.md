# JC Google Sheets 日期组空白分隔行修复与验收报告

## 结论

Google Sheets 产品资料新增流程现在同时满足两项冻结格式：同一连续日期组只显示一次日期；不同日期组之间恰好有一整行 A:G 全空白的分隔行。最近 7 天流程把分隔行与新日期第一笔订单的全部产品行放在同一个 append 请求，不会先单独写空白行。手动 Checkbox 流程继续通过可见区 reconciliation 保持相同布局。

最终状态：`READY_FOR_USER_GOOGLE_SHEETS_DATE_SEPARATOR_TEST`

## 实施与验收记录

1. **开始 HEAD**：`d31304baf62be8880b103140f3e5242fd2d53b40`。
2. **完成 HEAD**：实现完成于 `867818eb6330798f89d6b9ca3b6380955988d012`；本报告位于随后独立文档提交。
3. **Commit**：`867818e` — `fix: separate Google Sheets order date groups`；本报告另以 `docs: record Google Sheets date separator validation` 提交。
4. **根因**：上一轮最近 7 天 row helper 只决定日期标签是否显示，没有把不同日期组之间的空白分隔行加入 append values。
5. **遗漏原因**：手动 Checkbox 的完整可见区 reconciliation 原本已有日期组空行，但最近 7 天是新增加的逐订单 append 路径，未复用该边界规则。
6. **不同日期组定义**：最终资格筛选、Sheet 订单编号去重及完整时间排序后，相邻实际新增订单的 Malaysia 日期发生改变，即进入新日期组。
7. **空白分隔行结构**：共享 helper 按正式 `PRODUCT_DATA_HEADERS` 列数生成七列分隔行。
8. **全列内容**：分隔行固定为 `["", "", "", "", "", "", ""]`，不包含日期、订单编号、Tracking、产品、数字、空格、公式、`null` 显示文字或业务资料。
9. **独立 append**：没有为分隔行建立独立 append 请求。
10. **同一 append**：最近 7 天新日期第一笔订单的单次 values 请求为“一个完整空白行 + 该订单全部产品行”；每订单仍只有一个 append。
11. **空 Sheet**：只有标题或只有格式化空白行时，第一笔业务订单直接显示日期，标题与订单之间不加分隔行。
12. **最后日期相同**：本批第一笔实际新增订单与 `lastEffectiveSheetDate` 相同时，不加空行，日期单元格也留空。
13. **最后日期不同**：Sheet 已有业务资料且订单日期改变时，先在同一请求加入一个空白行，再写显示新日期的订单第一项产品。
14. **尾部空白日期**：继续从资料区底部向上寻找最后一个非空有效日期；连续 100 个空白日期格不会重置日期组。
15. **跨日期批次**：`2026-07-25 / 26 / 26 / 28 / 28` fixture 在 Sheet 最后日期为 25 时产生两个日期标签及两个分隔行，同日订单间没有空行。
16. **跳过订单**：Sheet 已存在的订单整单跳过，不生成产品行、日期标签或分隔行，也不推进日期状态。
17. **状态推进**：append 明确成功后才把有效日期及“已有业务资料”状态推进到下一笔订单。
18. **Timeout 回读**：结果不明确时先回读 Sheet；订单编号存在才确认包含分隔行的整次请求成功，否则停止且不盲目重试。
19. **预览日期标签**：预览继续显示本次实际会写入的日期标签数量。
20. **预览分隔行**：新增独立显示日期分隔空白行数量及总 append 行数；分隔行不计入产品资料行。
21. **手动上传回归**：手动 Checkbox 继续保持同日连续、新日期恰好一个空行、产品顺序及选中排序规则；共享日期边界和空行生成 helper 已接入。
22. **最近 7 天回归**：Malaysia 半开范围、成功 PDF 资格、旧到新/同日早到晚排序、订单编号去重、严格串行、失败停止及最终回读保持。
23. **用户 7 月 28 日案例**：fixture 使用上一日期 `2026-07-27` 和指定三笔 `2026-07-28` 订单；第一笔前恰好一行空白，28 日只显示一次，三笔订单之间没有空行。
24. **历史 Sheet**：没有插入、补写、移动、删除、排序、清空或格式化任何真实历史资料；修复只影响未来新增。
25. **产品资料 Excel**：未修改字段、row builder、日期事实或格式。
26. **PDF 导出**：未修改 PDF parser、资格、排序或导出流程。
27. **Unit**：完整 Unit `54` 个测试文件、`399` 项通过。
28. **Integration**：完整 Integration `40` 个测试文件、`235` 项通过；定向最近 7 天测试 `13/13` 再次通过。
29. **Playwright**：完整 E2E `87` 项中 `83` 项通过、`4` 项按既有资料条件跳过；Google Sheets 相关四项全部通过，包含 `390×844`。
30. **Google mock**：全部写入验证使用 fake adapter、fake credentials、临时数据库和 fixture；fake append 也模拟 Google 对尾部格式化空白行的 table-range 行为。
31. **lint**：通过，`0` error；`321` 个 warning 来自用户未跟踪 Playwright trace 及既有历史代码。
32. **typecheck**：通过。
33. **build**：通过，Next.js `16.2.10`，生成 `77` 个页面；存在 `12` 个既有 Turbopack 文件追踪 warning。
34. **git diff check**：实现提交前通过。
35. **正式 DB 证据**：开始、测试后、实现提交后均为 Size `4,386,816`；mtime UTC `2026-07-28T12:53:27.3242150Z`；SHA256 `CC9B699A40AD7614AF525D738F232F0E96D5853EA030ABA629957B191EB4198B`；`integrity_check=ok`；foreign key errors `0`；`user_version=0`；Orders `467`；Products `1695`；Customers 表不存在；完整 `ordered_at` 数量 `466`。
36. **Migration**：没有执行；`schema_migrations` 最大版本保持 `17`。
37. **真实 Google 写入**：没有执行。
38. **删除 28 日资料**：没有执行；真实 Sheet 资料未清除或改写。
39. **真实上传**：没有执行最近 7 天或手动 Checkbox 上传，也没有执行 PDF/Excel 导出、JC Import、Collector、Formal Export 或 Hotsnet。
40. **Push**：没有执行。
41. **用户 dirty/untracked**：开始时已有的五个 tracked 报告修改以及全部备份、runtime、output、Playwright 和其他未跟踪资料均保留，未加入本任务提交。

## 冻结结果声明

- DIFFERENT GOOGLE SHEETS DATE GROUPS ARE SEPARATED BY EXACTLY ONE BLANK ROW
- THE BLANK SEPARATOR ROW CONTAINS NO BUSINESS DATA
- THE BLANK SEPARATOR ROW IS APPENDED WITH THE FIRST ORDER OF THE NEW DATE
- THE BLANK ROW IS NOT APPENDED AS A SEPARATE REQUEST
- NO BLANK ROW IS ADDED BEFORE THE FIRST BUSINESS ORDER IN AN EMPTY SHEET
- NO BLANK ROW IS ADDED WHEN THE NEW ORDER DATE MATCHES THE LAST EFFECTIVE SHEET DATE
- ONE BLANK ROW IS ADDED WHEN THE ORDER DATE CHANGES
- SAME-DAY ORDERS ARE NOT SEPARATED BY BLANK ROWS
- EACH DATE IS STILL DISPLAYED ONLY ONCE
- THE FIRST ORDER OF A NEW DATE STILL DISPLAYS THE DATE
- LATER ORDERS ON THE SAME DATE STILL LEAVE THE DATE CELL BLANK
- THE LAST EFFECTIVE SHEET DATE IS STILL READ BY SEARCHING ABOVE TRAILING BLANK DATE CELLS
- GOOGLE SHEET ORDER-ID DEDUPLICATION IS UNCHANGED
- LOCAL UPLOAD HISTORY IS NOT USED
- CHRONOLOGICAL SORTING IS UNCHANGED
- SAME-DAY SORTING IS UNCHANGED
- SERVICE ACCOUNT AUTHENTICATION IS UNCHANGED
- OAUTH FALLBACK IS UNCHANGED
- PRODUCT EXCEL IS UNCHANGED
- PDF EXPORT IS UNCHANGED
- EXISTING GOOGLE SHEET HISTORY WAS NOT MODIFIED
- PRODUCTION DATABASE WAS NOT MODIFIED
- MIGRATION REMAINS 17
- NO PRODUCTION GOOGLE SHEET WRITE
- NO PRODUCTION SHEET DATA WAS CLEARED
- NO REAL RECENT-SEVEN-DAY UPLOAD
- NO REAL MANUAL UPLOAD
- USER DIRTY AND UNTRACKED FILES WERE PRESERVED
- NOT PUSHED
