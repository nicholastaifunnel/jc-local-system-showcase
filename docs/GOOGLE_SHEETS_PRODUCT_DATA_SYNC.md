# Google Sheets 产品资料同步

## 功能边界

Google Sheets 是「产品资料 Excel」的第二种输出方式，不是 Formal Export，也不是 Hotsnet 流程。

用户流程：

1. 选择下单日期并查询订单  
2. 勾选订单  
3. 点击「上传到 Google Sheets」  
4. 预览分类结果  
5. 确认后同步到同一个 Spreadsheet  

原有「导出所选 Excel」保持不变。Google 未配置或失败时，Excel 下载必须继续可用。

## A:G 字段

| 列 | 标题 |
|----|------|
| A | 下单日期 |
| B | 订单单号 |
| C | 包裹 Tracking |
| D | 直播短名 |
| E | 数量 |
| F | 本钱/件（RM） |
| G | 卖价/件（RM） |

Excel 与 Google Sheets 共用 canonical builder（`lib/product-data/canonical.ts` + `lib/order-product-excel.ts`）。

卖价语义：

- `NULL`：真正空白  
- `0`：数字 0，显示 0.00  
- 正数：数字，两位小数  

禁止用本钱 fallback 卖价，禁止把 NULL 写成 0 或「未填写」。

## 推荐认证：Service Account

JC Local System 现在优先使用固定的 Google Service Account。用户在产品资料页面选择 Google 下载的 JSON，后端验证后原子保存到：

`%LOCALAPPDATA%\JC Local System\secrets\google-sheets-service-account.json`

私钥只在服务器端读取，不进入浏览器、Git、日志或正式 SQLite。目标 Google Sheet 必须分享给 Service Account 的 `client_email` 并设为「编辑者」。

Service Account 只申请：

`https://www.googleapis.com/auth/spreadsheets`

不启用 Google Drive API，也不使用 API key、domain-wide delegation 或 Workspace 管理员模拟。

「测试连接」依次验证 credential、access token、Spreadsheet、`JC产品资料`、`_JC_SYNC_LOG`、A:G 标题和编辑权限。编辑权限测试只使用 `_JC_SYNC_LOG!Z1`，测试后恢复原值并读回确认，不 append 正式订单。

## OAuth 备用兼容

旧 OAuth 暂时保留为备用：

- `GOOGLE_SHEETS_CLIENT_ID`
- `GOOGLE_SHEETS_CLIENT_SECRET`
- `GOOGLE_SHEETS_REDIRECT_URI`

认证优先级是「已验证且启用的 Service Account」→「旧 OAuth」。一次上传只会选择一种认证方式。Service Account 测试成功后不会自动删除旧 OAuth token；显式断开连接时才沿用现有本机清理机制。

## Token 位置

本机应用资料目录（不在 Git / 正式 SQLite）：

