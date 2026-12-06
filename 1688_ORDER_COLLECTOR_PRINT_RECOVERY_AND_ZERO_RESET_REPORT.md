# 1688 Order Collector 打印页恢复与彻底归零验收报告

日期：2026-07-24（Asia/Kuala_Lumpur）

## 1. 范围与 Git

- 实际开始 HEAD：`4689c6f`
- 代码修复 commit：`ff1e22c` — `fix: recover split 1688 print pages`
- Push：未执行
- 用户原有 dirty / untracked：保留，未覆盖、未清理、未纳入提交

## 2. 正式 JC 数据库开始证据

`C:\jc-local-system\data\jc-local.db`

- Size：3,551,232 bytes
- mtime UTC：`2026-07-22T06:34:43.6997160Z`
- SHA256：`54EE0D9E2624714059F6532554EEFB109F7D533431DB29B6A72A41E221D6F1C5`
- Migration max：17
- `PRAGMA integrity_check`：`ok`
- `PRAGMA foreign_key_check`：0

## 3. 两笔失败订单的开始状态

订单：

- `5125049280240006438`
- `5125260134843006438`

共同证据：

- `REVIEW_REQUIRED`
- `PRINT_PAGE_STRUCTURE_UNKNOWN`
- 8 / 8 图片完成，ordinal 为 `1.jpg` 至 `8.jpg`
- 16 张图片全部可由 Sharp 解码，Manifest SHA256 与实际文件一致
- PDF 不存在
- partial / pending 不存在
- 无 system order allocation
- 失败发生在 PDF 生成前：两次打印页确认均超时，之后才写失败 Manifest

## 4. 真实打印页 DOM 根因

使用 Collector 专用持久 Profile 严格串行、只读打开两笔真实打印页。未点击打印按钮，未操作 Chrome 打印窗口，未执行任何交易写操作。

共同模板特征：

- URL host：`air.1688.com`
- path：`/app/ctf-page/vm-seller-print/buyer-order-print.html`
- `order_id` 与目标订单一致
- 标题为“订单详情预览”
- 页面包含“订单详情单”和“交易订单号”
- 无登录页、二维码、验证码、redirect、iframe 或 Shadow DOM
- 8 件商品被拆到多张可见表格，每张表重复相同商品表头

订单差异：

- `5125049280240006438`：商品表分成 `1 + 5 + 2` 行；打印顺序相对详情顺序为 `[8,1,2,3,4,5,6,7]`
- `5125260134843006438`：商品表分成 `5 + 3` 行；打印顺序相对详情顺序为 `[4,5,6,7,8,1,2,3]`

两笔属于同一“重复表头、多表拆分、打印顺序可变化”的模板族。

旧解析器只使用 `Array.find()` 取得第一张符合表头的 table，再读取这一张 table 的 `tbody tr`。因此分别只看见 1 行或 5 行，而不是 8 行，持续轮询后落入 `PRINT_PAGE_STRUCTURE_UNKNOWN`。

## 5. 修复

### 打印页

- 只读取可见 table；`display:none`、`visibility:hidden`、hidden 和无 layout rect 的模板不计入
- 每张候选表必须同时具有货品名称、规格、数量、单价；其他资料表、金额表和地址表不计入
- 汇总所有候选表的商品行
- 要求打印 ordinal 从 1 连续到 N
- 用商品全名、完整规格、数量及可用时的货号，与订单详情商品做一对一唯一匹配
- 数量不符、事实不符、匹配歧义或 ordinal 不连续时安全拒绝，不猜测
- 页面 URL、order_id、标题、订单号、登录/验证码保护继续保留
- 打印顺序与详情顺序不同时，在 PDF 验证通过后才原子调整数字图片 ordinal
- 任一步失败会恢复原文件名；不留下 `.part`

### PDF 与图片复用

- 重试时逐张读取既有图片，重新解码并恢复 SHA256、宽、高
- 既有图片不会直接因“文件存在”被信任
- 不打开商品快照，不重新发出图片请求
- PDF 继续直接由 Chromium 生成；只在 `page.pdf()` 失败时使用 CDP fallback
- PDF 验证包括文件头、非空、页数、文字层、订单号、登录/验证码排除、商品标题出现次数、规格和数量事实
- PDF 内容来源已先通过严格 DOM 顺序匹配，因此不会接受错误商品顺序页面

