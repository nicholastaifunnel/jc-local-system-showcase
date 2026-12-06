# 1688 Order Collector 实施报告

证据等级：**CODE AND TESTS REVIEWED — VERIFIED**

## 2026-07-23：永久递增“系统订单 N”正式输出

### Git、范围与输出契约

1. 实际开始 HEAD：`32c423f`（`fix: enforce collector scope and download real images`）。
2. 实际完成 HEAD：本报告随最终提交写入；精确 commit hash 记录在最终回复，Git 对象不能在自身内容中引用最终 hash。
3. Commit message：`feat: store collected orders in numbered folders`。
4. 本轮修改 Collector 配置、独立数据库、完成流程、正式输出模块、UI、reset 保护、Fake、测试、README 和本报告；正式 JC importer 未修改。
5. 正式输出根目录固定为 `C:\Users\HP\Desktop\JC SYSTEM 订单\系统订单`，可用明确环境变量 `SYSTEM_ORDER_ROOT` 在隔离测试中替换。
6. 每笔新成功订单发布为 `系统订单 N`；N 从 1 开始、不补零、只递增、不回收缺号。
7. 永久索引位于正式输出根目录的 `.jc-system-order-index.json`；Collector 独立数据库同时保存 order number、system order number、folder name、allocation time、status 和 fingerprint 镜像。
8. 编号不能只扫描当前目录，因为用户可能移走已完成文件夹；下一号码取索引、Collector DB、现存合规目录和 pending 恢复记录的最大值再加 1。
9. 首次没有索引时，只识别 `^系统订单 ([1-9]\d*)$`，以现存最大合规编号初始化；缺号、`01`、`001` 或相似异常名称不会被使用或自动修改。
10. 文件夹被移动或父目录变空后，索引和 DB 仍保留历史最大分配值，因此不会重新使用旧号码。
11. 普通 `reset:data` 不删除 `system_order_allocations`、账号绑定、Profile、永久索引或正式系统订单文件夹；隔离 reset 测试验证编号继续递增。
12. 同一 1688 订单复用原 system order number；文件夹被移走时保持已收集事实并显示“文件夹已移动或未找到”，不会重复下载或另分新号。
13. 图片、PDF 或 Manifest 未完成的订单不会分配号码；失败订单不会消耗下一个号码。
14. Allocation 只在全部数字图片、PDF 和外部 Manifest 已完成并验证后发生。

### 并发、原子发布与恢复

15. 每次分配取得独立 sequence lock；同一输出根目录不能并发取得相同号码，stale lock 只在原进程已不存在时恢复。
16. 完整 staging 先进入 `.系统订单 N.pending-{runId}`，再次验证一份 PDF、连续 `1.ext…N.ext`、可解码图片和无额外文件后，才原子重命名为最终目录。
17. 跨卷无法直接移动时使用复制、关闭、完整验证和最终发布的安全后备；只有正式目录验证成功后才移除内部 staging 重复副本。
18. 进程若在最终目录建立后、索引写入前中断，下次会从实际目录及 PDF basename 恢复 allocation，并把恢复事实补回索引和 Collector DB。
19. 现有最终目录绝不覆盖、合并或删除；索引、DB 和实际目录声称不同订单时以 `SYSTEM_ORDER_ALLOCATION_CONFLICT` 安全阻断。
20. 最终 `系统订单 N` 目录只包含一份 PDF 和数字图片 `1.ext…N.ext`，可直接交给现有 JC subfolder import。
21. Manifest 继续位于 Collector 独立 `metadata`，不会进入正式导入目录。

### UI 与用户操作

22. Collector 顶部显示正式输出根目录、下一个系统订单、累计已分配数、内部临时资料大小和正式系统订单资料大小。
23. 主要按钮为“打开系统订单文件夹”；旧 staging 入口保留为诊断入口。
24. 订单表显示系统订单编号和文件夹状态；完成提示包含 `系统订单 N` 与实际路径。
25. 旧的已完成资料不会被本轮自动搬移或重新编号；新规则只应用于修改完成后的新成功收集。

### 测试与 Gates

26. Collector Unit：7 files / 125 tests PASS，覆盖空目录、最大值、缺号、异常名称、索引/DB/目录合并、失败不耗号、复用、fingerprint 变化、冲突、pending 恢复、sequence lock、损坏索引恢复及 reset 保留。
27. Collector Integration：4 files / 62 tests PASS，覆盖连续 1–3、全部移走后 4、reset 后 5、失败后仍使用 6、同订单复用、崩溃恢复和 DB 镜像修复。
28. Collector Playwright：9 tests PASS；完整 UI 流程在隔离临时输出根目录验证连续编号、移动、reset、失败不耗号、重试和正式目录内容。
29. 主系统定向回归：Unit 9 files / 84 tests PASS；Integration 5 files / 41 tests PASS，覆盖 source-image reconciliation、subfolder import、PDF/完整名称规格、Product Pool、Receiving、Google Sheets fake 和 Hotsnet fake。
30. Collector lint、typecheck、build：PASS；Collector 完整 `verify`：PASS。
31. 主系统 lint：PASS，0 errors，保留 321 个既有 warnings；主系统 typecheck、production build：PASS。
32. `git diff --check`：PASS。

### 正式资料只读证据

33. 真实父路径只读结果：路径存在；合规 `系统订单 N` 文件夹 0；最大编号 0；异常名称 0；索引不存在；若现在启用，下一笔预计为 `系统订单 1`。
34. 自动测试全部使用临时 `SYSTEM_ORDER_ROOT`；没有在用户桌面正式订单根目录创建文件夹、索引、PDF、图片或其他测试文件。
35. 正式 JC DB 开始与结束一致：size 3,551,232；mtime UTC `2026-07-22T06:34:43.6997160Z`；SHA256 `54EE0D9E2624714059F6532554EEFB109F7D533431DB29B6A72A41E221D6F1C5`；migration 17；integrity `ok`；foreign key errors 0。
36. 未执行正式 JC Import、Migration 或 Backfill。
37. 未访问或写入 Google Sheets；未执行 Formal Export；未访问 Hotsnet。
38. 未 push。用户原有 dirty/untracked 文件均保留且不纳入本次提交。
39. 用户下一步测试：保持正常登录，点击“测试收集 1 单”；成功后检查正式根目录首次出现 `系统订单 1`，目录内只有一份订单 PDF 与 `1.ext…N.ext`，页面下一个编号变为 `系统订单 2`。

### 本轮明确结论

