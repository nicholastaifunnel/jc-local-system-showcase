# 05 — 数据、数据库与备份

## 正式数据库位置

| 库 | 路径 |
|----|------|
| JC 主库 | `C:\jc-local-system\data\jc-local.db`（及 `-wal`/`-shm`） |
| Collector | `C:\jc-local-system\data\1688-order-collector\collector.db` |

覆盖：`JC_LOCAL_DATA_ROOT`、`COLLECTOR_DATA_ROOT`、`COLLECTOR_JC_DATABASE_PATH`。

## 相关文件目录

见 [`00_JC_SYSTEM_MASTER_INDEX.md`](./00_JC_SYSTEM_MASTER_INDEX.md) 关键路径表。
DB 内路径均为相对 `data/` 的相对路径（`lib/paths.ts` `relativeDataPath`）。

## Migrations（当前代码）

| # | 文件 |
|---|------|
| 001 | `migrations/001_initial.sql` |
| 002 | `002_product_transformations.sql` |
| 003 | `003_reversible_transformations.sql` |
| 004 | `004_receiving_item_management.sql` |
| 005 | `005_shipment_workflow_status.sql` |
| 006 | `006_import_audit_history.sql` |
| 007 | `007_import_repair.sql` |
| 008 | `008_short_name_batches.sql` |
| 009 | `009_live_name_suffix.sql` |
| 010 | `010_manual_whole_order_pull.sql` |
| 011 | `011_source_document_parser_version.sql` |
| 012 | `012_bundle_request_idempotency.sql` |
| 013 | `013_product_source_logistics.sql` |
| 014 | `014_unified_pdf_shipment_matching.sql` |
| 015 | `015_add_manual_hidden_to_shipment_product_links.sql` |
| 016 | `016_restock_workflow.sql` |
| 017 | `017_add_product_selling_price.sql` |

执行：`npm run db:migrate` → `scripts/migrate.ts` → `runMigrations()`。
失败回滚且不记录版本。

> **管理员 / 危险**：对正式库跑 migrate 需用户授权。应用启动也可能触发迁移检查——以 `lib/db` / `startup` 为准。

表结构细节见旧文档 `docs/DATA_MODEL.md`（001 时代）；001 之后变更以各 SQL 文件为准。正式库审计时约 **35** 张用户表（含后续 migration）。

## 导入完成态与关键表关系

- `orders` + `source_documents`：订单与 PDF 文档
- `products` + `product_transformations`：`pdf_item_index>0` 的普通 import 行（含 inactive），以及由当前拆分的变换前 snapshot 明确证明原来是 import 的保留父行，按原商品行计入导入证据；split child/bundle/manual 不重复或冒充原始导入事实
- `order_identifiers` / `product_source_logistics`：物流
- `receiving_records` / `shipment_product_links`：点货
- `export_runs` / `export_items`：Formal Export
- `schema_migrations`：已应用 migration 列表

## Collector 表（审计时）

`collector_meta`、`events`、`order_revisions`、`orders`、`processed_order_history`、`run_queue`、`runs`、`system_order_allocations`。

## 备份策略（已实现）

| 类型 | 触发 | 位置 | 保留 |
|------|------|------|------|
| 每日 DB | 当日首次启动 | `data/backups/db/` | 约 30（`lib/backup.ts` prune） |
| 完整备份 v2 | Settings 手动 | `data/backups/full/` | 不自动删 |
| SQLite API | `backup()` 而非裸拷运行中文件 | — | — |

Settings 还可：完整性检查（`PRAGMA integrity_check`）、清理过期图片（默认约 3 个月，PDF 不删）。

### 完整备份 v2 的范围与完成条件

“建立完整备份”保存 JC 主系统的 SQLite 一致性快照，以及 `data/files/pdfs/`、`shipments/`、`images/`、`source-images/` 和 `data/exports/`。归档内沿用 `data/` 相对布局；根目录 `backup-manifest.json` 记录格式版本、源路径到归档路径的映射、每个文件的 size/SHA256 与数据库/文件验证结果。以下范围以 `lib/backup.ts` 的实际根目录列表及排除项为准；“包含”仅表示该路径在创建快照时属于 v2 范围。

