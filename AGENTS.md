# AGENTS.md — AI 工作守则

## 修改本项目之前（强制）

必须先阅读：

1. [`docs/00_JC_SYSTEM_MASTER_INDEX.md`](docs/00_JC_SYSTEM_MASTER_INDEX.md) — 总入口
2. [`docs/04_FROZEN_BUSINESS_RULES.md`](docs/04_FROZEN_BUSINESS_RULES.md) — 冻结业务规则
3. [`docs/14_SECURITY_AND_SECRET_HANDLING.md`](docs/14_SECURITY_AND_SECRET_HANDLING.md) — 安全与密钥

涉及专项时继续阅读：

| 模块 | 文档 |
|------|------|
| 日常操作 | `docs/03_DAILY_OPERATIONS_RUNBOOK.md` |
| 数据库/备份 | `docs/05_DATA_DATABASE_AND_BACKUP.md` |
| 1688 Collector | `docs/06_1688_ORDER_COLLECTOR_GUIDE.md` |
| 导入/点货/套装 | `docs/07_PRODUCT_IMPORT_RECEIVING_AND_BUNDLES.md` |
| Google Sheets | `docs/08_GOOGLE_SHEETS_GUIDE.md` |
| Hotsnet | `docs/09_HOTSNET_IMAGE_UPLOAD_GUIDE.md` |
| Export/物流 | `docs/10_FORMAL_EXPORT_AND_LOGISTICS.md` |
| 故障 | `docs/11_TROUBLESHOOTING.md` |
| 测试/发布 | `docs/12_TESTING_RELEASE_AND_RECOVERY.md` |
| 交接 | `docs/13_AI_HANDOFF_CONTEXT.md` |

## 文档权威与历史资料

- 当前系统唯一总入口：`docs/00_JC_SYSTEM_MASTER_INDEX.md`
- 任何 AI **不得**把根目录或 `docs/archive/` 中的历史报告当作当前系统规格
- `docs/archive/` 默认禁止作为当前实现、操作或审核依据
- 历史资料与当前代码冲突时，以**当前代码、测试及权威文档**为准
- 修改系统前必须先阅读总入口、冻结规则和安全文档
- 不得仅凭文件名含有 `FINAL`、`REPORT`、`MASTER` 就假设它是当前权威文件
- 必须检查文档的 `document_status` 和 `authority`
- `historical-only` 或 `archived` 文件只能用于历史调查

## 保护用户工作区

禁止：`git reset`、覆盖性 `git checkout`、`git clean`、`git stash`、discard、删除用户文件。
禁止：`git add .` / `git add -A` / `git commit -a` / force push。
必须保留全部已有 dirty 与 untracked 文件。

## 正式资料

未经用户本会话明确授权，禁止：

- 写 `data/jc-local.db` 或 Collector 正式库
- 真实 1688 收集 / Retry / Reset
- 真实商品导入、repair 写、套装改、Receiving 保存
- 真实 Google Sheets / Hotsnet / Formal Export
- 对正式库 Migration

测试只用临时 DB 与 fixture。

## Next.js 版本注意

<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

## 远程仓库

唯一官方远程：`https://github.com/nicholastaifunnel/jc-local-system.git`
不要推送到 `nicholastaifunnel/jc-system`。