- **SYSTEM ORDER ROOT IS `C:\Users\HP\Desktop\JC SYSTEM 订单\系统订单`**
- **SUCCESSFUL ORDERS CREATE 系统订单 N FOLDERS**
- **NUMBERING STARTS AT 1**
- **NUMBERING NEVER REUSES OLD NUMBERS**
- **MOVED FOLDERS DO NOT RESET THE SEQUENCE**
- **EMPTY PARENT FOLDER DOES NOT RESET THE SEQUENCE**
- **COLLECTOR RESET DOES NOT RESET THE SEQUENCE**
- **EXISTING MAX NUMBER IS RESPECTED**
- **GAPS ARE NOT REUSED**
- **FAILED ORDERS DO NOT CONSUME NUMBERS**
- **THE SAME 1688 ORDER REUSES ITS EXISTING NUMBER**
- **FINAL FOLDER CONTAINS ONE PDF AND 1.EXT TO N.EXT ONLY**
- **MANIFEST REMAINS OUTSIDE THE IMPORT FOLDER**
- **FINAL FOLDERS ARE DIRECTLY JC IMPORT COMPATIBLE**
- **TESTS USED AN ISOLATED TEMPORARY ROOT**
- **NO TEST FILES WERE WRITTEN TO THE USER DESKTOP ORDER ROOT**
- **PRODUCTION DB UNCHANGED**
- **NO REAL JC IMPORT**
- **GOOGLE SHEETS UNCHANGED**
- **FORMAL EXPORT UNCHANGED**
- **HOTSNET UNCHANGED**
- **NO MIGRATION**
- **NOT PUSHED**

最终状态：**READY_FOR_USER_NUMBERED_SYSTEM_ORDER_FOLDER_TEST**

## 2026-07-23：最近 7 天边界、严格单笔与真实图片端到端验收

### Git、范围与根因

1. 实际开始 HEAD：`401a93c`（`fix: complete collector test flow and reset state`）。
2. 实际完成 HEAD：本报告随最终提交写入；精确 commit hash 记录在最终回复，Git 对象不能在自身内容中引用最终 hash。
3. Commit message：`fix: enforce collector scope and download real images`。
4. 本轮修改 Collector 的扫描、单笔执行、图片/PDF识别、UI、Fake、测试、README 和本报告；正式 JC importer 未修改。
5. 旧订单会扫描到 2026-06-23，是因为旧 `scanRecent()` 在判断 `orderTime >= cutoff` 之前就对页面解析出的每一笔订单执行 `upsertSummary()`。
6. 因此，整页停止和缓冲页虽然控制了“何时停止翻页”，却没有控制“哪些订单可以持久化”；旧 COMPLETED/CLOSED 也被写入 `collector.db` 并出现在 UI。
7. 现在先冻结本轮开始前的历史待追踪集合，再逐订单判断时间。只有最近 7 天订单才写入、计数和进入候选。
8. 超期普通订单仅增加“缓冲页读取但未保存”计数，不建立 order、不更新 lastCheckedAt、不进入 UI 或下载计划。
9. 唯一超期例外是本轮开始前已存在且仍属于 WAITING_PAYMENT、WAITING_SHIPMENT、PARTIALLY_SHIPPED、REFUND_REVIEW、UNKNOWN 的历史订单。
10. 清空状态后，历史待追踪集合、orders、order_revisions、runs 和 events 均为 0。
11. “测试一单”过去以成功收集数 `collected` 作为停止条件；首单失败时计数仍为 0，所以 worker 会继续处理下一笔。
12. 现在候选层先按时间新到旧筛选并 `slice(0, 1)`，执行层另设 `maxCollectOrders = 1`，按“尝试数”而不是“成功数”限制 worker。
13. 第一笔成功、已存在、失败或需检查后都立即退出循环；Fake 已验证首单失败不会触及第二笔，真实 run 也只产生一个 order revision。

### IMAGE_CONTENT_TYPE_INVALID 与真实图片

14. 真实根因不是 CDN 返回错误 Content-Type。旧的宽泛选择器 `[class*="main"] img` 先匹配到页面顶部 Alibaba Logo，随后又优先采用其链接目标，实际请求得到 HTML 页面并触发 `IMAGE_CONTENT_TYPE_INVALID`。
15. 真实成交快照主图位于 `.img-wrap img`；选择器现已使用明确主图白名单，并按 currentSrc、srcset、link、src、lazy、CSS 的受控顺序解析。
16. 下载使用同一个 persistent Chromium BrowserContext 的 `context.request`，继承登录 Session。
17. 请求带当前快照页 Referer；Fake 覆盖 Cookie 必须存在与 Referer 必须存在两类场景。
18. 真实 HTTP Content-Type：`image/jpeg`；真实响应没有 redirect。
19. 真实文件格式：JPEG；最终文件名为 `1.jpg`。
20. 文件头 magic bytes 验证为 JPEG，未只依赖 URL 后缀或 HTTP header。
21. Sharp 解码通过，真实尺寸 1024 × 1024，文件 215,990 bytes。
22. Content-Type 为 octet-stream、缺失或与实际格式不一致时，只有 magic bytes 和解码都成功才接受并记录 `IMAGE_CONTENT_TYPE_HEADER_MISMATCH_WARNING`；HTML、JSON、XML 仍拒绝。
23. 图片、PDF、Manifest 状态独立记录；图片失败不会覆盖已完成 PDF，订单只有在全部图片、PDF、Manifest 和完整性检查通过后才 COMPLETE。

### Fake 与真实端到端验收

24. Fake 完整流程通过，覆盖同页新旧订单、缓冲页不持久化、旧 COMPLETED/CLOSED 排除、预存历史待发货复查、严格一单成功/失败、BrowserContext Cookie/Referer、redirect 登录页、HTML/JSON、octet-stream、缺失 header、JPEG/PNG/WebP、Logo-before-main、protocol-relative URL、PDF独立状态和 reset。
25. 已获用户授权并使用现有登录 Profile 执行一笔真实 1688 端到端收集；不是 Fake 代替。
26. 真实扫描结果为最近 7 天 79 笔、缓冲读取但未保存 221 笔、历史待追踪 0；目标订单在最近 7 天内且状态为 READY_TO_COLLECT。
27. 运行模式为 one-order，目标 1、已选择 1、当前处理 1/1；只尝试一笔，run 最终为 COMPLETED，没有继续 COLLECTING。
28. 目标订单有 1 个真实商品行，下载 1 张图片 `1.jpg`；图片可解码且 ordinal 与商品顺序一致。
29. 真实 PDF 为 175,596 bytes、1 页、有文字层；订单号与商品验证通过。真实打印页包含多个布局表格，现改为按“货品名称/规格/数量/单价”表头锁定商品表；PDF 文字匹配会做 NFKC 与布局空白归一化。
30. staging 目录只有一份 PDF 和一张数字图片，外部 metadata Manifest 为 COMPLETE；未修改的 `planSourceImageMapping` 将该图片映射为 ordinal 1、reason `numeric_exact`。
31. Fake 危险交易按钮点击次数 0；真实流程只使用白名单内的订单详情、商品快照和打印详情入口，未点击任何交易写操作，也未点击打印页“打印”按钮。

