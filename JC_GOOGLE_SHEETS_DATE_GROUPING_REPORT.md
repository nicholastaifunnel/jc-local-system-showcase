# JC Google Sheets 日期连续分组修复与验收报告

## 结论

Google Sheets 产品资料上传现在按“连续订单日期组”显示日期：每个日期组只在第一笔实际新增订单的第一项产品行显示一次日期；同一订单其余产品行及同日后续订单全部留空。最近 7 天上传会先读取现有 Sheet 最后一个有效日期，再在资格筛选、订单编号去重和完整时间排序完成后进行分组。现有历史行不会被修改。

最终状态：`READY_FOR_USER_GOOGLE_SHEETS_DATE_GROUP_TEST`

## 实施记录

1. **开始 HEAD**：`66c5353bffd7237fb14af2c51f9e3bef5432472d`。
2. **完成 HEAD**：实现完成于 `047116c7dc8063827d3d32dd0286d6647166eb5b`；本报告位于随后独立的文档提交。
3. **Commit**：`047116c` — `fix: group Google Sheets dates across orders`；另有本报告的独立 `docs: record Google Sheets date grouping validation` 提交。
4. **根因**：最近 7 天上传的订单行生成器对每一笔订单都固定使用 `showDate: true`，因此每个订单第一行都重复写入日期。
5. **原错误行为**：即使相邻订单日期相同，每笔订单仍独立显示一次日期；逻辑没有继承现有 Sheet 的最后有效日期。
6. **正确连续日期组定义**：按照最终上传顺序，相邻实际新增订单的 Malaysia 日期相同即属于同一个连续日期组，每组只显示一次日期。
7. **最后有效日期读取**：通过正式 A:G 标题映射定位“下单日期”列，并从可见资料区最后一行向上寻找最近一个非空日期。
8. **尾部空白处理**：日期列尾部的空白单元格及空白行不会重置日期组；测试覆盖连续 100 个尾部空白日期。
9. **列定位**：没有硬编码 A/B 索引作为业务判断；日期列和订单编号列都通过正式标题映射定位，并验证标题唯一及 A:G 完整性。
10. **Malaysia 日期转换**：订单日期继续来自已有 `ordered_at` 时间解析与 Malaysia 日期规则；Sheet 只写 `YYYY-MM-DD`，不写时间。
11. **排序后分组**：先完成资格筛选、Sheet 订单编号去重及现有完整时间排序，再按最终实际新增订单顺序计算日期标签。
12. **单一订单产品行**：仅订单第一项产品行有资格显示日期；后续产品行日期始终为空。
13. **同日后续订单**：如果订单日期等于当前有效日期，该订单所有产品行的日期都为空。
14. **日期改变**：只有订单日期与当前有效日期不同，才在该订单第一项产品行显示新日期。
15. **跨日期批次**：最近 7 天批次可跨多个日期，每次日期变化产生一个标签，同日后续订单不重复。
16. **现有同日边界**：如果 Sheet 最后有效日期与本批次第一笔实际新增订单相同，该订单日期留空。
17. **去重互动**：Sheet 已存在订单仍按订单编号整单跳过；被跳过订单不生成行，也不推进本批次有效日期。
18. **状态推进**：每订单仍使用一次 append；只有 append 明确成功后才推进内存有效日期。
19. **Timeout 回读**：append 结果不确定时先回读 Sheet；只有确认订单已存在才推进有效日期，无法确认则停止后续上传。
20. **手动上传回归**：Checkbox 上传继续使用完整可见区 reconciliation；新增共享连续日期判断，并验证同日多订单只显示一次日期。
21. **最近 7 天回归**：资格、Malaysia 范围、订单编号去重、严格串行、单订单一次 append、失败停止和最终回读行为保持。
22. **用户 7 月 28 日案例**：fixture 精确覆盖 `12:15:34 / 12:49:53 / 12:53:00` 三笔指定订单；只有第一笔第一项产品行显示 `2026-07-28`。
23. **历史 Sheet**：未读取后重新排列、删除、清空、覆盖或格式化任何真实历史行；修复只影响未来新增行。
24. **产品资料 Excel**：没有改变 Excel row builder、字段、日期事实或输出格式。
25. **PDF 导出**：没有修改 PDF parser、PDF 资格、PDF 排序或导出流程。
26. **Unit**：完整 Unit 套件 `54` 个测试文件、`397` 项通过；日期 helper 定向测试覆盖空 Sheet、同日、新日期、尾部空白、斜线日期与非法日期。
27. **Integration**：完整 Integration 套件 `40` 个测试文件、`232` 项通过；包含最近 7 天和手动 Checkbox 分组、失败、回读、去重及真实案例 fixture。
28. **Playwright**：完整 E2E 共 `87` 项，`82` 项通过、`5` 项按既有 fixture/资料条件跳过；相关 Google Sheets 桌面与 `390×844` 流程通过。
29. **Google mock**：全部写入验证使用 fake Google Sheets adapter 与 fake credentials；没有访问生产 Spreadsheet。
30. **lint**：通过，`0` error；存在 `321` 个既有 warning，主要来自用户未跟踪的 Playwright trace 及历史代码，本任务未引入 lint error。
31. **typecheck**：通过。
32. **build**：通过，Next.js `16.2.10`，共生成 `77` 个页面；存在 `11` 个既有 Turbopack broad-pattern warning。
33. **git diff --check**：实现提交前通过。
34. **正式 DB 证据**：开始、测试后、实现提交后均为 Size `4,386,816`；mtime UTC `2026-07-28T12:53:27.3242150Z`；SHA256 `CC9B699A40AD7614AF525D738F232F0E96D5853EA030ABA629957B191EB4198B`；`integrity_check=ok`；foreign key errors `0`；`user_version=0`；Orders `467`；Products `1695`；Customers 表不存在；完整 `ordered_at` 数量 `466`。
35. **Migration**：没有执行；`schema_migrations` 最大版本保持 `17`。
36. **真实 Google 写入**：没有执行。
37. **7 月 28 日资料删除**：没有执行；用户的真实 Sheet 资料未清除或改写。
38. **真实最近 7 天上传**：没有执行。
39. **真实手动上传**：没有执行。
40. **Collector**：没有启动或修改。
41. **Formal Export**：没有执行或修改。
42. **Hotsnet**：没有执行或修改。
43. **Push**：没有执行。
44. **用户 dirty/untracked**：开始时已有的五个 tracked 报告修改以及全部备份、runtime、output、Playwright 和其他未跟踪资料均保留，未加入本任务提交。