### 详情按钮

- 后端返回 `retryable`、`retryScope`、`retryReason`
- 仅当 `PRINT_PAGE_STRUCTURE_UNKNOWN`、8/8 图片完成、PDF 未完成且未人工忽略时，允许 `PDF_AND_PUBLISH`
- 按钮改为“重试 PDF 与发布”
- 打开 1688 详情、打开本地文件夹、重试、人工忽略均有 loading、防重复、成功 toast 和失败 toast
- staging 不存在时不再静默建立空目录，改为明确错误
- 人工忽略要求二次确认，写入时间与非敏感原因；它不是重试或完成按钮

正确人工审核流程已经写入中文 README：查看错误 → 打开 1688 详情 → 修复页面结构 → 重试 PDF 与发布 → 系统复用图片并完成 PDF、Manifest 和系统订单发布。

## 6. 自动测试

Collector：

- lint：PASS
- typecheck：PASS
- Unit：14 files / 150 tests PASS
- Integration：4 files / 71 tests PASS
- Playwright：11 / 11 PASS
- build：PASS
- `git diff --check`：PASS

覆盖包括：

- 标准打印页
- 8 商品多表拆分
- 隐藏重复模板
- 打印顺序重排
- ordinal/数量/规格/货号匹配与歧义拒绝
- 8 张图片 PDF-only 重试
- 图片请求数保持不变
- Manifest 与系统订单发布
- 失败不消耗编号
- 按钮确认、反馈与危险点击保护

主系统相关回归：

- Unit smoke：7 files / 79 tests PASS
- Integration smoke：6 files / 50 tests PASS
- 覆盖 source-image-reconciliation、subfolder/PDF import、Product Pool、Receiving、Google Sheets fake、Hotsnet fake

Fake 1688 危险交易按钮点击次数：0。

## 7. 两笔真实受控重试

### `5125049280240006438`

- retry runId：`1784879108387-405d8d`
- 8 张既有图片重新解码并复用
- `EXISTING_IMAGE_REUSED`：8
- `IMAGE_DOWNLOAD_VERIFIED`：0
- `OPENING_SNAPSHOT`：0
- 重试前后图片 SHA256 集合：完全一致
- PDF：2 页，192,369 bytes
- PDF SHA256：`42be2cc5a156f8e2210c6fe3661cbca344a615ec32d69d755d090e0133d23b00`
- PDF 含正确订单号，8 项 Manifest 商品标题全部存在
- 最终：`COLLECTED_COMPLETE`
- 发布：`系统订单 52`

### `5125260134843006438`

- retry runId：`1784879134771-bd9d4f`
- 8 张既有图片重新解码并复用
- `EXISTING_IMAGE_REUSED`：8
- `IMAGE_DOWNLOAD_VERIFIED`：0
- `OPENING_SNAPSHOT`：0
- 重试前后图片 SHA256 集合：完全一致
- PDF：2 页，186,548 bytes
- PDF SHA256：`6024e9209a50b87d1369dac0beea82818ccbecb52a80be755280ea226f60e79b`
- PDF 含正确订单号，8 项 Manifest 商品标题全部存在
- 最终：`COLLECTED_COMPLETE`
- 发布：`系统订单 53`

两个最终目录都只有：

- 1 份 PDF
- `1.jpg` 至 `8.jpg`

没有 Manifest、日志、`.part` 或额外文件；staging 已在发布后移除。

## 8. 真实最近 7 天完整性（归零前）

- Collector orders：69
- eligible：53
- complete：53
- review：0
- failed：0
- collecting：0
- active run：false
- allocations：53
- 合规系统订单文件夹：53
- next：系统订单 54
- pending：0
- partial：0
- staging：0
- metadata：53
- index：健康

## 9. 彻底归零

在两笔订单恢复、53 / 53 eligible 完整、没有 review / failed / partial / pending 后，先执行 `reset:zero` Dry Run。Dry Run 确认：