### 测试与 Gates

32. Collector Unit：6 files / 111 tests PASS。
33. Collector Integration：3 files / 59 tests PASS。
34. Collector Playwright：8 tests PASS。
35. 主系统定向回归：Unit 4 files / 44 tests PASS；Integration 4 files / 38 tests PASS，覆盖 source-image reconciliation、subfolder import、完整名称规格、Product Pool/Receiving、Google Sheets fake 和 Hotsnet fake。
36. Collector lint、主系统 lint：PASS；主系统 lint 为 0 errors，并保留 321 个既有 warning。
37. Collector 与主系统 typecheck：PASS。
38. Collector 与主系统 build：PASS。
39. `git diff --check`：PASS。

### 真实测试后的安全清理

40. 清理前：orders 79、order_revisions 1、runs 1、events 1；staging 2 files / 391,586 B；metadata 1 file / 1,349 B；partial、failures、runtime、logs 均为 0；stale lock 1 file / 5 B。
41. 使用现有 `reset:data -- --confirm` 对固定 Collector 根目录执行一次事务性清理；没有手工删除或触碰 Profile。
42. 清理后 orders / order_revisions / runs / events：全部 0。
43. 清理后 staging / metadata / partial / failures / runtime / logs / locks：全部 0 files / 0 B。
44. activeRun / runId：null；管理状态：READY；订单列表 0 行。
45. lastScan：null。
46. recentError / lastError / pauseReason：null。
47. Profile 保留；清理后只读打开真实订单页，登录状态为已验证且无验证码。
48. 账号绑定保留；当前非敏感账号标识与既有 bound_account_id 一致，报告不记录实际标识。
49. 正式 DB 开始与结束证据一致：size 3,551,232；mtime UTC `2026-07-22T06:34:43.6997160Z`；SHA256 `54EE0D9E2624714059F6532554EEFB109F7D533431DB29B6A72A41E221D6F1C5`；migration 17；integrity `ok`；foreign key errors 0。
50. 未执行正式 JC Import。
51. 未执行 Migration 或 Backfill。
52. 未访问或写入 Google Sheets。
53. 未执行 Formal Export。
54. 未访问 Hotsnet。
55. 未 push。
56. 用户下一步唯一测试：启动 Collector 后只点击“测试收集 1 单”；预期最近 7 天统计正常、只处理 1/1，并得到一份 PDF、`1.ext…N.ext` 和外部 metadata。

### 本轮明确结论

- **FULL FAKE FLOW PASSED**
- **ONE REAL 1688 ORDER END-TO-END TEST PASSED**
- **ONLY ONE ORDER WAS ATTEMPTED**
- **TEST FAILURE DOES NOT CONTINUE TO ANOTHER ORDER**
- **ONLY ORDERS WITHIN THE LAST 7 DAYS ARE DISCOVERED**
- **BUFFER PAGE OLD ORDERS ARE NOT PERSISTED**
- **OLD COMPLETED AND CLOSED ORDERS ARE NOT DISCOVERED**
- **ONLY PREVIOUSLY TRACKED UNFINISHED ORDERS MAY EXCEED 7 DAYS**
- **IMAGE_CONTENT_TYPE_INVALID ROOT CAUSE FIXED**
- **REAL IMAGE BYTES VERIFIED AND DECODED**
- **BROWSER SESSION AND REFERER HANDLED**
- **NUMERIC IMAGE NAMES 1.EXT TO N.EXT PRESERVED**
- **PDF STATUS IS INDEPENDENT FROM IMAGE STATUS**
- **DANGEROUS TRANSACTION CLICKS ZERO**
- **COLLECTOR TEST DATA CLEARED AFTER ALL TESTS**
- **ORDER LIST EMPTY**
- **STAGING EMPTY**
- **FAILURES EMPTY**
- **METADATA EMPTY**
- **NO ACTIVE RUN**
- **NO RECENT ERROR**
- **LOGIN PROFILE PRESERVED**
- **ACCOUNT BINDING PRESERVED**
- **PRODUCTION DB UNCHANGED**
- **NO REAL JC IMPORT**
- **GOOGLE SHEETS UNCHANGED**
- **FORMAL EXPORT UNCHANGED**
- **HOTSNET UNCHANGED**
- **NO MIGRATION**
- **NOT PUSHED**

最终状态：**READY_FOR_USER_1688_COLLECTOR_CLEAN_ONE_ORDER_TEST**

## 2026-07-23：完成登录判定、单单测试流程与干净状态交付

- 实际开始 HEAD：`c766ff0`
- 完成 HEAD：本报告所随提交，最终回复记录实际 hash
- Commit message：`fix: complete collector test flow and reset state`
- 根因：订单详情、商品快照和打印页轮询错误复用了订单列表的 `sessionState()`。真实内页可能没有昵称、退出登录按钮或订单列表卡，因此已登录页面被误判为 `LOGIN_EXPIRED`。
- 修复：订单列表继续使用完整账号与列表证据；详情、快照和打印页只在明确出现登录 URL、扫码／登录提示或验证码／风控文字时暂停。缺少账号昵称不再等同于掉线。
- 页面状态：`READY / LOGIN_REQUIRED / CAPTCHA_REQUIRED / PAGE_NOT_READY / STRUCTURE_UNKNOWN`；轮询间隔 1 秒，详情、快照和打印页各自使用独立 30 秒上限及错误码。
- 真实详情页兼容：支持当前 `air.1688.com/app/ctf-page/trade-order-detail/index.html` 的 Shadow DOM 与 class-based 商品结构，包括 `.order-table-goods`、`.sku`、`.order-table-number`、`.order-table-pay`、`.order-table-status` 和成交快照链接。
- 单单测试旧问题：旧循环会先处理 `WAITING_PAYMENT` 等历史追踪状态，导致测试单不一定是可收集订单。现在 `one-order` 只从 `READY_TO_COLLECT / COMPLETED / WAITING_REVIEW` 选择，且排除人工忽略订单。
- 没有可收集订单：正常完成并显示“没有符合收集条件的订单”；不下载、不暂停、不建立失败订单。
- 本地时间：订单时间、最近检查及上次扫描统一显示为 `Asia/Kuala_Lumpur` 的 `YYYY-MM-DD HH:mm:ss`，日期和时间分段且不换行；表格不显示原始 ISO UTC `Z`。
- Fake 完整端到端：105 unit、48 integration、8 Playwright E2E 全部通过；覆盖内页没有账号昵称、旧详情选择器失效、真实 class-based 详情、明确登录／验证码、无可收集订单、重启识别与账号切换阻断。
- Fake 危险按钮点击：0；打印页“打印”按钮点击：0。
- 真实 1688 只读验证：已使用现有持久 Profile 访问真实订单列表和一条可收集订单详情；列表识别 10 条、可收集 1 条，详情读取 1 个商品行、1 个成交快照链接和打印入口。仅打开并读取详情，没有打开快照、没有打开打印页、没有下载图片、没有生成 PDF、没有点击任何交易按钮。
- staging 兼容性：数字图片与一份 PDF 的既有契约不变；正式 importer 未修改。