- Windows：`%LOCALAPPDATA%\JC Local System\google-sheets\`
- 可覆盖：`GOOGLE_SHEETS_APP_DATA_DIR`

文件：

- `oauth-tokens.json`
- `settings.json`（目标 spreadsheet link）
- `service-account-status.json`（只含邮箱、project ID、状态和时间；不含 private key）
- `oauth-state.json`
- `sync-requests.json`

Service Account 私钥使用独立 secrets 目录。测试必须通过 `GOOGLE_SHEETS_APP_DATA_DIR` 与 `GOOGLE_SHEETS_SECRETS_DIR` 指向临时目录。

## 目标 Spreadsheet / Sheet

- 只接受合法 Google Spreadsheet HTTPS 链接  
- 系统管理分页：
  - 可见：`JC产品资料`
  - 隐藏：`_JC_SYNC_LOG`
- 不碰其他分页  
- 若 `JC产品资料` 存在但 A1:G1 表头不一致：安全阻断，不清空、不覆盖  

## `_JC_SYNC_LOG` schema

一行对应一条产品资料输出行：

`sync_version, order_id, order_number, order_date, date_sequence, payload_hash, line_index, tracking, short_name, quantity, reference_unit_cost_myr, selling_price_myr, first_synced_at, last_synced_at`

主 identity 是内部 `order_id`。  
`payload_hash` 覆盖订单号、日期、Tracking 顺序、短名、数量、本钱、卖价（含 NULL/0 差异）。

## 日期排列

1. 日期从旧到新  
2. 同日订单连续，按 `date_sequence`  
3. 不同日期之间刚好一行完全空白  
4. 同日新订单追加到该日期区块末尾  
5. 较早日期插入正确位置，不得追加到整表最底部  
6. 更新订单保留原 `date_sequence`  

## 防重复与状态

预览分类：

- `NEW`
- `SKIPPED_EXISTING`
- `CHANGED_REVIEW_REQUIRED`（默认不更新，需勾选「更新 Google Sheets 中的现有订单」）
- `PRE_CUTOFF_EXCLUDED`（早于 2026-08-15，只保留来源与 log 证据，不写回可见 Sheet）

执行结果：

- `UPLOADED` / `UPDATED` / `SKIPPED_EXISTING` / `PRE_CUTOFF_EXCLUDED` / `CHANGED_REVIEW_REQUIRED` / `FAILED` / `WRITE_UNVERIFIED`

`WRITE_UNVERIFIED`：Google 已接受写入但读回验证失败；禁止自动重试。

## 幂等

`requestKey` = hash(spreadsheetId + sorted orderIds + payload hashes + updateOrderIds)。  
相同 key：`RUNNING` 复用状态；`COMPLETED` 返回原结果，不二次写入。

## Excel fallback

Google Service Account 未导入、旧 OAuth token 过期、API 失败、Sheet 被删、权限撤销，均不得影响 Excel 下载。

## 安全限制

- 不记录 client secret / private key / access token / refresh token
- Service Account JSON 只接受浏览器 multipart 上传，不接受客户端路径、UNC 或 symlink
- Credential 限制 64 KB，严格验证 Google service-account 字段和官方 token endpoint
- 预估单元格过大时写入前阻断  
- sync log 损坏或表头冲突时阻断  
- 测试默认 `GOOGLE_SHEETS_FAKE=1`，禁止自动测真实 Google  

## 上传最近 7 天 PDF 资料

产品资料页面另有“上传最近 7 天 PDF 资料”入口。它上传的是已经由现有 PDF 导入流程成功读取后形成的产品资料，不是把 PDF 文件附件上传至 Google Sheet。

- 范围采用 `Asia/Kuala_Lumpur` 的今天加前 6 个完整日历日，查询为 `ordered_at >= start AND ordered_at < endExclusive`。
- 候选订单直接复用单日“查询订单”的成功 PDF 资格查询；不扫描文件、不重新解析 PDF，也不读取 Collector。
- 可见历史 cutover 为 `2026-08-15`（含当天）；更早订单会在预览/同步分类为排除项，不得由自动上传或 `_JC_SYNC_LOG` reconciliation 恢复。
- 当前可见 `JC产品资料` 分页的“订单单号”列是唯一去重依据；不读取或写入本地上传历史。
- Sheet 中只要出现订单编号一次，即整单跳过；即使该订单只剩部分产品行也不会自动补齐。
- Sheet 中没有订单编号时，会使用现有 canonical A:G 映射上传该订单的全部产品行。
- 新增订单按真实下单时间旧到新、同日早到晚、缺时间排最后，并插入所属日期组末尾；既有 Sheet 订单块的相对顺序与 B:G 内容不会重排或改写。
- 每个订单使用一次原子 batch（`insertDimension` + `updateCells`）插入，多订单严格串行；首个失败或未确认结果会停止后续订单。
- 写入前会读取并严格验证 A:G 日期组、空白分隔行、订单块与重复订单结构；异常以 `GOOGLE_SHEET_CHRONOLOGICAL_INSERT_BLOCKED` 阻断，不猜测或自动修复历史。
- 写入结果不确定时先回读 Sheet 并核对预期快照；不会盲目重试。每单及全批次完成后都会再次回读验证结构与本次订单编号。
- 已存在日期组：新订单块插在该组末尾，日期 A 栏留空；新日期组：按日期升序建立组，并且与相邻组之间恰好一个 A:G 全空白行。
- 日期分隔行不计入“产品资料行”统计；预览会独立显示日期标签数、日期分隔空白行数和总插入行数。
- 手动 Checkbox 上传和最近 7 天上传共用一个上传锁，不能同时写目标分页。
- 操作前必须预览并确认；UI 不会改变当前日期、查询结果或 Checkbox 选择。

本入口不会更新 `_JC_SYNC_LOG` 或任何本地 uploaded 状态。现有手动同步仍按可见资料事实与同步记录处理，但 cutover 前订单始终排除，不能从 log 自动补回。

2026-09-06 的历史排序/cutover 是一次性维护：先保存完整 before 快照，再从可见 Sheet 移除 cutover 前订单，并只对保留订单按 DB 的 `ordered_at` 排序。它不是日常上传逻辑，也不会删除或修改 SQLite、PDF、Collector、系统订单文件夹或其他来源资料。

## 真实启用步骤

见 `JC_GOOGLE_SHEETS_SERVICE_ACCOUNT_REPORT.md`。代码阶段不连接真实 Google；最终状态是 `READY_FOR_USER_SERVICE_ACCOUNT_IMPORT`。
