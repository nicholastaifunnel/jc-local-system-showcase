# 1688 订单 5126829302445006438 打印规格重复 W 修复报告

## 1. 版本、目标与修改范围

1. 开始 HEAD：`83ccab7bc6abc61a461d1bdda7d91643d8960038`
2. 开始分支：`master`
3. 完成 HEAD（功能代码、自动测试与生产数据复核完成，报告提交前）：`b22d0768ee54fd945dc1f7799867fa5183b4256b`
4. 实现 Commit：`b22d0768ee54fd945dc1f7799867fa5183b4256b`
5. 实现 Commit message：`fix: tolerate duplicated W in 1688 print specifications`
6. 报告 Commit：本文件由独立的 `docs: record collector duplicated print unit fix` 提交；最终交接记录该提交的实际 SHA。Git 提交无法在自身内容中嵌入自身最终 SHA。
7. 目标订单：`5126829302445006438`
8. 修改范围：仅限 Collector 打印页 expected/detected 商品的规格成对比较、product matcher、打印诊断、脱敏 fixture 与对应测试。

没有修改 `lib/pdf-parser-core.ts`、JC 商品导入、PDF 重新核对、一键修复、PDF validator、图片下载、扫描、eligible 状态、队列排序、系统订单编号、数据库 schema、Migration、状态颜色、Google Sheets、Formal Export、Hotsnet 或依赖。

## 2. 真实脱敏证据与两项商品结果

- expected 商品数量：`2`
- detected 打印商品数量：`2`
- 修复后 matcher：`2 / 2`
- 修复后打印诊断：`mismatchReasons = []`
- 不再产生：`EXPECTED_PRODUCT_NOT_FOUND`
- 因商品匹配产生的 `PRODUCT_ORDER_MISMATCH` 消失

| ordinal | itemCode | productTitle | quantity | expected raw specification | detected print raw specification | 结果 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `G276001`，一致 | `汉堡小夜灯台灯创意可爱生日礼物女卧室睡眠灯学生宿舍桌面儿童节`，一致 | `10`，一致 | `灯光颜色: 汉堡灯 光源功率: 1.6W` | `灯光颜色：汉堡灯 光源功率：1.6WW` | `MATCHED_WITH_PRINT_ARTIFACT_NORMALIZATION` |
| 2 | `H581001`，一致 | `学生便携小型姨妈巾月事包大容量高颜值零钱包杂物包卫生巾收纳包`，一致 | `15`，一致 | `颜色: 蓝色格纹收纳包` | `颜色：蓝色格纹收纳包` | 普通严格 `MATCHED` |

第一项现有正式标准化后的比较值：

- expected：`灯光颜色:汉堡灯光源功率:1.6w`
- detected print：`灯光颜色:汉堡灯光源功率:1.6ww`

第二项不需要特殊规则；它继续通过原有 Unicode、冒号、空白与大小写标准化后的普通严格比较。

精确根因：

`PRINT_SPEC_DUPLICATED_TRAILING_W`

目标打印页并不缺商品。商品数量是 2 / 2；两项货号、名称和数量一致；唯一第一项差异是 expected `1.6W` 与打印值 `1.6WW`。

## 3. Pair-aware 规格比较规则

新增 Collector 打印比较专用 helper：`comparePrintSpecifications(expected, detectedPrint)`。

比较顺序：

1. 两边分别执行现有正式标准化：NFKC、严格 `--` 空规格 comparable 处理、中文/英文冒号处理、Unicode 空白处理、trim 效果与现有大小写处理。
2. comparable 完全相等时，普通严格匹配，`comparisonAdjustment = null`。
3. 只有普通比较失败时，才检查 expected 中的 `数字或小数 + 单个 W`。
4. 只构造在该 expected `W` 的完全相同位置再插入一个 `W` 的打印侧候选。
5. 构造后的整个字符串必须与 detected comparable 完全相等。
6. itemCode、productTitle 与 quantity 仍须一致；使用特殊规则时 itemCode 两边还必须明确存在。
7. 成功时记录 `comparisonAdjustment = PRINT_DUPLICATED_TRAILING_W`。

允许：

- expected `1.6W`，detected print `1.6WW`
- expected `灯光颜色: 汉堡灯 光源功率: 1.6W`，detected print `灯光颜色：汉堡灯 光源功率：1.6WW`

继续失败：