### 安全清理工具

- 工具：`tools\1688-order-collector\reset-collector-data.bat`
- 默认：Dry Run，只显示数据库行数和各目录文件数／大小。
- 执行：显式 `--confirm`；只接受固定根目录 `C:\jc-local-system\data\1688-order-collector`。
- 防护：Collector 正在运行时拒绝；严格目标路径；单一数据库事务；清理后重新验证；重复执行幂等。
- 保留：`profile`、`bound_account_id`、`bound_account_name`、绑定与最近账号验证时间。
- 清理：orders、order_revisions、runs、events、last_scan_at、staging、metadata、partial、failures、runtime、logs 和 stale locks。

### 本次实际清理与验收

- 清理前 orders：300
- 清理前 order revisions：0
- 清理前 runs：3（最后一项为未完成 one-order run）
- 清理前 events：2（最近错误为 `LOGIN_EXPIRED`）
- 清理前 staging：0 文件 / 0 B
- 清理前 failures：2 文件 / 175,081 B
- 清理前 metadata：0 文件 / 0 B
- 清理前 partial：0 文件 / 0 B
- 清理前 logs：1 文件 / 142 B
- Dry Run：通过，没有删除。
- Confirm：通过；第二次 Confirm 也通过，证明幂等。
- Profile：保留；清理前后 `Local State` 标记 SHA256 一致，文件仍存在。
- 账号绑定：保留；绑定 ID 与名称的组合 SHA256 前后一致，报告不记录实际值。
- 清理后 orders / order_revisions / runs / events：全部 0。
- 清理后 staging / metadata / partial / failures / runtime / logs / locks：全部 0 文件、0 B。
- 清理后启动真实管理页只读验收：`READY`、runId 空、lastScanAt 空、lastError 空、pauseReason 空、订单表 0 行、staging 0 B、failures 0 B、账号仍显示已绑定。
- 验收后 Collector 已关闭，并再次清除 stale lock；没有活动 run。

### 本轮 Gates 与边界

- Collector lint：PASS
- Collector typecheck：PASS
- Collector build：PASS
- Unit：105 PASS
- Integration：48 PASS
- Playwright：8 PASS
- 主系统 smoke：unit 51 PASS；integration 58 PASS
- `git diff --check`：PASS
- 正式 DB：size `3,551,232`；mtime UTC `2026-07-22T06:34:43.6997160Z`；SHA256 `54EE0D9E2624714059F6532554EEFB109F7D533431DB29B6A72A41E221D6F1C5`；migration 17；integrity `ok`；foreign key errors 0。开始与结束完全一致。
- 未执行真实图片下载、真实 PDF 生成、正式 JC Import、Migration、Google Sheets、Formal Export、Hotsnet 或 Push。

最终状态：`READY_FOR_USER_1688_COLLECTOR_CLEAN_END_TO_END_TEST`

## 2026-07-23：每页 100 条与自适应等待优化

本轮开始 HEAD：`acb338d`（`fix: tolerate valid 1688 order time ordering`）。

本轮提交信息：`perf: optimize 1688 order page loading`。最终 commit hash 由提交后的执行报告记录；Git 对象无法在自身内容中引用最终 hash。

### 实现与真实调用链

1. 旧行为依赖页面默认 10 条；新行为在扫描前读取真实 `q-pagination`，优先切换到 100。
2. 真实 1688 分页组件位于 Shadow DOM。`q-select` host 的布局尺寸为 0，因此不能直接点击；现在只在最后一个可见分页范围内点击 `.q-select-selector`，再点击其 `q-select-option[value="100"]`，不会误点页面其他“100”。
3. 不通过 URL 拼接 `pageSize=100`；下一页也继续点击真实 `button.ui-page-next`，不直接修改 `page` 参数。
4. 页面入口导航只等待 HTTP navigation commit；DOM 是否可用由后续自适应轮询判断，避免页面已可读但 `DOMContentLoaded` 长时间不完成而被误判失败。
5. 统一 `pollUntil` 默认每 1 秒检查，30 秒为单轮最大值。条件提前满足立即返回，支持暂停 guard、AbortSignal、登录失效与验证码阻断。
6. 列表稳定条件包括：正确 URL/session、分页存在、页码、pageSize、订单卡数量、每张卡可读且 ID 唯一、订单 ID/数量签名连续两次一致。
7. pageSize 切换还保存切换前订单 ID；分页显示 100 但仍是旧 10 张卡片时继续等待，不会提前解析。Fake 使用明确 generation 证明小数据集已重绘；真实页必须看到订单 ID 集合变化或已知结果完整。
8. 100 最多选择两次并只刷新一次；仍无法确认时选择 50。50 也失败则 `PAGE_SIZE_100_NOT_CONFIRMED` 并暂停，不静默回到 10。
9. 下一页记录旧页订单 ID，点击后要求页码 +1、pageSize 保持、订单 ID 不同且连续两次稳定。第一次未确认时只允许再点一次；仍失败为 `NEXT_PAGE_NOT_CONFIRMED`。
10. 订单列表、详情、商品快照、打印页均使用最长 30 秒的自适应检查；图片 HTTP/流/解码最长 45 秒。详情只刷新一次，快照/打印页只重开一次。
11. 管理页显示 active pageSize（100 或安全降级 50）、等待步骤、实际秒数/最大秒数、页码、卡片数、是否刷新/降级及可执行恢复说明。
12. 100 卡扫描不缓存完整 DOM、不长期持有 ElementHandle；订单卡通过一次页面内提取生成必要对象。列表页 + 一个工作页的上限和严格串行下载保持不变。
13. 最近 7 天停止规则、整页判断、一页安全缓冲、相同时间合法、无效时间人工检查及历史未发货继续追踪均未改变。

### Fake、自动测试与真实只读证据

