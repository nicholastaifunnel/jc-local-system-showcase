# JC Google Sheets Service Account 实施与验证报告

## 1. 交付状态

- 开始 HEAD：`beedc01`
- 实现完成 HEAD：`ae5be97b7acb854469275e3dc6b771256319373f`
- 实现提交：`ae5be97 feat: support service account Google Sheets connection`
- 报告提交：本报告所在的 `docs: record Google Sheets service account validation` 提交
- 最终状态：`READY_FOR_USER_SERVICE_ACCOUNT_IMPORT`
- 证据等级：`CODE AND TESTS REVIEWED — VERIFIED`

本阶段只完成代码、隔离测试和用户可操作界面。没有导入真实 Service Account JSON，没有连接真实 Google API，没有写入真实 Google Sheet，也没有执行 453 笔订单重新上传。

## 2. 旧 OAuth 审核与根因

现有 Google Sheets 设置仍保存在当前 Windows 用户的本机应用资料目录：

`%LOCALAPPDATA%\JC Local System\google-sheets\settings.json`

OAuth token 的预期文件是：

`%LOCALAPPDATA%\JC Local System\google-sheets\oauth-tokens.json`

只读审核结果：

- `settings.json` 存在，目标 Spreadsheet 设置仍在；
- `oauth-tokens.json` 不存在；
- `oauth-state.json` 不存在；
- 因此当前没有可复用的 access token 或 refresh token，系统只能报告 OAuth 未连接或授权已失效；
- 现有业务只需要 Google Sheets API；旧 OAuth 额外使用 userinfo email 取得账号显示资料；
- 没有发现 Google Drive API 调用，也不需要新增 Drive scope；
- 目标 Spreadsheet ID 从用户保存的 Google Sheets URL 安全解析，并存放在 repo 外的 settings 文件；
- 上传仍由原有 snapshot、hash、隐藏 `_JC_SYNC_LOG`、requestKey 和 batch write 流程负责；
- 前端不接触 OAuth token、Service Account private key 或完整 credential JSON。

本任务没有删除旧 OAuth。它继续作为 Service Account 未启用时的 fallback。

## 3. 新认证架构

认证优先级固定为：

1. 已通过连接测试并启用的 Service Account；
2. 否则使用原有 OAuth；
3. 同一个请求只会选择一种认证方式，不会双认证或重复上传。

后端使用官方 `google-auth-library` 建立 Google Auth client，唯一申请的 scope 是：

`https://www.googleapis.com/auth/spreadsheets`

没有启用 Google Drive API，也没有申请 Drive scope、domain-wide delegation、管理员模拟或 API key。

Service Account 成功测试后，auth mode 切换为 `service_account`。旧 OAuth token 不会被本任务自动删除；若本机未来存在旧 token，它会保留但不参与 Service Account 模式的请求。用户执行“断开连接”时会沿用安全断开逻辑：清除 OAuth token、停用 Service Account 连接状态，但保留已导入的 Service Account credential 文件，且不删除 Google Sheet 数据。

## 4. Credential 导入与私有存储

用户只可通过设置页面选择本机 JSON 文件。浏览器不能提交任意服务器路径、目录、UNC 路径或 symlink 目标。

后端验证：

- JSON 格式；
- `type = service_account`；
- `project_id`、`private_key_id`、`private_key`、`client_email` 存在；
- `client_email` 以 `.iam.gserviceaccount.com` 结尾；
- private key 有合法 PEM 标记；
- `token_uri` 必须精确为 `https://oauth2.googleapis.com/token`；
- 不接受未知 credential 字段或其他 credential 类型；
- 最大文件大小为 64 KB；
- 非 JSON、路径字符串、UNC、目录、非普通文件及 symlink 均拒绝。

正式凭证位置动态解析为：

`%LOCALAPPDATA%\JC Local System\secrets\google-sheets-service-account.json`

没有硬编码用户名 `HP`。测试通过 `GOOGLE_SHEETS_SECRETS_DIR` 使用临时目录，未触碰正式 secrets 路径。

写入方式：

- 自动建立私有目录；
- 先完整验证新 credential；
- 写入同目录临时文件；
- 关闭文件后原子 rename；
- 失败时保留旧 credential；
- 文件 mode 请求为 `0600`，目录请求为 `0700`；
- Windows 上 best-effort 使用 `icacls` 限制为当前用户；
- 私钥不写 Git、不写正式 SQLite、不写日志、不返回浏览器；
- API 只返回 client email、project ID、credential 状态和脱敏错误；
- 系统不会主动删除用户 Downloads 中的原始 JSON，UI 会提醒连接成功后由用户自行删除该副本。

Credential 的非敏感状态另存于 repo 外的 Google Sheets app-data 目录，仅包含 auth mode、client email、project ID、状态和时间，不包含 private key。

## 5. 测试连接

“测试连接”按以下顺序执行：

1. credential 格式有效；
2. 能取得 access token；
3. Spreadsheet 可读取；
4. `JC产品资料` 和 `_JC_SYNC_LOG` 存在；
5. `JC产品资料!A1:G1` 标题与固定规格一致；
6. 验证写入权限。

写权限测试使用 `_JC_SYNC_LOG!Z1`：

- 先读取并保存原值；
- 写入唯一测试标记；
- 读回确认；
- 恢复原值，原来为空时清除；
- 再次读回确认恢复成功。