| 资料类别 | Backup V2 覆盖 | 不在 V2 内；需要单独处理 |
|---|---|---|
| JC 主数据库 | 包含 `data/jc-local.db` 的 SQLite 一致性快照及其中全部业务表、迁移记录和数据库设置；发布前检查 integrity、foreign keys 与数据库引用文件。 | 不包含 Collector 数据库。数据库里存储的设置或密钥也会随库进入备份，因此备份必须按敏感本地资料保管。 |
| 主系统管理的文件、图片与导出 | 递归包含 `data/files/pdfs/`、`data/files/shipments/`、`data/files/images/`、`data/files/source-images/`、`data/exports/` 中的普通文件；保持 data-root 相对路径，并校验 size/SHA256。 | 这五个根目录以外的主系统文件不属于 v2 文件覆盖范围；需要时由管理员另行纳入受控备份。 |
| Collector 数据库、编号索引与分配记录 | 不包含 `data/1688-order-collector/`；Collector allocations 保存在 Collector 自己的数据库中，也不随 JC 主库备份。 | 单独保护 Collector 数据库、`.jc-system-order-index.json` 和桌面 `系统订单 N` 输出目录，并检查它们之间的编号与订单对应关系。 |
| Collector 浏览器 Profile | 不包含 `data/1688-order-collector/profile/` 或其中的登录会话。 | 由所有者按账号安全要求单独保管；会话失效时需人工重新登录。 |
| Hotsnet prepared jobs、run state、凭证与 Profile | 不包含 `runtime/hotsnet-image-uploader/`，包括 prepared job 文件、run/checkpoint/result 资料；也不包含浏览器会话。系统指南说明密码不落库，登录状态依赖浏览器会话。 | 若需要保留可恢复任务，所有者须单独保护相应 runtime 资料，并安全管理浏览器登录状态；v2 不提供这些状态的恢复。 |
| Google 与其他凭证、外部配置 | Google OAuth/settings、Service Account 文件、仓库外凭证，以及 `.env` / `.env.local` 等不在 v2 路径内。存在主数据库中的应用设置则随 JC 主库包含。 | 凭证和外部配置须由所有者在独立的安全存储中保护；恢复时按账号与部署流程重新配置。 |
| 其他本地运行资料 | 不递归包含 `data/backups/`、运行日志、构建目录、临时输出、仓库外文件或外部平台内容。 | 任何必须保留但不在上述五个资产根目录中的资料，均需另行规划、备份和验证。 |

备份先写入唯一 `.partial` 目录。只有数据库 integrity/FK、数据库文件引用、数据库中已有的 PDF/商品图/海运 Excel SHA256、源图 manifest 引用、逐文件 SHA256 及复制前后资产稳定性全部通过，才原子发布为 `full-*` 最终目录。数据库引用的必要资产缺失、内容 hash 不一致、复制期间文件变化、路径越界、symlink/junction、磁盘或权限错误都会令本次失败；已有成功备份不会被覆盖。合法的手工点货共用 `__manual__` 文档是数据库占位记录，不对应虚构文件；只有完整匹配系统固定身份的占位行才免除文件要求。空资产根可以合法记录为空，`.partial` 目录永远不视为已发布备份。

完整备份 manifest 会记录主要排除项。主数据库可能包含后端设置与秘密，因此完整备份仍是敏感本地资产，不得提交 Git、上传 C2C 或公开分享。

没有 `backup-manifest.json` 的历史完整备份仍是旧格式；系统不会把它误报为已经通过 v2 完整性验证，也不会自动改写或删除。

## 恢复（人工受控；无生产 Restore 按钮）

**现状**：无专用 `scripts/*restore*`。推荐管理员操作：

`validateRestoredFullBackup(restoredDataRoot, manifest)` 是恢复后的只读验证 helper：它检查恢复到目标目录的数据库完整性、manifest 所列文件的 size/SHA256、数据库文件引用及源图 manifest。它不会复制备份、创建恢复目录或替换正式资料；Backup V2 不提供自动恢复或生产 Restore 按钮。

1. `stop-jc-local.bat`
2. 对 v2 完整备份先读取 `backup-manifest.json`，按 `archivePath` → `sourcePath` 映射恢复到全新的隔离目录并逐项验证 SHA256；旧格式需按其原目录结构单独人工判断
3. 在隔离目录只读打开 `jc-local.db`，检查 integrity、foreign key、业务行和数据库引用文件；确认所有检查通过后才制定正式替换计划
4. 如经授权正式恢复，替换 `data/jc-local.db` 前先保护当前文件，并按 manifest 恢复主系统文件与 exports
5. 删除陈旧 `-wal`/`-shm`（仅在确认一致备份策略后）
6. 启动并跑完整性检查

Collector 恢复同理，且须保护 `profile` 与 `.jc-system-order-index.json`。

## Reset（禁止 AI 擅自执行）

| 脚本 | 行为摘要 |
|------|----------|
| `reset-collector-data.bat` | 清运行数据；保留 profile、账号绑定、allocations、历史、正式系统订单文件夹（以脚本/README 为准） |
| `reset-collector-to-zero.bat` | 需确认短语；可归零编号并影响文件夹——**极度危险** |

## 正式库保护规则

- 测试：`TEST_DB_PATH`/`TEST_STORAGE_PATH` 不得指向正式 `data/`
- 文档/审核任务：只读打开；记录 size/mtime/sha256/integrity/counts 前后不变
- 禁止未授权：真实导入、repair 写、Sheets/Hotsnet 真传、Reset、对正式库 migrate

## OneDrive 警告

项目与 `data/` **不得**放在 OneDrive/Dropbox 等同步目录，否则 SQLite WAL 可能损坏。

## 审计指纹模板

记录：`size`、`mtime`、`SHA256`、`integrity_check`、`foreign_key_check`、`schema_migrations` 行数、主要表 `COUNT(*)`。
本轮开始指纹见最终报告。