14. Fake 1688 具备 10/20/30/50/100 的真实范围下拉、Shadow DOM、分批 20→55→84→100、最终页 37、100 失败、50 降级、100/50 全失败、下一页首次失败/持续失败、旧页内容延迟、登录/验证码及结构异常。
15. Unit：4 files / 103 tests PASS；包含 fake clock 的立即完成、超时、AbortSignal、pause guard、旧 ID 延迟更新和 37 张最终页。
16. Integration：3 files / 43 tests PASS；包含 237 单、100/100/37 三页、100→50 降级、双失败暂停及下一页有限重试。
17. Playwright：7 tests PASS；覆盖 UI 当前 pageSize、降级、失败暂停、等待结果和原有一单流程。
18. Collector lint、typecheck、build：PASS。
19. 主系统定向回归 Unit：7 files / 65 tests PASS；Integration：6 files / 48 tests PASS。
20. 主系统 lint：0 errors（既有 ignored/untracked Playwright trace 等产生 warnings）；typecheck 与 build：PASS。
21. `git diff --check`：PASS。
22. 真实 1688 只读验证：真实 URL `air.1688.com/app/ctf-page/trade-order-list/buyer-order-list.html`；分页由 10 切到 100；旧 10 张卡未被误当稳定；第一页最终稳定并解析 100 张，约 10.3 秒；真实下一页到第 2 页并解析 100 张，约 6.2 秒；pageSize 保持 100；订单 ID 已变化；无降级、无 timeout。
23. 真实验证只打开订单列表、选择 100、读取两页并点击真实下一页；未打开订单详情、未点击商品、未下载图片、未生成 PDF、未执行任何交易动作。

### 本轮安全结论

- **DEFAULT ORDER PAGE SIZE IS 100**
- **REAL PAGE-SIZE CONTROL IS USED**
- **URL PAGE-SIZE HACK IS NOT USED**
- **REAL NEXT-PAGE CONTROL REMAINS ENABLED**
- **PAGE READINESS IS POLLED EVERY 1 SECOND**
- **PAGE LOAD TIMEOUT IS A MAXIMUM, NOT A FIXED DELAY**
- **READY PAGES CONTINUE IMMEDIATELY**
- **ORDER CARDS MUST BE STABLE ACROSS TWO CHECKS**
- **SLOW 20–30 SECOND PAGE LOADS ARE SUPPORTED**
- **PAGE SIZE 100 MAY SAFELY FALL BACK TO 50**
- **NO SILENT FALLBACK TO 10**
- **RETRIES ARE LIMITED**
- **NO INFINITE PAGE REFRESH**
- **LAST 7 DAYS STOP RULE UNCHANGED**
- **BUFFER PAGE RULE UNCHANGED**
- **HISTORICAL UNSHIPPED TRACKING UNCHANGED**
- **NUMERIC IMAGE NAMES 1.EXT TO N.EXT UNCHANGED**
- **COLLECTION REMAINS STRICTLY SERIAL**
- **PRINT PAGE BUTTON NOT CLICKED**
- **DANGEROUS TRANSACTION CLICKS ZERO**
- **NO REAL 1688 DOWNLOAD EXECUTED**
- **NO REAL JC IMPORT EXECUTED**
- **GOOGLE SHEETS UNCHANGED**
- **FORMAL EXPORT UNCHANGED**
- **HOTSNET UNCHANGED**
- **NO MIGRATION**
- **NOT PUSHED**

## 1. Git 与任务边界

1. 实际开始 HEAD：`53bd75c`（`fix: preserve order date groups during Sheets updates`）。
2. 实际完成 HEAD：本报告随最终 `feat: add standalone 1688 order collector` 提交一起写入；提交最终 hash 无法在同一个 Git 对象内自引用，精确 hash 记录在最终执行报告。
3. Commit：`feat: add standalone 1688 order collector`。
4. 修改范围：`.gitignore`、本报告、`tools/1688-order-collector/` 下的独立代码、测试、启动文件、README 和 package lock。
5. 未修改正式导入器、`lib/source-image-reconciliation.ts`、`app/import/page.tsx` 或 deterministic-parser-v11。
6. 未 push。
7. 未执行 Migration、Backfill、Formal Export、Google Sheets 写入或 Hotsnet 写入。
8. 未接入 JC 主导航、主页面或正式数据库。

## 2. 启动与独立资料

9. 安装：`C:\jc-local-system\tools\1688-order-collector\install.bat`。
10. 启动：`C:\jc-local-system\tools\1688-order-collector\start-1688-collector.bat`。
11. 页面：`http://localhost:3858`。
12. 端口：环境变量 `1688_COLLECTOR_PORT`，默认 `3858`；被占用时明确报错并停止，不随机换端口。
13. 已运行时再次执行启动文件：健康检查识别现有 Collector，只打开现有页面，不启动第二实例。
14. Profile：`C:\jc-local-system\data\1688-order-collector\profile`。
15. 独立 DB：`C:\jc-local-system\data\1688-order-collector\collector.db`。
16. staging：`C:\jc-local-system\data\1688-order-collector\staging`。
17. metadata：`C:\jc-local-system\data\1688-order-collector\metadata`。
18. partial、failures、runtime、locks、logs 均位于独立资料根目录，全部被 Git 忽略。

## 3. 登录、账号与单实例

19. 使用 `chromium.launchPersistentContext(userDataDir)`，不使用用户日常 Chrome Profile。
20. 首次未登录时页面显示“请在1688专用窗口完成扫码登录”，用户人工扫码；原用户触发的 run 会等待页面登录成功并继续。
21. Chromium Profile 持久化登录会话；Fake 1688 验证关闭并重开 context 后 Session 仍有效。
22. 绑定信息只保存可见账号名称、稳定非敏感标识、绑定时间和最近验证时间。
23. 当前账号与首次绑定标识不一致时抛出 `ACCOUNT_SWITCH_BLOCKED` 并暂停。
24. 登录失效和验证码标记 `LOGIN_EXPIRED` / `CAPTCHA_REQUIRED`，暂停并等待人工处理；未实现任何验证码或滑块绕过。
25. 进程锁保存 PID，第二个实时进程被阻断，失效 PID 锁可安全回收。
26. 同一 Collector BrowserContext 只保留订单列表页和一个复用工作页，订单和图片均严格串行。

## 4. 扫描、状态与幂等

