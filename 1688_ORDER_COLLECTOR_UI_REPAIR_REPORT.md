# 1688 Order Collector 深色主题 UI 修复报告

## 1. 任务与证据范围

- 项目：`C:\jc-local-system`
- 实际开始 HEAD：`3d06fed`
- 实现提交：`1153bac` — `fix: restore collector order detail actions`
- 修复范围：
  1. 降低深色主题一般文字亮度；
  2. 恢复订单详情弹窗关闭及全部操作按钮；
  3. 桌面和手机订单列表显示完整订单号。
- 未重构 Collector 页面结构。
- 未改变订单排序、扫描、收集、重试策略或其他业务规则。

## 2. 真实根因

### 弹窗关闭失效

关闭按钮使用空值布尔属性 `data-dialog-close`，但事件处理器以
`target.dataset.dialogClose` 的真假值判断。空字符串为假，因此关闭分支永远不会执行。

修复后改为检查属性是否存在，并由纯前端 `closeOrderDialog()` 关闭弹窗。关闭按钮不会调用后端。

### 其他弹窗按钮用过一次后失效

执行订单操作时，前端会禁用全部 `data-order-action` 按钮；请求结束后只清除了全局 busy 状态，
没有恢复按钮的可用状态。因此任何成功或失败后，弹窗内按钮都会继续保持 disabled。

修复后统一管理按钮 loading 状态，并在 `finally` 中恢复。后端不允许的重试仍由原有 policy
保持禁用，不会被错误解锁。

### 订单号被截短

列表显示层调用 `shortOrder()`，把长订单号改成首尾片段和中间省略号。资料本身没有损坏，
问题只在显示层。

修复后桌面表格和手机卡片直接显示完整 `order_number`，使用等宽数字字体，不转科学记号，
不做中间省略。桌面仅把订单列由 120px 调整到 184px；其他列宽与排序逻辑不变。

## 3. UI 修复

- 一般正文改用 JC 现有 `--secondary: #a9b8ca`。
- 次要说明继续使用 `--muted: #75869d`。
- 禁用文字继续使用 `--disabled: #516177`。
- `--ink: #e7edf5` 只保留给标题、统计数字、系统订单号及订单号码等关键信息。
- 没有加入纯白 `#fff`、`#ffffff` 或 `color: white` 作为一般文字。
- 保留原有深色背景、卡片、表格、筛选、按钮、弹窗和响应式结构。
- 手机订单号在自身区域必要时横向查看，不导致整页横向溢出。

## 4. 弹窗操作

- 关闭按钮：恢复，纯前端关闭。
- Escape：使用原生 dialog 行为关闭。
- 点击 backdrop：保留原有可选关闭行为。
- 复制订单号：复制完整号码，并显示中文成功或失败信息。
- 打开 1688 订单：后端根据完整订单号建立固定 1688 订单详情 URL，不再信任数据库内任意 URL。
- 打开资料夹：保持 `系统订单 → staging → failures` 顺序，只打开已存在且有内容的安全目录。
- 没有可用资料夹：显示中文错误，不创建空目录。
- 只重试 PDF 并发布：继续服从现有后端 retry policy。
- 人工忽略：继续要求确认；取消确认不会发送请求。
- 请求期间：按钮显示“处理中…”，阻止重复提交。
- 成功或失败后：按钮状态都会恢复；policy 禁止的动作仍保持禁用。

## 5. 安全收紧

- 本地目录解析加入 root containment，阻止储存的目录名称跳出允许根目录。
- 真实 1688 订单详情固定为：
  `https://air.1688.com/app/ctf-page/trade-order-detail/index.html?orderId={完整订单号}`
- 任意外部 host 与非法订单号会被阻断。
- Fake 测试继续只使用 loopback 地址。
- 前端关闭、Escape 和复制不会发送订单操作请求。

## 6. 修改文件

- `tools/1688-order-collector/src/ui.ts`
- `tools/1688-order-collector/src/review-actions.ts`
- `tools/1688-order-collector/src/server.ts`
- `tools/1688-order-collector/tests/unit/ui.test.ts`
- `tools/1688-order-collector/tests/unit/review-actions.test.ts`
- `tools/1688-order-collector/tests/integration/ui-review-actions.integration.test.ts`
- `tools/1688-order-collector/tests/e2e/collector.spec.ts`
- `1688_ORDER_COLLECTOR_UI_REPAIR_REPORT.md`

## 7. 自动化验证

Collector 完整 `verify`：

- lint：PASS
- typecheck：PASS
- Unit：15 个文件，175 项 PASS
- Integration：5 个文件，83 项 PASS
- Playwright E2E：13 项 PASS
- build：PASS

新增覆盖包括：

