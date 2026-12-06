# 01 — 系统架构

事实来源：当前代码（`app/`、`lib/`、`tools/`、启动脚本）。文档基线 HEAD：`b4c7dd8`。

## 总览

```
┌─────────────────────────────────────────────────────────────┐
│  JC Local System (Next.js 16)  http://localhost:3847         │
│  app/ pages + app/api/*  →  lib/*  →  data/jc-local.db      │
│  Formal Export → tools/hotsnet-image-uploader (CLI, 无端口) │
└───────────────────────────┬─────────────────────────────────┘
                            │ 手动导入「系统订单 N」
┌───────────────────────────▼─────────────────────────────────┐
│  1688 Order Collector (独立 Node)  http://localhost:3858    │
│  Playwright Chromium + collector.db                          │
│  输出：Desktop\JC SYSTEM 订单\系统订单\系统订单 N\          │
└─────────────────────────────────────────────────────────────┘
```

Collector **不会**自动调用 JC 导入 API；用户在 `/import` 手动选择文件夹。

## 技术栈（已实现）

| 层 | 技术 |
|----|------|
| UI | Next.js App Router 16.2.10、React 19、Tailwind 4 |
| API | `app/api/**/route.ts` |
| DB | SQLite + `better-sqlite3` |
| PDF | `pdf-parse` + 确定性 parser `deterministic-parser-v12` |
| Excel | `exceljs` / `xlsx` |
| Google | `google-auth-library` + Sheets REST |
| 图片 | `sharp` |
| Collector | Playwright Chromium、独立 package |
| Hotsnet | 独立 CLI 引擎，由 `lib/hotsnet-uploader/` 编排 |

## 目录结构（关键）

| 路径 | 作用 |
|------|------|
| `app/` | 页面与 API routes |
| `components/` | UI 组件 |
| `lib/` | 业务逻辑 / DB / Sheets / Export / Hotsnet 桥 |
| `migrations/` | SQL migrations `001`–`017` |
| `scripts/` | 迁移与运维脚本（多数需授权才可对正式库执行） |
| `tests/` | unit / integration / e2e + fixtures |
| `tools/1688-order-collector/` | Collector |
| `tools/hotsnet-image-uploader/` | Hotsnet 引擎 |
| `docs/` | 本操作系统文档 |
| `data/` | **正式资料（gitignore，禁止提交）** |
| `runtime/` | Hotsnet 等运行时（gitignore） |
| `fixtures/` | 部分本地/测试资料 |

## 启动链路

### Production 风格日常启动

1. `start-jc-local.bat` 检查端口 `3847` 与 `.jc-local.lock` / `.jc-local.pid`
2. 若已监听 → 仅打开浏览器
3. 否则 `npm run start`（`next start -p 3847`），日志写 `data\logs\server.log`
4. 轮询 `GET /api/health` 最多 30×2s
5. 打开 `http://localhost:3847`

`instrumentation.ts` / `lib/startup.ts` 在进程启动时确保数据目录、跑迁移检查、日备份等（以代码为准）。

### Development

```powershell
npm run dev   # next dev -p 3847
```

### 安装

`install.bat`：`npm install` → rebuild `better-sqlite3`/`sharp` → 安装 Hotsnet 依赖与 Playwright Chromium → `npm run db:migrate`。

### Collector

`start-1688-collector.bat`：默认 `1688_COLLECTOR_PORT=3858` → `npm run build` → 校验已运行 build → `node dist\src\collector-cli.js`。

## 数据路径解析

`lib/paths.ts`：

- 默认 `DATA_ROOT = <cwd>/data`，`DB_PATH = data/jc-local.db`
- 可用 `JC_LOCAL_DATA_ROOT` 覆盖
- 测试必须同时设 `TEST_DB_PATH` + `TEST_STORAGE_PATH`，且不得落在正式 `data/`

## 数据库迁移

- 文件：`migrations/001_initial.sql` … `017_add_product_selling_price.sql`
- 入口：`npm run db:migrate` → `scripts/migrate.ts` → `lib/db/index.ts` `runMigrations()`
- 版本记录表：`schema_migrations`（非 `PRAGMA user_version`；正式库 `user_version` 可为 0）

当前正式库已应用 **17** 条 migration（审计时 `schema_migrations` count = 17）。

## 安全边界（架构层）

| 边界 | 机制 |
|------|------|
| 单实例 | 端口 + lock/pid |
| 正式库保护 | 测试路径拒绝生产 `data/` |
| 导入幂等 | `order-import-completion.ts` + 锁 `order-import-lock.ts` |
| Google 凭证 | 仓库外 `%LOCALAPPDATA%\JC Local System\` |
| Collector 会话 | 专用 profile，不进 Git |

## 与旧文档差异（已确认）

| 项 | 旧 master spec | 当前代码 |
|----|----------------|----------|
| 页面数 | 约 9 | 11（含 `/restock`、`/hotsnet-upload`） |
| Parser | 历史 v6–v11 报告 | **现行 v12** |
| Collector | 曾短暂集成后 rollback | **独立端口 3858**（`9befddc` revert） |

## 待确认

- Settings UI 是否覆盖全部环境变量配置项（部分仅 env）。
- 完整 backup「恢复」无专用脚本，主要为人工从 `data/backups/` 复制（见 05）。
