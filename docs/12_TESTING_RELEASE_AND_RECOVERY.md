# 12 — 测试、发布与恢复

## 测试分层

| 层 | 配置 | 命令 | 隔离 |
|----|------|------|------|
| Unit | `vitest.config.ts` → `tests/unit` | `npm test` | 临时 DB |
| Integration | `vitest.integration.config.ts` | `npm run test:integration` | 临时 DB |
| E2E | `playwright.config.ts` → `tests/e2e` | `npm run test:e2e` | 独立端口/数据（常见 3848） |
| Collector | 工具包内 vitest | `cd tools/1688-order-collector && npm test` | 工具测试数据 |
| Hotsnet | `node --test` | `cd tools/hotsnet-image-uploader && npm test` | fake |

## 质量门

```powershell
npm run lint
npm run typecheck
npm run test
npm run test:integration
npm run build
npm run verify   # lint+typecheck+test+integration+build
```

## 正式库保护

- `lib/paths.ts` 拒绝测试路径落在生产 `data/`
- E2E/集成应设 `JC_LOCAL_DATA_ROOT` 或 `TEST_*`
- **文档任务与日常 CI 不得写正式库**

## 只读本机状态诊断

- 使用 `node scripts/read-only-system-status.mjs` 输出本机状态 JSON；可用 `--root <path>` 指定合成测试根目录。
- 该命令只读取 `package.json` 版本、磁盘 `.next/BUILD_ID` 和现有 `.jc-local.pid`，并用 signal 0 做 PID 存活检查；不启动服务、不调用路由、不创建文件，也不推断运行进程加载的 build ID 或 Git HEAD。无法验证的字段为 `UNKNOWN`。
- `/api/health` 与 readiness 请求可能执行初始化。`JC_SKIP_STARTUP_MAINTENANCE=1` 只跳过初始化之后安排的维护任务；它不保证跳过初始化或迁移。

涉及构建或 E2E 时，应从待验收的已提交来源建立独立 TEMP 工作副本并使用独立 `.next`、端口、`TEST_DB_PATH` 与 `TEST_STORAGE_PATH`，避免覆盖运行中正式构建。完整备份恢复演练同样只使用合成 TEMP 数据：恢复到另一个空 TEMP data root，删除/隔离原 TEMP 来源后，再只读检查 DB integrity/FK、业务行、manifest 文件 SHA256、数据库文件引用、source-image manifest 与历史导出；不得用正式 DB 做演练。

本轮八项修复的重点回归包括：loopback 启动、Settings secret 不回传、变换取消原子性、拆分后的原始导入证据、Receiving 非法数量零写入、数量变化不改单位本钱、每日备份成功标记，以及 full backup v2 的独立恢复。

## 发布到 GitHub（本仓库约定）

1. 确认 remote 仅为 `nicholastaifunnel/jc-local-system`
2. secrets 扫描通过；无 DB/PDF/真图/凭证入轨
3. 精确 `git add` 允许文件；禁止 `git add .`
4. 保护用户已有 dirty/untracked
5. `git push -u origin HEAD:main`（或当前正式分支策略）；**禁止 force push**
6. 验证 GitHub Private、文档可读、敏感文件不存在

## 恢复演练（管理员）

1. 停服务
2. DB-only 恢复从 `data/backups/db/` 取近日备份；主系统文件恢复使用带 `backup-manifest.json` 的 `data/backups/full/` v2 备份
3. 先复制备份到安全处
4. 替换 DB（保留替换前副本）
5. 启服务 + integrity
6. 抽查订单/商品数；v2 full backup 还须按 manifest 验证全部恢复文件与数据库引用

Collector：同时考虑 index JSON、allocations、profile（登录）与桌面系统订单文件夹一致性。

## 迁移发布注意

- 新 migration 必须有测试或验收报告
- 对正式库 migrate 需用户授权
- 记录 `schema_migrations` 前后

## 已知测试稳定化

历史提交中有 Playwright matcher 稳定化、product code select 交互稳定化等——跑 e2e 失败时先看是否环境/时序问题，再查业务回归。
