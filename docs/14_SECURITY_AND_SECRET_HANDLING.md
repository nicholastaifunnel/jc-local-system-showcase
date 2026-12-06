# 14 — 安全与密钥处理

## 原则

1. 正式业务资料与凭证**永不**进入 GitHub
2. 顾客 PII（姓名/电话/地址）、订单与物流详情视为敏感
3. 测试只用假凭证与临时 DB
4. AI 不得扫描后把真实密钥写进文档

## 凭证实际存放位置（仓库外）

| 资料 | 默认位置 |
|------|----------|
| Google OAuth tokens | `%LOCALAPPDATA%\JC Local System\google-sheets\oauth-tokens.json` |
| Google Sheets settings | `%LOCALAPPDATA%\JC Local System\google-sheets\settings.json` |
| Service Account JSON | `%LOCALAPPDATA%\JC Local System\secrets\google-sheets-service-account.json` |
| Collector 登录会话 | `data\1688-order-collector\profile\` |
| DeepSeek 等 | Settings / env（勿提交 `.env`） |
| Hotsnet | 仅浏览器会话；不落库密码 |

可用 `GOOGLE_SHEETS_APP_DATA_DIR` / `GOOGLE_SHEETS_SECRETS_DIR` 覆盖（测试用）。

## 禁止提交的模式

- `.env`、`.env.local`、`.env.*`（保留 `.env.example`）
- `*.db`、`*.db-wal`、`*.db-shm`
- `data/`、`backups/`、`runtime/`、`profiles/`、`secrets/`、`output/`、`tmp/`
- 真实 `*.pdf`、真实商品图
- `credentials.json`、`client_secret*.json`、`oauth-tokens.json`、`google-sheets-service-account.json`
- Playwright 浏览器缓存、诊断包、截图中的顾客信息

## 允许提交

- `.env.example`（无真实值）
- `tests/fixtures` 脱敏文本 / **明确假**私钥字符串（如 `THIS_IS_A_TEST_FIXTURE_NOT_A_REAL_PRIVATE_KEY`）
- 代码里的字段名 `client_secret` / 校验 `BEGIN PRIVATE KEY` 字符串（非真实密钥）

## Push 前检查清单

```powershell
git ls-files
git status --short
# 确认无 .db / 真 pdf / 真凭证路径
git rev-list --objects --all | findstr /i ".db .env pem credentials token"
# 内容高信号扫描：BEGIN PRIVATE KEY / AIza / 真实 refresh token 值
```

若 **Git 历史**曾提交真实敏感资料：

```
GIT_HISTORY_CONTAINS_SENSITIVE_DATA
```

→ **停止 Push**；报告需清理历史；**本任务不得擅自 filter-branch/BFG 重写**。

本轮审计：历史中的 `BEGIN PRIVATE KEY` 仅出现在校验逻辑与测试假夹具；未发现真实 `AIza` key；tracked `.db`/`.pdf`/真实图片 = 0。

## .gitignore

根目录 `.gitignore` 已覆盖 data、db、env、runtime、collector 产物、备份等。修改忽略规则用单独 chore commit。

## 运行时安全行为

- 主系统的正式 `dev`/`start` 命令只监听 `127.0.0.1:3847`，供本机访问；不对局域网公开。
- Settings GET/PATCH 只公开 API key 的 configured/masked 状态，不返回已保存的真实 key；DeepSeek 连接测试响应只返回测试结果或错误，也不回显已保存或临时提供的 key。浏览器 API key 输入使用独立临时草稿，留空不会覆盖既有 key。
- 路径解析防目录穿越（`resolveDataPath`）
- 测试拒写生产 data
- import repair 需 `confirmWrite`
- Collector 危险点击拦截、白名单打印 URL
- Hotsnet 新审核并上传任务需用户勾选同一份 `Live_Import.xlsx` 已导入，并点击一次明确的“开始审核并上传”按钮；服务端仍校验内部 `confirmUpload='UPLOAD'` 标记。历史上传接口继续按原确认协议运行。
- full backup v2 虽排除仓库外凭证、Collector 和浏览器会话，但主 SQLite 可能包含后端设置/秘密；完整备份及其 manifest 只能作为敏感本地资产保管，不上传 Git/C2C。

## 事故响应（概念）

1. 立刻轮换已泄露的 Google/API 密钥
2. 使 1688/Hotsnet 会话失效并重登
3. 从 GitHub 移除敏感文件（历史清理需单独授权）
4. 审计谁有仓库访问权

## AI 禁令摘要

不得读取后回显完整 private_key / refresh_token / 顾客地址到聊天或文档。
文档只写**路径与类型**，不写密钥内容。