27. 仅用户点击按钮后运行；没有 timer、cron、开机抓取或后台订单轮询。
28. 最近 7 天以 `Asia/Kuala_Lumpur` 解释订单时间。
29. 从全部订单第一页扫描，逐页验证新到旧排序；遇到整页均早于 cutoff 后再读一页安全缓冲。
30. 页内或跨页排序异常标记 `ORDER_SORT_UNKNOWN` 并暂停下载。
31. 每轮计划为“最近 7 天订单 + collector.db 历史未结束订单”。
32. 历史追踪状态：WAITING_PAYMENT、WAITING_SHIPMENT、PARTIALLY_SHIPPED、REFUND_REVIEW、UNKNOWN。
33. 可收集状态：READY_TO_COLLECT、COMPLETED、WAITING_REVIEW。
34. CLOSED 和 REFUND_COMPLETED 不下载；PARTIALLY_SHIPPED、REFUND_REVIEW、UNKNOWN 进入人工检查。
35. raw status 只从订单卡/详情状态字段读取；付款、关闭订单、确认收货等操作按钮不会被当作状态。
36. 列表与详情冲突时使用详情状态并记录 `STATUS_CONFLICT`。
37. 主键为 1688 order number；fingerprint 包含订单号、时间、标准状态和全部商品的顺序、标题、规格、数量、单价、商品状态。
38. fingerprint 不变且已完整时跳过；改变时增加 revision、记录 `ORDER_CHANGED` 并进入人工检查，不覆盖旧 revision。

## 5. 商品行、快照与数字图片规则

39. 商品行通过商品容器、链接、标题、规格、数量、价格和页面顺序识别，不只依赖 nth-child。
40. 运费、服务费、优惠、店铺、物流、推荐和售后文字不建立 ordinal。
41. 第一个真实商品行是 ordinal 1，第 N 个真实商品行是 ordinal N；中间失败不会使后续 ordinal 左移。
42. 进入商品链接后必须存在“货品快照/成交快照”可靠标志，否则 `SNAPSHOT_PAGE_NOT_CONFIRMED`。
43. 主图优先级：原始大图、最高有效 srcset、主图链接、src、lazy source；只取第一张主图，不截图、不裁切、不使用当前商品页。
44. 图片下载复用 BrowserContext request，并传递 Referer；验证 HTTP、Content-Type、非 HTML、Sharp 解码、宽高和 SHA256。
45. 低分辨率但确认是第一主图时保存并记录 `LOW_RESOLUTION_WARNING`。
46. 现有 JC canonical 图片契约为纯数字 basename 与 `pdf_item_index` 精确匹配。
47. Collector 直接输出 `1.ext`、`2.ext`、…、`N.ext`；从 1 开始，不补零。
48. 不生成 `01`、`001`、`item-001`、`product-001` 或含商品名/规格/订单号/UUID 的图片名。
49. 支持现有 JPG、JPEG、PNG、WebP；格式来自成功解码后的真实格式，不做无必要转换。
50. 同 ordinal 已有相同 hash 文件时跳过；相同 ordinal 出现不同扩展名或不同 hash 时阻断冲突。
51. 集成测试把 Collector 的 `1.jpg/2.png/3.webp/4.jpeg` 直接交给未修改的 JC `planSourceImageMapping`，四项全部得到 `numeric_exact`。

## 6. 打印版 PDF

52. 打印来源为 `/app/ctf-page/vm-seller-print/buyer-order-print.html?order_id={订单号}`。
53. 真实环境必须验证 host `air.1688.com`；Fake 测试只在显式 test base URL 下允许本地主机。
54. 验证 path、order_id、页面订单号、登录/验证码、订单详情单和商品表。
55. 打印页商品行数必须与详情商品行数一致，否则 `PRODUCT_ORDER_MISMATCH`，不得完整。
56. 不点击打印页面“打印”按钮，不操作 Chrome 原生打印预览、Destination 或 Save。
57. 优先 `page.pdf()`；失败时使用 Chromium CDP `Page.printToPDF`。
58. PDF 使用 A4、打印背景、CSS page size 和固定 margin，并在打印 media 中只隐藏打印操作按钮/回顶部控件。
59. PDF 验证 `%PDF`、最低大小、页数、文字层、目标订单号、非登录/验证码，以及每个商品标题。
60. 最终 PDF 使用稳定的 `{订单号}.pdf`；现有 importer 对 PDF basename 无固定要求。

## 7. 原子落盘、Manifest、恢复与空间

61. 文件先写 `partial/*.part`，fsync/close 后原子 rename；`.part` 永远不算成功。
62. 已验证图片/PDF幂等跳过；失败 ordinal 单独重试，后续 ordinal 保持原编号。
63. 只有全部图片、PDF、PDF验证、Manifest 和 staging shape 均成功才标记 `COLLECTED_COMPLETE`。
64. staging 每个完整订单目录只包含一份 PDF 和数字图片。
65. Manifest 位于 `metadata/{订单号}.manifest.json`，不在手动导入子目录。
66. Manifest 包含状态、fingerprint、revision、PDF hash/页数、商品行/图片映射、图片 hash/宽高和错误码。
67. Manifest/日志不保存 Cookie、token、密码、二维码、Local Storage、IndexedDB、电话或完整地址。
68. 管理页显示 staging/failures 空间；失败证据默认 14 天，先预览数量与空间、再使用 token 确认删除。
69. 暂停点位于串行步骤之间；恢复不会将 `.part` 视作成功，也不会无条件重下完整订单。

## 8. 管理页与点击白名单

70. 顶部显示登录、账号、Chromium、Collector、runId、上次扫描、范围与空间。
71. 提供开始、只扫描、测试一单、暂停、继续、重试失败、打开窗口/staging、日志清理、失败证据预览/确认。
72. 订单表显示订单号、时间、raw/normalized status、商品/图片/PDF/Manifest、完整性、错误与检查时间，并提供所需过滤器。
73. 订单级操作只有打开详情/本地目录、重试、重新扫描、人工忽略/取消忽略。
74. 点击白名单仅允许全部订单、下一页、订单详情、商品快照、打印订单详情、返回和关闭工作页。
75. 付款、批量付款、关闭订单、确认收货、退款、售后、再次购买、联系卖家、删除及打印页“打印”直接抛出 `DANGEROUS_CLICK_BLOCKED`。
76. Fake E2E 中危险交易按钮总点击次数为 0，打印页打印按钮点击次数为 0。

## 9. Fake 1688 与测试证据

77. Fake 覆盖未登录/登录持久化/账号切换、多页/7天内外、正常/异常排序、各状态、详情、多商品、快照/普通商品页、图片错误、打印页、错误 order_id、缺商品、登录、验证码和危险按钮计数。
78. Collector Unit：4 files，103 tests，PASS。
79. Collector Integration：3 files，43 tests，PASS。
80. Collector Playwright：7 tests，PASS。
81. Collector lint：PASS（0 errors）。
82. Collector typecheck：PASS。
83. Collector build：PASS。
84. `install.bat`：真实执行 PASS，npm audit 0 vulnerabilities，Chromium 安装命令成功，build 成功。
85. `start-1688-collector.bat`：现有实例复用验证 PASS。
86. 端口占用：验证输出“端口 3878 已被占用，Collector 已停止。”，PASS。
87. 主项目回归 Unit：PDF/image mapping、Product Pool、Hotsnet，共 27 tests，PASS。
88. 主项目 PDF Import Integration：7 tests，PASS。
89. Product Pool + Receiving Integration：5 tests，PASS。
90. Google Sheets fake：27 tests，PASS。
91. Hotsnet process integration：3 tests，PASS；独立 Hotsnet tool：28 tests，PASS。
92. 主项目 lint：PASS（0 errors；既有 Playwright trace 等产生 warnings）。
93. 主项目 typecheck：PASS。
94. 主项目 build：PASS。
95. `git diff --check`：PASS（无空白错误；仅提示工作区既有 CRLF 转换警告）。