- Collector DB：orders 69、order revisions 53、runs 3、events 2,239、processed history 0、allocations 53
- staging：0
- partial：0
- metadata：53 files / 155,680 bytes
- 系统订单：53 folders / 53 PDF / 175 images / 73,947,150 bytes
- index last allocated：53
- unknown items：0
- 可安全删除编号：1 至 53
- Profile：存在，1,733 files / 449,581,812 bytes
- 账号绑定：保留

Dry Run 没有发现来源不明资料后，执行了用户明确授权的：

`npm run reset:zero -- --confirm RESET_COLLECTOR_TO_ZERO`

执行结果：

- Collector DB 所有业务行归零：orders、order revisions、runs、events、processed history、allocations 全部为 0
- staging、metadata、partial、failures、runtime、logs、locks 全部为 0
- `系统订单 1` 至 `系统订单 53` 已删除
- system order PDF、图片、index、allocation 全部为 0
- 下一个编号恢复为 `系统订单 1`
- Profile 完整保留：1,733 files / 66 directories / 449,581,812 bytes
- 1688 账号绑定完整保留
- unknown items：0

归零审计文件：

`C:\jc-local-system\data\1688-order-collector\backups\reset-zero-audit-2026-07-24T07-48-55-573Z.json`

归零完成后再次 Dry Run：

- orders / revisions / runs / events / history / allocations：0
- staging / metadata / partial / failures / runtime / logs / locks：0
- system order folders / PDF / images / bytes：0
- index：不存在
- unknown items / deletable folders：0
- Profile 与账号绑定仍保留

状态：`AUTHORIZED_ZERO_RESET_COMPLETE`

## 10. 归零后最终 UI 与服务状态

使用最新 Collector build 启动后，仅执行只读页面和状态检查，没有扫描、没有下载：

- Collector：`READY`
- runId / currentOrder / lastScanAt / lastError / pause：全部为空
- run active：false
- Browser：未启动
- 1688 账号绑定仍为原账号
- 订单数：0
- eligible / complete / review / failed / collecting：0
- 已处理：0
- allocation：0
- 下一个系统订单：1
- system order folders / PDF / images / bytes：0
- staging / metadata / partial / failures：0
- 订单列表：0 / 0，空状态正常

页面显示了当前 build commit，布局、统计卡片、空订单列表及“系统订单 1”均已由 Playwright 实际打开验证。

检查完成后 Collector 与专用 Chromium 已关闭：

- `127.0.0.1:3858`：无监听
- Collector lock：0
- 没有在后台继续扫描

## 11. 正式 JC 数据库结束证据

`C:\jc-local-system\data\jc-local.db`

- Size：3,551,232 bytes
- mtime UTC：`2026-07-22T06:34:43.6997160Z`
- SHA256：`54EE0D9E2624714059F6532554EEFB109F7D533431DB29B6A72A41E221D6F1C5`
- Migration max：17
- `PRAGMA integrity_check`：`ok`
- `PRAGMA foreign_key_check`：0

开始与结束指纹完全一致。

## 12. 最终声明

- `CODE AND TESTS REVIEWED — VERIFIED`
- `REAL 1688 PRINT DOM INSPECTED`
- `TWO TARGET ORDERS RECOVERED`
- `EXISTING IMAGES REUSED — NO IMAGE REDOWNLOAD`
- `TWO VERIFIED PDFS GENERATED`
- `53 / 53 ELIGIBLE ORDERS COMPLETE BEFORE RESET`
- `AUTHORIZED COLLECTOR ZERO RESET COMPLETE`
- `COLLECTOR DATA ZERO`
- `SYSTEM ORDER OUTPUT ZERO`
- `NEXT SYSTEM ORDER = 1`
- `PERSISTENT 1688 PROFILE PRESERVED`
- `BOUND 1688 ACCOUNT PRESERVED`
- `PRODUCTION DB UNCHANGED`
- `NO REAL JC IMPORT EXECUTED`
- `NO GOOGLE SHEETS WRITE EXECUTED`
- `NO FORMAL EXPORT EXECUTED`
- `NO HOTSNET OPERATION EXECUTED`
- `NO MIGRATION`
- `NOT PUSHED`
- `PORT 3858 FREE`