- `1.6W` / `1.5WW`
- `1.6W` / `1.6WWW`
- `1.6W` / `1.6V`
- `1.6W` / `1.6W红色`
- `型号W` / `型号WW`
- `20mm` / `20m`
- `20mm` / `20mmm`
- `型号WW` / `型号W`
- expected `1.6WW` / detected print `1.6W`
- 货号、名称、数量、商品数量或 ordinal 规则的任何真实冲突

没有添加全局重复字母折叠，也没有使用 `value.replace(/(.)\1/g, "$1")`。`mm`、`cc`、`LL`、`XXL`、合法 `WW` 型号和其它重复字母都不会被折叠。规则是非对称的，只接受打印侧从单个测量单位 `W` 多出恰好一个 `W`。

## 4. Raw、comparable 与诊断

原始事实没有被覆盖：

- `expected specificationRaw = 灯光颜色: 汉堡灯 光源功率: 1.6W`
- `detected specificationRaw = 灯光颜色：汉堡灯 光源功率：1.6WW`
- detected `specificationComparable = 灯光颜色:汉堡灯 光源功率:1.6WW`
- `comparisonAdjustment = PRINT_DUPLICATED_TRAILING_W`
- `comparisonNotes = [PRINT_DUPLICATED_TRAILING_W]`
- `matchResult = MATCHED_WITH_PRINT_ARTIFACT_NORMALIZATION`

普通商品 signature 和全局规格 normalizer 没有被放宽。matcher 先要求标题、规格比较结果、数量以及现有货号规则成立；特殊 W 分支额外要求两边货号明确存在并相等。规格验证没有删除，诊断仍能审计 raw 值与 pair-aware adjustment。

## 5. 严格页面、PDF、图片、Retry 与编号规则

- 商品数量验证保持启用。
- 商品 ordinal 和现有 split-template 顺序映射规则保持不变；ordinal 缺口继续阻断。
- itemCode、productTitle、quantity 与真实 specification 冲突继续阻断。
- 额外商品、缺少商品与歧义匹配继续阻断。
- 正确订单号、登录页、验证码、1688 错误页、页面稳定、商品表、合计与实付款检查没有改变。
- PDF 生成与 PDF validator 没有修改或放宽；0 bytes、空白、错误订单号、商品不完整继续失败。
- 合法多页 PDF、跨页商品与 split table 回归继续通过。
- 图片规则没有修改。目标单现有 2 / 2 成功图片会由原 Retry 逻辑验证并复用。
- Retry、Review、phase recovery 和防重复发布规则没有修改。
- PDF 成功后才允许分配系统订单编号；失败仍不占编号。
- oldest-first、seven-day、eligible 状态、扫描顺序、处理顺序、reset:data、reset:zero、永久编号和状态颜色均未修改。

## 6. 脱敏 fixture

新增：

`tools/1688-order-collector/tests/fixtures/duplicated-print-w.ts`

fixture 只含完成匹配所需的商品事实、目标订单号、合成 `example.test` 图片 URL 与非敏感文件名。没有买家姓名、电话、地址、物流号、原始私人 HTML、真实 PDF、真实图片、Cookie、Profile 或 secret。

fixture 明确验证：

- 两项商品全部匹配；
- 第一项只通过受控重复 W 规则匹配；
- detected raw `1.6WW` 保留；
- 诊断记录 `PRINT_DUPLICATED_TRAILING_W`；
- 第二项继续普通严格匹配；
- detectedProductCount 保持 `2`；
- `EXPECTED_PRODUCT_NOT_FOUND` 与 `PRODUCT_ORDER_MISMATCH` 不再出现。

## 7. 自动测试与构建结果

| 检查 | 结果 |
| --- | --- |
| pair-aware specification comparison targeted Unit | PASS |
| print product matcher targeted Unit | PASS |
| print diagnostics targeted Unit | PASS |
| 目标两项商品 page validation Integration | PASS |
| Collector Unit | PASS，18 files / 246 tests |
| Collector Integration | PASS，6 files / 95 tests |
| Collector Playwright | PASS，15 tests |
| Collector lint | PASS，0 errors / 0 warnings |
| Collector typecheck | PASS |
| Collector build | PASS |
| 根项目 Unit | PASS，55 files / 402 tests |
| 根项目 Integration | PASS，41 files / 236 tests |
| 根项目 typecheck | PASS |
| 根项目 lint | PASS，0 errors；321 条既有 warning，主要来自开始时已有的 untracked `.playwright-cli` traces，本次文件无 lint warning |
| 根项目 Next 16.2.10 build | PASS |
| `git diff --check` | PASS |