## 10. 正式数据库保护

开始与结束证据一致：

- Size：`3,551,232`
- mtime UTC：`2026-07-22T06:34:43.6997160Z`
- SHA256：`54EE0D9E2624714059F6532554EEFB109F7D533431DB29B6A72A41E221D6F1C5`
- migration max：`17`
- `PRAGMA integrity_check`：`ok`
- `PRAGMA foreign_key_check`：`0`

Collector 与所有测试只使用独立/临时 DB、Profile、staging 和 Fake 1688。未打开正式 DB 写连接。

## 11. 实际执行声明

- **PRODUCTION DB UNCHANGED**
- **NO REAL 1688 BULK COLLECTION EXECUTED**
- **NO REAL JC IMPORT EXECUTED**
- **STANDALONE TOOL ONLY**
- **PERSISTENT 1688 PROFILE IMPLEMENTED**
- **SINGLE PROFILE INSTANCE LOCKED**
- **USER-TRIGGERED COLLECTION ONLY**
- **LAST 7 DAYS SCANNED**
- **HISTORICAL UNSHIPPED ORDERS REMAIN TRACKED**
- **CLOSED ORDERS EXCLUDED**
- **UNKNOWN STATUS BLOCKED**
- **PRODUCT SNAPSHOT PAGE REQUIRED**
- **FIRST SNAPSHOT MAIN IMAGE ONLY**
- **EXISTING NUMERIC IMAGE NAMING RULE REUSED**
- **PRODUCT 1 MAPS TO 1.JPG**
- **PRODUCT 2 MAPS TO 2.JPG**
- **PRODUCT N MAPS TO N.EXT**
- **NO DESCRIPTIVE IMAGE FILENAMES ADDED**
- **NO ZERO-PADDED 001 FILENAMES**
- **FORMAL IMAGE IMPORT CONTRACT UNCHANGED**
- **COLLECTOR OUTPUT IS DIRECTLY IMPORT-COMPATIBLE**
- **MANIFEST IS OUTSIDE THE IMPORT SUBFOLDER**
- **1688 PRINT-FRIENDLY PAGE USED AS PDF SOURCE**
- **NATIVE CHROME PRINT DIALOG NOT AUTOMATED**
- **PRINT PAGE PRINT BUTTON NOT CLICKED**
- **PDF GENERATED DIRECTLY WITH CHROMIUM**
- **PDF ORDER NUMBER VERIFIED**
- **PDF TEXT LAYER VERIFIED**
- **ATOMIC DOWNLOAD AND RESUME IMPLEMENTED**
- **DANGEROUS TRANSACTION CLICKS BLOCKED**
- **NO CAPTCHA BYPASS**
- **NO STARTUP OR BACKGROUND COLLECTION**
- **NO MAIN SYSTEM INTEGRATION**
- **GOOGLE SHEETS UNCHANGED**
- **FORMAL EXPORT UNCHANGED**
- **HOTSNET UNCHANGED**
- **NO MIGRATION**
- **NOT PUSHED**

## 12. 用户真实一单测试

1. 双击 `install.bat`（已安装可跳过）。
2. 双击 `start-1688-collector.bat`。
3. 打开 `http://localhost:3858`。
4. 点击“测试收集 1 单”。
5. 在专用 Chromium 人工扫码；若遇验证码，人工完成。
6. 检查账号绑定正确。
7. 等任务完成，确认危险按钮没有被触发。
8. 打开 staging，确认目标订单目录只有 `{订单号}.pdf` 与 `1.ext…N.ext`。
9. 打开外部 metadata Manifest，核对商品顺序、hash、PDF页数和完整状态。
10. 用现有 JC 手动商品导入页面选择 staging 父目录，先做用户控制的一单验证。

当前交付状态：

**READY_FOR_USER_1688_COLLECTOR_END_TO_END_ONE_ORDER_TEST**

---

# Release Cleanup、真实七天收集与大数据 UI 验收（2026-07-24）

本节是 2026-07-24 Release Cleanup 的最新事实来源；如与上方首次实现阶段的
“未执行真实 1688 收集”声明冲突，以本节为准。正式 JC 数据库、Google Sheets、
Formal Export 与 Hotsnet 的保护边界没有改变。

## 13. 本轮代码与提交

- 本轮开始 HEAD：`f1b420a`
- UI 重构：`076f673 refactor: simplify collector dashboard`
- 明确归零工具：`d371b94 feat: add explicit collector zero reset`
- 图片格式错误中文化：`f52bf97 fix: localize collector image format errors`
- 终态运行摘要恢复：`0c7bca7 fix: restore collector terminal run summary`
- Push：未执行

UI 已重构为三个主要区域：

1. 运行
2. 本轮统计
3. 系统订单

高级资料与诊断默认折叠。桌面使用紧凑表格，移动端使用订单卡片；完整资料和
允许操作统一放入订单详情弹窗。真实 73 笔订单下，1920×1080、1366×768、
1024×768 与 390×844 均完成视觉检查，无横向溢出、竖排文字或越界按钮。

## 14. 明确 Collector 归零能力

新增：

- `reset-collector-to-zero.bat`
- `npm run reset:zero`
- 必须输入确认短语：`RESET_COLLECTOR_TO_ZERO`
- 默认仅做 dry run
- 运行中 Collector、存活进程或无法确认的输出资料会阻断删除
- 正式输出文件夹采用数据库 allocation、index 与目录内容三方证据核对
- 保留专用 Chromium Profile 与已绑定账号
- 不读取或修改 JC 正式数据库

第一次真实归零前识别并安全删除：

- Collector orders：80
- revisions：58
- runs：5
- events：2303
- 系统订单 allocation：56
- 正式输出文件夹：系统订单 1 至 56
- 正式输出文件：56 PDF、170 图片

第一次归零后 Collector DB、staging、metadata、partial、failures、runtime、logs、
locks、系统订单文件夹与 index 均为 0；Profile 与绑定账号 `卧龙力咕力咕` 保留。

第一次归零审计：

`C:\jc-local-system\data\1688-order-collector\backups\reset-zero-audit-2026-07-24T06-03-51-457Z.json`

