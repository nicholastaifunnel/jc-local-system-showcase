# 1688 Order Collector 文件夹按钮修复与验收报告

## 1. Git 与交付状态

1. 开始 HEAD：`1572ef6`（`docs: record collector UI repair validation`）。
2. 代码完成 HEAD：`e2e30c643f36aebaf464d523b19bbb1215c80d4b`。
3. 实现 Commit：`e2e30c643f36aebaf464d523b19bbb1215c80d4b` — `fix: open collector system order folders`。
4. 报告使用独立文档 Commit；没有 Push。
5. 修改文件：
   - `tools/1688-order-collector/src/directory-actions.ts`
   - `tools/1688-order-collector/src/review-actions.ts`
   - `tools/1688-order-collector/src/server.ts`
   - `tools/1688-order-collector/src/ui.ts`
   - `tools/1688-order-collector/tests/unit/directory-actions.test.ts`
   - `tools/1688-order-collector/tests/unit/review-actions.test.ts`
   - `tools/1688-order-collector/tests/unit/ui.test.ts`
   - `tools/1688-order-collector/tests/integration/ui-review-actions.integration.test.ts`
   - `tools/1688-order-collector/tests/e2e/collector.spec.ts`
   - 本报告

用户原有的 dirty / untracked 文件没有被覆盖、删除或纳入提交。

## 2. 真实根因

6. 首页按钮失效根因：旧 API 使用分散的 `openPath`，在没有确认 `explorer.exe` 已产生 `spawn` 事件、也没有把异步启动错误反馈给 API 前就返回成功；测试关闭 shell open 时还会直接静默返回。首页 UI 同时没有显示这项操作的成功提示，因此会呈现“点击后没有反应”。
7. 详情按钮失效根因：旧目录解析只接受仍存在且非空的发布、staging 或 failure 文件夹；当 Collector 仍有 allocation、但原 `系统订单 N` 文件夹已经移动时，旧逻辑直接返回 `LOCAL_ORDER_FOLDER_MISSING`，没有回退到系统订单根目录。
8. 两颗按钮最终都会经过同一个旧 `openPath`，但各自使用不同的目标解析链路；这造成启动错误静默与 moved allocation 无 fallback 两类问题。
9. 新实现统一使用 `openAllowedCollectorDirectory(...)`，Windows 启动器固定调用 `explorer.exe`。
10. 启动参数固定为 `spawn('explorer.exe', [targetDirectory], { detached: true, stdio: 'ignore', windowsHide: true, shell: false })`；确认 `spawn` 成功后才返回，并监听启动错误。

## 3. 目录选择与安全合同

11. 首页固定根目录：`C:\Users\HP\Desktop\JC SYSTEM 订单\系统订单`。按钮不接受客户端路径，也不依赖登录、run 或订单数量；根目录不存在时不会自动创建。
12. 已发布订单只允许打开经过 allocation 验证、名称严格为 `系统订单 N`、且真实存在于固定根目录下的直接子目录。
13. 已发布目录不存在时，优先检查该完整订单号对应的 staging 直接子目录。
14. staging 不存在时，再检查该完整订单号对应的 failure 直接子目录。
15. allocation 存在但发布、staging、failure 都不存在时，打开固定根目录并返回 `SYSTEM_ORDER_FOLDER_MOVED`。中文提示为：`该订单的系统订单文件夹已经移动，已打开系统订单根目录。`
16. 未 allocation 且本地目录均不存在时，返回：`当前订单没有可打开的本地资料文件夹。`
17. 使用绝对路径、direct-child、`path.resolve`、`realpath`、目录类型和 symlink / junction 实际目标验证，阻止 `..` 与链接逃逸。
18. 拒绝客户端任意路径、相对路径、UNC、URL、非目录、allocation 名称与编号不一致、零或负数编号及允许范围外路径。

## 4. UI 行为

19. 首页的两处同名按钮都显示 `正在打开…`，并在动作结束后恢复。
20. 成功时显示中文 toast；首页为 `已打开系统订单文件夹。`，详情按实际打开目标显示。
21. 失败时显示后端返回的中文错误；不再只写 console 或静默失败。
22. 首页快速连续点击由同一个 busy guard 去重；详情按钮继续使用既有订单动作 loading guard。动作不会刷新页面、改变筛选、移动滚动位置或关闭详情弹窗。

## 5. 自动测试与构建