测试不会 append 到正式 A:G 订单资料区，不会修改标题、格式或公式，不会删除资料、排序历史行或清空 Sheet。

错误信息已区分：

- 没有访问权限：显示 Service Account email，并指引将该 email 分享为“编辑者”；
- 只有 Viewer 权限：明确提示改为“编辑者”；
- worksheet 缺失：明确列出 `JC产品资料` 或 `_JC_SYNC_LOG`；
- 标题冲突：阻断写入，不猜测列位、不覆盖标题；
- 清理或恢复验证失败：连接测试失败，不返回假成功。

## 6. UI 变化

`/export?mode=product-excel` 的 Google Sheets 设置区域现在持续显示：

- 当前连接方式；
- credential 状态：未导入、已导入、无效；
- Service Account email；
- project ID；
- 已保存的目标表格；
- 连接状态；
- 导入或更换凭证；
- 保存表格链接；
- 测试连接；
- 断开连接；
- OAuth fallback。

旧 OAuth 失效时会优先引导导入 Service Account。private key 永远不会显示。现有深色主题保持，390 × 844 手机 viewport 的 Playwright 验证通过。

## 7. Google Sheets 业务规则保持

本任务没有改变：

- A:G 字段、标题或列顺序；
- canonical 产品资料 builder；
- 日期旧到新排序；
- 同日按真实时间早到晚；
- 缺时间排最后；
- checkbox 勾选顺序不控制上传顺序；
- 已有历史行不重排；
- `_JC_SYNC_LOG` hash 和去重；
- NEW、SKIPPED、CHANGED、UPDATED、WRITE_UNVERIFIED 行为；
- requestKey 幂等；
- batch write、retry 和 failure 处理；
- 正式 JC 数据库 uploaded 状态。

没有执行 453 笔正式重新上传。

## 8. 自动化验证

所有 Google 验证均使用 fake adapter、mock access token 或临时 fixture；没有提交真实 credential JSON。

- 新 Service Account unit / route tests：28 PASS
- 全部 Unit：52 个测试文件，387 PASS
- 新 Service Account Integration：3 PASS
- 全部 Integration：39 个测试文件，222 PASS
- Google Sheets Playwright 定向测试：3 PASS
- 全部 Playwright：82 PASS，4 SKIPPED，0 FAILED
- lint：PASS，0 errors；321 个既有 warning，主要来自既有 `.playwright-cli` 资料
- typecheck：PASS
- production build：PASS
- build 有 11 个既有 Turbopack broad file-pattern warning，不影响构建完成
- `git diff --check`：PASS

覆盖范围包括合法与非法 credential、缺失字段、大小限制、非 JSON、UNC、任意路径、symlink 防护、原子替换、旧凭证保留、API 私钥隔离、最小 scope、认证优先级、OAuth fallback、无权限、Viewer、缺 worksheet、标题冲突、无痕写入恢复、刷新与移动端 UI，以及既有排序和历史资料不重排。

## 9. 正式数据库证据

开始与实现提交后结果完全相同：

- 文件：`C:\jc-local-system\data\jc-local.db`
- Size：`4,239,360`
- mtime UTC：`2026-07-25T13:52:29.6729859Z`
- SHA256：`7691836C6FB7D0EFEB41B491ED94C4C77FA570EAB88E24D97D4B2BFB58409028`
- `PRAGMA integrity_check`：`ok`
- `PRAGMA foreign_key_check`：`0`
- `PRAGMA user_version`：`0`
- Migration max：`17`
- Orders：`454`
- Products：`1,641`

正式订单、产品、顾客和 uploaded 状态均未修改。没有 Migration。

## 10. Git 与用户资料保护

- 实现只精确 stage 本任务代码、测试、依赖锁和正式文档；
- 没有执行 reset、checkout、clean、stash、`git add .`、`git add -A` 或 `git commit -a`；
- 用户既有 dirty / untracked 报告、备份、output、tmp 和运行资料全部保留；
- 没有提交真实 JSON、private key、access token、OAuth token、正式 DB 或 Google Sheet 资料；
- 没有 Push。

## 11. 用户真实验收边界

下一阶段由用户在 UI 手动：

1. 选择 Google 下载的 Service Account JSON；
2. 将目标 Google Sheet 分享给页面显示的 Service Account email，并设为“编辑者”；
3. 保存原有 Google Sheets link；
4. 点击“测试连接”；
5. 确认无痕测试成功后停止。

在用户另行明确批准前，不得上传 453 笔订单、重排历史、清空 Sheet、建立正式订单行、修改标题、公式或格式。

## 12. 最终声明

- SERVICE ACCOUNT AUTHENTICATION IS AVAILABLE
- THE PRIVATE KEY IS BACKEND ONLY
- THE PRIVATE KEY IS NOT STORED IN GIT
- THE PRIVATE KEY IS NOT STORED IN THE PRODUCTION DATABASE
- THE TARGET SHEET MUST BE SHARED WITH THE SERVICE ACCOUNT AS EDITOR
- GOOGLE SHEETS ORDERING RULES ARE UNCHANGED
- NO PRODUCTION SHEET DATA WAS CLEARED
- NO 453-ORDER REUPLOAD WAS EXECUTED
- PRODUCTION BUSINESS DATA WAS NOT MODIFIED
- NOT PUSHED
- READY_FOR_USER_SERVICE_ACCOUNT_IMPORT