## 15. 从零真实最近七天完整收集

- runId：`1784873098104-6af6ef`
- 开始：`2026-07-24 14:04:58`（Asia/Kuala_Lumpur）
- 结束：`2026-07-24 14:21:17`（Asia/Kuala_Lumpur）
- 总耗时：约 16 分 20 秒
- 模式：完整收集
- 每页：100 笔
- 实际扫描：第 1 页 100、第 2 页 100、安全缓冲第 3 页 100
- 最近七天发现：73
- 可收集：54
- 成功完成：51
- 需检查：2
- 失败：1
- 待付款：1
- 待发货：9
- 交易关闭：9
- 未知状态：0
- 已处理跳过：0

完整性：

`54 = 51 完成 + 2 需检查 + 1 失败`

成功输出：

- 系统订单 1 至 51
- 51 个 PDF
- 161 张数字 basename 商品图片
- 图片命名继续为 `1.ext`、`2.ext` 至 `N.ext`
- 下一个编号：系统订单 52
- 编号缺口：0
- allocation/index 警告：0

两个 `REVIEW_REQUIRED` 均为既有真实打印页结构未确认：

- 订单 `5125260134843006438`
- 订单 `5125049280240006438`
- 错误：`PRINT_PAGE_STRUCTURE_UNKNOWN`
- 每单 8 项商品、8 张图片完成；PDF 未生成
- 未分配系统订单编号
- 未自动重试或猜测打印结构

一个 `FAILED`：

- 订单 `5125376413873006438`
- 错误：`IMAGE_FORMAT_UNSUPPORTED`
- 第 1 项快照候选实际返回 `camera.gif`
- 6 项商品中 5 张图片完成；PDF 已完成
- 未分配系统订单编号
- UI 中文显示：`商品图片格式不受支持`

没有出现验证码、登录失效、账号切换、危险交易点击、未知状态或不安全编号分配。

## 16. 真实大数据 UI 验收

真实 73 笔订单及 51 个正式输出存在时验证：

- 重启 Collector 后仍恢复 `COMPLETED_WITH_REVIEW`、73/54/51/2/1 统计
- 绑定账号仍显示 `卧龙力咕力咕`
- 系统订单显示下一个 52、已分配 51
- “需检查”筛选只显示 2 笔
- “失败”筛选只显示 1 笔，并显示中文错误
- 移动端订单卡片完整
- 订单详情弹窗可滚动、可关闭，完整订单号与内部错误码可读取
- 高级资料与诊断默认折叠
- 页面刷新不会重新收集或改变 Collector 数据

真实截图保存于本地验证输出（不提交 Git）：

- `output\playwright\collector-real-1920x1080.png`
- `output\playwright\collector-real-1366x768.png`
- `output\playwright\collector-real-1024x768.png`
- `output\playwright\collector-real-390x844.png`
- `output\playwright\collector-real-mobile-review.png`
- `output\playwright\collector-real-mobile-review-detail.png`
- `output\playwright\collector-real-mobile-failed.png`

## 17. 最终隔离 Gates

- Collector lint：PASS
- Collector typecheck：PASS
- Collector Unit：12 files / 142 tests，PASS
- Collector Integration：4 files / 67 tests，PASS
- Collector Playwright：11 tests，PASS
- Collector build：PASS
- 相关主系统 Unit：9 files / 85 tests，PASS
- 相关主系统 Integration：8 files / 69 tests，PASS
- 主系统 lint：PASS（0 errors；既有 warnings）
- 主系统 typecheck：PASS
- 主系统 build：PASS
- `git diff --check`：PASS

## 18. 正式系统边界

真实收集前后，正式数据库指纹完全一致：

- Size：`3,551,232`
- mtime UTC：`2026-07-22T06:34:43.6997160Z`
- SHA256：`54EE0D9E2624714059F6532554EEFB109F7D533431DB29B6A72A41E221D6F1C5`
- migration max：`17`
- `PRAGMA integrity_check`：`ok`
- `PRAGMA foreign_key_check`：`0`

本轮真实事实：

- **REAL 1688 LOGIN SESSION REUSED**
- **REAL 1688 LAST-SEVEN-DAYS SCAN EXECUTED**
- **REAL 1688 ORDER FILES COLLECTED**
- **NO REAL JC IMPORT EXECUTED**
- **PRODUCTION DB UNCHANGED**
- **GOOGLE SHEETS UNCHANGED**
- **FORMAL EXPORT UNCHANGED**
- **HOTSNET UNCHANGED**
- **NO MIGRATION**
- **NOT PUSHED**

第二次归零与最终空白 UI 证据将在本节之后追加。

## 19. 第二次归零与最终交付状态

真实七天报告提交并冻结后，先停止 Collector、关闭验证浏览器并确认端口 3858
没有监听进程，再执行第二次 dry run。dry run 精确识别：

- orders：73
- order revisions：54
- runs：1
- events：2241
- system order allocations：51
- staging：22 files / 3 directories / 9,993,457 bytes
- metadata：54 files
- 系统订单文件夹：51
- PDF：51
- 图片：161
- 系统订单范围：1 至 51
- index last allocated：51
- 未知或冲突资料：0

确认短语执行后，最终状态：

- orders / revisions / runs / events / processed history / allocations：全部 0
- staging / metadata / partial / failures / runtime / logs / locks：全部 0
- 系统订单文件夹 / PDF / 图片：全部 0
- 系统订单 index：不存在
- 下一个系统订单：1
- Profile：保留（1,795 files / 66 directories / 440,824,261 bytes）
- 绑定账号：保留
- 未知资料：0

第二次归零审计：

`C:\jc-local-system\data\1688-order-collector\backups\reset-zero-audit-2026-07-24T06-39-35-075Z.json`

第二次归零后再次读取正式数据库，证据仍完全一致：

- Size：`3,551,232`
- mtime UTC：`2026-07-22T06:34:43.6997160Z`
- SHA256：`54EE0D9E2624714059F6532554EEFB109F7D533431DB29B6A72A41E221D6F1C5`
- migration max：`17`
- `PRAGMA integrity_check`：`ok`
- `PRAGMA foreign_key_check`：`0`

最终 Collector UI 只允许在空白状态进行只读检查，不再启动扫描或下载。预期并
必须显示：

- Collector：READY
- 运行中的任务：无
- 最近七天、本轮统计、订单列表：全部 0
- 系统订单：已分配 0，下一个系统订单 1
- staging / metadata / partial / failures / runtime / logs / locks：全部 0
- Profile 与账号绑定继续存在

最终交付状态：

**READY_FOR_USER_CLEAN_COLLECTOR_FROM_ZERO_TEST**