上述套件覆盖或冻结：print-page parser、product matcher、print diagnostics、PDF generation/validation、0-byte/blank/wrong-order/incomplete-product PDF、合法多页 PDF、split table、Retry、Review、phase recovery、图片复用、失败不占编号、防重复发布、相同订单不生成两个系统订单、oldest-first、seven-day、eligible 状态、扫描/处理顺序、folder actions、reset:data、reset:zero、永久编号、状态颜色，以及 JC/Google Sheets/Formal Export/Hotsnet 隔离规则。

测试中的 PDF 与浏览器流程全部使用临时目录、合成数据和本地 Fake 1688。没有访问真实 1688，也没有生成目标订单的真实 PDF。

## 8. 正式 JC DB 只读证据

路径：`C:\jc-local-system\data\jc-local.db`

| 字段 | 开始 | 全部测试后 | 实现提交后 |
| --- | --- | --- | --- |
| size | `4710400` | `4710400` | `4710400` |
| mtime UTC | `2026-08-02T09:56:38.649Z` | 相同 | 相同 |
| SHA256 | `0641fa08f8b5fbd9bce253299a8c67f0b50bfe1830479cdc447d4effa4f4bc4f` | 相同 | 相同 |
| integrity_check | `ok` | `ok` | `ok` |
| foreign_key_check | `0` | `0` | `0` |
| user_version | `0` | `0` | `0` |
| Orders | `498` | `498` | `498` |
| Products | `1823` | `1823` | `1823` |

正式 JC DB 完全不变。

## 9. Collector 正式 DB 只读证据

路径：`C:\jc-local-system\data\1688-order-collector\collector.db`

Collector 正在被现有进程占用，因此按授权使用 size、mtime 与逻辑指纹，不尝试停止进程或复制数据库。开始、全部测试后和实现提交后三次结果完全一致：

| 字段 | 三次一致值 |
| --- | --- |
| size | `2289664` |
| mtime UTC | `2026-08-03T07:17:38.242Z` |
| logical SHA256 | `2c9d3c46dad6a1e8218d18a5ba48452d9df656336d87c65c1cf72a4dad28e51e` |
| order count | `135` |
| allocation count | `101` |
| processed history count | `0` |
| target revision | `1` |
| target collection status | `REVIEW_REQUIRED` |
| target product / image count | `2 / 2` |
| target PDF status | `FAILED` |
| target manifest status | `COMPLETE` |
| target complete | `0` |
| target manual ignored | `0` |
| target last_error | `PRINT_PAGE_STRUCTURE_UNKNOWN` |
| latest inner PDF failure | `PRINT_PAGE_STRUCTURE_UNKNOWN:PRODUCT_ORDER_MISMATCH` |
| target retry-run count | `2` |
| target system allocation count | `0` |

Collector DB 没有被修改；目标状态、错误、retry 次数、allocation 和 processed history 均未改变。

## 10. 操作边界与交付检查

1. 是否真实 Retry：否。
2. 是否真实收集或只扫描：否。
3. 是否生成真实 PDF：否。
4. 是否下载真实图片：否。
5. 是否分配系统订单：否。
6. 是否发布系统订单：否。
7. 是否修改 Collector DB：否。
8. 是否修改正式 JC DB：否。
9. 是否 JC Import：否。
10. 是否 Google Sheets：否。
11. 是否 Formal Export：否。
12. 是否 Hotsnet：否。
13. 是否 Push：否。
14. 用户开始时已有 dirty / untracked 文件：全部保留，未暂存、未覆盖、未清理、未 stash。

## 11. 对需求清单的逐项结论