- 空值 `data-dialog-close` 的真实回归；
- Close、Escape、backdrop 与 pointer hit-test；
- 操作成功和失败后按钮恢复；
- loading 与重复提交保护；
- 完整订单号桌面/手机显示与复制；
- 复制失败中文提示；
- 本地资料夹成功、fallback、缺失和目录越界；
- retry policy；
- 人工忽略取消与确认；
- 1920×1080、1366×768、1024×768、390×844；
- 页面无横向溢出；
- 可见文字没有纯白计算色。

主系统相关 smoke：

- Unit：7 个文件，65 项 PASS
- Integration：4 个文件，40 项 PASS
- 覆盖 Import、PDF Parser、图片匹配、Product Pool、Receiving、
  Google Sheets fake 与 Hotsnet fake。

`git diff --check`：PASS。

## 8. 真实 Collector UI 只读验收

使用现有 Collector 管理页面 `http://localhost:3858` 进行只读 UI 验收：

- 真实页面显示 59 笔既有 Collector 订单；
- 桌面 1366×768 与手机 390×844 均显示完整订单号；
- 订单号没有中间省略、没有科学记号；
- 页面没有横向溢出；
- 一般正文计算色为 `rgb(169, 184, 202)`；
- 关键标题计算色为 `rgb(231, 237, 245)`；
- 弹窗与按钮 `pointer-events` 均为 `auto`；
- 关闭、Escape、完整订单号复制通过；
- 浏览器 console error：0；
- page error：0；
- 前端只读动作产生的订单后端操作请求：0。

本次真实 UI 验收没有点击开始收集、扫描、重试、人工忽略、重置，也没有打开真实 1688。
验收结束后 Collector 服务已关闭，端口 3858 已释放。

## 9. 数据库前后证据

正式 JC 数据库：

- 路径：`C:\jc-local-system\data\jc-local.db`
- Size：`4,239,360`
- mtime UTC：`2026-07-25T13:52:29.6729859Z`
- SHA256：`7691836C6FB7D0EFEB41B491ED94C4C77FA570EAB88E24D97D4B2BFB58409028`
- Migration max：`17`
- integrity check：`ok`
- foreign key errors：`0`

Collector 数据库：

- 路径：`C:\jc-local-system\data\1688-order-collector\collector.db`
- Size：`1,163,264`
- mtime UTC：`2026-07-25T09:22:38.7240770Z`
- SHA256：`65E3E452D1A52433D53D0B6B7536BD075342AD76943B7E0B780E71D11A52F112`

两份数据库的 size、mtime 与 SHA256 在任务前后完全一致。

## 10. Git 与操作边界

- 没有执行 reset、checkout 覆盖、clean 或 stash。
- 用户原有 dirty/untracked 文件全部保留，未纳入实现提交。
- 没有 `git add .`、`git add -A` 或 `git commit -a`。
- 没有 push。
- 没有真实访问 1688。
- 没有真实下载订单、PDF 或图片。
- 没有执行真实收集。
- 没有写正式 JC 数据库。
- 没有修改 Collector 既有资料。
- 没有 Migration。
- Google Sheets、Formal Export、Hotsnet 均未修改。

## 11. 最终确认

- COLLECTOR TEXT NOW USES SOFTER OFF-WHITE TOKENS
- PURE WHITE IS NOT USED FOR GENERAL BODY TEXT
- ORDER DETAIL CLOSE BUTTON WORKS
- ESCAPE CLOSES THE ORDER DETAIL
- ORDER DETAIL ACTION BUTTONS ARE FUNCTIONAL
- ORDER DETAIL ERRORS ARE NOT SILENT
- FULL ORDER NUMBERS ARE DISPLAYED IN THE ORDER LIST
- ORDER NUMBERS ARE NOT MIDDLE-TRUNCATED
- ORDER NUMBERS ARE FULLY COPYABLE
- TABLE SORTING IS UNCHANGED
- COLLECTOR LAYOUT IS UNCHANGED
- COLLECTOR BUSINESS RULES ARE UNCHANGED
- EXISTING COLLECTOR DATA WAS NOT MODIFIED
- NO RESET WAS EXECUTED
- NO REAL COLLECTION WAS EXECUTED
- JC LOCAL SYSTEM WAS NOT MODIFIED
- PRODUCTION JC DATABASE WAS NOT MODIFIED
- GOOGLE SHEETS UNCHANGED
- FORMAL EXPORT UNCHANGED
- HOTSNET UNCHANGED
- NO MIGRATION
- NOT PUSHED
- READY_FOR_USER_COLLECTOR_UI_REPAIR_TEST

证据等级：`CODE, TESTS, FAKE E2E AND REAL READ-ONLY COLLECTOR UI REVIEWED — VERIFIED`