## 冻结结果声明

- GOOGLE SHEETS DATES ARE GROUPED BY CONTIGUOUS ORDER DATE
- EACH DATE IS DISPLAYED ONLY ONCE PER CONTIGUOUS DATE GROUP
- THE FIRST ORDER OF A NEW DATE DISPLAYS THE DATE
- LATER ORDERS ON THE SAME DATE LEAVE THE DATE CELL BLANK
- ONLY THE FIRST PRODUCT ROW MAY DISPLAY A DATE
- LATER PRODUCT ROWS REMAIN BLANK
- THE LAST EFFECTIVE DATE IS READ FROM THE EXISTING SHEET
- TRAILING BLANK DATE CELLS DO NOT RESET THE DATE GROUP
- FULL ORDER TIMESTAMPS REMAIN IN THE PRODUCTION DATABASE
- CHRONOLOGICAL SORTING IS UNCHANGED
- SAME-DAY TIME SORTING IS UNCHANGED
- GOOGLE SHEET ORDER-ID DEDUPLICATION IS UNCHANGED
- LOCAL UPLOAD HISTORY IS NOT USED
- EXISTING GOOGLE SHEET HISTORY WAS NOT MODIFIED
- THE EXISTING SINGLE-DAY UPLOAD FLOW IS UNCHANGED
- THE RECENT SEVEN-DAY UPLOAD FLOW IS UNCHANGED EXCEPT FOR DATE DISPLAY
- SERVICE ACCOUNT AUTHENTICATION IS UNCHANGED
- OAUTH FALLBACK IS UNCHANGED
- PRODUCT EXCEL IS UNCHANGED
- PDF EXPORT IS UNCHANGED
- PRODUCTION DATABASE WAS NOT MODIFIED
- MIGRATION REMAINS 17
- NO PRODUCTION GOOGLE SHEET WRITE
- NO PRODUCTION SHEET DATA WAS CLEARED
- NO REAL RECENT-SEVEN-DAY UPLOAD
- NO REAL MANUAL UPLOAD
- USER DIRTY AND UNTRACKED FILES WERE PRESERVED
- NOT PUSHED