1. 开始 HEAD：已记录。
2. 完成 HEAD：已记录。
3. Commit：已记录。
4. 目标订单：已记录。
5. expected 商品数量：`2`。
6. detected 商品数量：`2`。
7. 两项货号：`G276001`、`H581001` 均一致。
8. 两项名称：均一致。
9. 两项数量：`10`、`15` 均一致。
10. 第一项原始规格：已保留 `1.6W`。
11. 第一项打印规格：已保留 `1.6WW`。
12. 第二项：普通严格匹配。
13. 精确根因：`PRINT_SPEC_DUPLICATED_TRAILING_W`。
14. pair-aware 规则：只允许 expected 单 W / detected print 双 W 且整串删除一个打印侧 W 后完全一致。
15. 未使用全局重复字母折叠，因为它会破坏合法 `mm`、`LL`、`XXL`、`WW` 等真实值。
16. 允许的 W 差异：只允许明确数字或小数测量值后的打印侧恰好多一个 W。
17. 相似但不精确的数值、单位、后缀、三 W、反向差异与非测量型号继续失败。
18. raw 值：保留。
19. 诊断 adjustment：`PRINT_DUPLICATED_TRAILING_W`。
20. matcher：在正常严格规格比较失败后调用受控成对比较；其它事实仍严格。
21. 是否删除规格验证：否。
22. 真实规格冲突测试：全部继续失败。
23. PDF 校验是否改变：否。
24. 图片规则是否改变：否。
25. Retry 规则是否改变：否。
26. 编号规则是否改变：否。
27. 状态颜色是否改变：否。
28. 脱敏 fixture：已新增。
29. Unit：PASS。
30. Integration：PASS。
31. Playwright：PASS。
32. PDF 测试：PASS。
33. Retry 测试：PASS。
34. oldest-first：PASS，未改变。
35. seven-day：PASS，未改变。
36. 正式 JC DB：三次证据完全一致。
37. Collector DB：未修改，三次逻辑指纹完全一致。
38. 真实 Retry：未执行。
39. 真实 PDF：未生成。
40. 真实图片：未下载。
41. 系统订单：未分配。
42. Google Sheets：未执行。
43. Formal Export：未执行。
44. Hotsnet：未执行。
45. Push：未执行。
46. 用户 dirty / untracked：全部保留。

## 12. 最终明确结论

THE TARGET PRINT PAGE CONTAINS BOTH EXPECTED PRODUCTS

ITEM CODES MATCH

PRODUCT TITLES MATCH

QUANTITIES MATCH

THE SECOND PRODUCT MATCHES WITHOUT SPECIAL NORMALIZATION

THE ONLY FIRST-PRODUCT MISMATCH WAS 1.6W VERSUS THE PRINT VALUE 1.6WW

THE DUPLICATED PRINT-SIDE W IS ACCEPTED ONLY THROUGH A PAIR-AWARE EXACT COMPARISON RULE

GLOBAL DUPLICATE-LETTER COLLAPSING WAS NOT ADDED

RAW PRINT SPECIFICATION VALUES ARE PRESERVED

REAL SPECIFICATION DIFFERENCES STILL FAIL

MM AND OTHER LEGITIMATE DOUBLE-LETTER VALUES ARE NOT COLLAPSED

PRODUCT COUNT VALIDATION REMAINS ENABLED

PRODUCT ORDER VALIDATION REMAINS ENABLED

ITEM CODE VALIDATION REMAINS ENABLED

PRODUCT TITLE VALIDATION REMAINS ENABLED

QUANTITY VALIDATION REMAINS ENABLED

SPECIFICATION VALIDATION WAS NOT REMOVED

PDF VALIDATION WAS NOT RELAXED

LOGIN DETECTION REMAINS ENABLED

CAPTCHA DETECTION REMAINS ENABLED

ERROR PAGE DETECTION REMAINS ENABLED

SUCCESSFUL IMAGES WILL BE REUSED

FAILED ORDERS STILL DO NOT CONSUME SYSTEM ORDER NUMBERS

OLDEST-FIRST IS UNCHANGED

SEVEN-DAY FILTER IS UNCHANGED

ELIGIBLE STATUS RULES ARE UNCHANGED

REVIEW AND RETRY RULES ARE UNCHANGED

SYSTEM ORDER NUMBERING IS UNCHANGED

STATUS COLORS ARE UNCHANGED

JC LOCAL SYSTEM IS UNCHANGED

GOOGLE SHEETS IS UNCHANGED

FORMAL EXPORT IS UNCHANGED

HOTSNET IS UNCHANGED

PRODUCTION DATABASES WERE NOT MODIFIED

NO REAL RETRY

NO REAL PDF GENERATION

NO REAL IMAGE DOWNLOAD

NOT PUSHED

## 最终状态

`READY_FOR_USER_SINGLE_ORDER_PDF_RETRY`