23. Collector Unit：16 个测试文件、186 项通过；本任务定向 Unit：34 项通过。
24. Collector Integration：5 个测试文件、87 项通过；本任务定向 Integration：8 项通过。覆盖固定 root、发布目录、moved fallback、staging、failure、missing、Explorer 失败和 DB hash 不变。
25. Collector Playwright：14 项全部通过。覆盖真实按钮 action、成功／失败 toast、快速双击去重、详情弹窗保持、页面状态保持、390×844 窄屏和键盘 focus。
26. Collector lint：通过。
27. Collector typecheck：通过。
28. Collector build：通过。
29. `git diff --check`：通过。主系统相关 smoke：Unit 7 个文件、65 项通过；Integration 4 个文件、40 项通过。

## 6. 数据库与受保护系统

30. 正式 JC DB 前后完全一致：
   - 路径：`C:\jc-local-system\data\jc-local.db`
   - Size：`4,239,360`
   - mtime UTC：`2026-07-25T13:52:29.6729859Z`
   - SHA256：`7691836C6FB7D0EFEB41B491ED94C4C77FA570EAB88E24D97D4B2BFB58409028`
   - Migration max：`17`
   - `integrity_check = ok`
   - Foreign-key errors：`0`
31. Collector DB 前后完全一致：
   - 路径：`C:\jc-local-system\data\1688-order-collector\collector.db`
   - Size：`1,163,264`
   - mtime UTC：`2026-07-25T09:22:38.7240770Z`
   - SHA256：`65E3E452D1A52433D53D0B6B7536BD075342AD76943B7E0B780E71D11A52F112`
   - Schema / migration 未修改
   - `integrity_check = ok`
   - Foreign-key errors：`0`
32. 没有执行真实抓单、扫描、下载、Retry、暂停／继续或人工忽略。
33. 没有执行 `reset:data` 或 `reset:zero`。
34. 没有创建、移动、删除或修改现有系统订单、staging、failure、allocation、index 或 processed history。
35. 没有执行 JC Import。
36. 没有访问或写入 Google Sheets。
37. 没有创建 Formal Export。
38. 没有执行 Hotsnet 操作。
39. 没有 Migration 或 Backfill。

## 7. Windows 真实只读验收

40. 使用最新本地 build 启动 Collector 后完成真实只读验收：
   - 首页按钮发出 `POST /api/open-system-orders`，返回成功，UI 显示 `已打开系统订单文件夹。`，Windows Explorer 确认打开固定根目录。
   - 真实 moved allocation 订单 `5125623159037006438` 的详情按钮只提交订单号，API 返回 `SYSTEM_ORDER_FOLDER_MOVED`，UI 显示 fallback 提示，Explorer 确认打开固定根目录。
   - 真实无本地目录订单 `5126234976499188840` 显示 `当前订单没有可打开的本地资料文件夹。`，详情弹窗保持打开，按钮恢复可用。
   - 当前固定根目录没有现存 `系统订单 N` 子目录；遵守任务限制，没有为了测试创建假目录。该已发布目录分支由 Fake Integration 与 Playwright 完整验证。
41. 验收结束后已关闭测试浏览器、停止最新 Collector，并确认端口 `3858` 已释放。

## 8. 最终确认

- **HOME OPEN SYSTEM ORDER FOLDER BUTTON WORKS**
- **ORDER DETAIL OPEN SYSTEM FOLDER BUTTON WORKS**
- **WINDOWS EXPLORER OPENS THE CORRECT DIRECTORY**
- **MOVED SYSTEM ORDER FOLDERS FALL BACK TO THE ROOT DIRECTORY**
- **STAGING AND FAILURE DIRECTORY FALLBACKS WORK**
- **MISSING LOCAL DIRECTORIES SHOW A CLEAR CHINESE ERROR**
- **FOLDER ACTIONS ARE NOT SILENT**
- **ARBITRARY PATHS ARE REJECTED**
- **DIRECTORY TRAVERSAL IS REJECTED**
- **NO COLLECTOR DATA WAS MODIFIED**
- **NO RESET WAS EXECUTED**
- **NO REAL COLLECTION WAS EXECUTED**
- **COLLECTOR BUSINESS RULES ARE UNCHANGED**
- **JC LOCAL SYSTEM WAS NOT MODIFIED**
- **PRODUCTION JC DATABASE WAS NOT MODIFIED**
- **GOOGLE SHEETS UNCHANGED**
- **FORMAL EXPORT UNCHANGED**
- **HOTSNET UNCHANGED**
- **NO MIGRATION**
- **NOT PUSHED**

最终状态：**READY_FOR_USER_COLLECTOR_FOLDER_ACTION_TEST**
