# 02 — 功能目录（已实现）

仅列代码可证明的功能。计划中/未接线功能单独标注。

## 页面

| 路由 | 文件 | 用途 |
|------|------|------|
| `/` | `app/page.tsx` | 控制台 |
| `/import` | `app/import/page.tsx` | 子文件夹 PDF+图片导入、recheck、repair |
| `/short-names` | `app/short-names/page.tsx` | DeepSeek 短名批次 |
| `/products` | `app/products/page.tsx` | 商品池、售价、数量、套装/拆分、直播后缀 |
| `/shipments` | `app/shipments/page.tsx` | 海运 Excel、匹配、workflow、手动整单拉取 |
| `/receiving` | `app/receiving/page.tsx` | 点货确认、编码、显隐、手工商品 |
| `/restock` | `app/restock/page.tsx` | 补货流转 |
| `/export` | `app/export/page.tsx` | Formal Export、订单商品 Excel、Sheets |
| `/hotsnet-upload` | `app/hotsnet-upload/page.tsx` | 直播图片上传编排 |
| `/pdf-library` | `app/pdf-library/page.tsx` | 已导入 PDF 浏览下载 |
| `/settings` | `app/settings/page.tsx` | 设置、备份、完整性、DeepSeek 测试、Sheets 凭证 |

## API 分组（`app/api`）

### 系统

| 方法 | 路径 | 作用 |
|------|------|------|
| GET | `/api/health` | 健康与版本 |
| GET | `/api/dashboard` | 仪表统计 |
| GET/PATCH | `/api/settings` | 设置 |
| POST | `/api/settings/test-deepseek` | DeepSeek 连通 |
| GET | `/api/maintenance/integrity` | DB 完整性 |
| POST | `/api/maintenance/backup` | 备份 |
| POST | `/api/maintenance/cleanup-images` | 清理过期图 |

### 导入

| 方法 | 路径 | 作用 |
|------|------|------|
| GET/POST/PATCH | `/api/import/runs` | 导入 run |
| POST | `/api/import/subfolder` | 子文件夹导入 |
| POST | `/api/import/recheck` | 只读/校验 recheck |
| POST | `/api/import/repair` | 受控修复（需 `confirmWrite=true`） |

### 商品

| 方法 | 路径 | 作用 |
|------|------|------|
| GET | `/api/products` | 列表（active shape） |
| GET/PATCH | `/api/products/[id]` | 详情/修改 |
| PATCH | `/api/products/[id]/selling-price` | 售价 MYR |
| GET/PATCH | `/api/products/[id]/quantity` | 数量 |
| GET/PATCH | `/api/products/[id]/live-name-suffix` | 直播名后缀 |
| GET/POST/DELETE | `/api/products/[id]/bundle-images` | 套装图 |
| POST | `/api/products/bundle` | 整合套装 |
| POST | `/api/products/split` | 拆分 |
| POST | `/api/products/transformations/cancel` | 取消变换 |
| GET/POST/DELETE | `/api/product-images/[productId]` | 商品图 |
| POST | `/api/product-images/swap` | 换图 |
| GET | `/api/short-names` | 短名状态 |
| GET/POST | `/api/short-names/generate` | 短名批次控制 |

### 海运 / 点货 / 补货

| 方法 | 路径 | 作用 |
|------|------|------|
| GET | `/api/shipments` | 列表 |
| POST | `/api/shipments/import` | 导入 Excel+匹配 |
| POST | `/api/shipments/parse` | 仅解析 |
| GET/PATCH | `/api/shipments/[id]` | 详情 |
| POST | `/api/shipments/[id]/match` | 重匹配 |
| GET | `/api/shipments/[id]/unmatched` | 未匹配 |
| GET | `/api/shipments/[id]/unmatched-trackings` | 未匹配运单 |
| GET/PATCH | `/api/shipments/[id]/workflow-status` | workflow |
| POST/DELETE | `/api/shipments/[id]/manual-order-pulls`… | 手动整单拉取 |
| GET | `/api/orders/by-pdf-tracking` | 按 PDF tracking 查单 |
| GET | `/api/receiving` | 点货列表 |
| POST | `/api/receiving/add` | 手工加点货商品 |
| POST | `/api/receiving/transform` | 变换 |
| POST | `/api/receiving/visibility` | 显隐 |
| PATCH | `/api/receiving/[id]` | 更新 |
| POST | `/api/receiving/[id]/unconfirm` | 在未完成海运的商品详情中将已点货安全恢复为待点货 |
| PATCH | `/api/receiving/[id]/product-code` | 商品编号 |
| POST | `/api/receiving/manual-product/delete` | 删手工商品 |
| GET | `/api/restock` | 补货列表 |
| POST | `/api/restock/move` | 移入补货 |
| POST | `/api/restock/status` | 状态 |
| POST | `/api/restock/transfer` | 转移 |
| POST | `/api/restock/transfer/preflight` | 预检 |

Receiving 商品详情中的「取消点货」只在当前 Receiving 记录为 `confirmed` 且海运未完成时显示。确认后仅执行 `confirmed → draft` 并清除 `confirmed_at`；商品编号、已收数量及其他商品资料全部保留。

### 导出 / PDF

| 方法 | 路径 | 作用 |
|------|------|------|
| GET | `/api/export/preview` | Formal 预览 |
| POST | `/api/export/run` | 执行 Formal Export |
| GET | `/api/export/download` | 下载产物 |
| POST | `/api/export/open-folder` | 打开导出目录 |
| GET | `/api/export/order-products/orders` | 订单商品 Excel 订单列表 |
| POST | `/api/export/order-products/excel` | 生成订单商品 Excel |
| GET | `/api/pdf-library` | PDF 列表 |
| GET | `/api/pdf-library/download` | 下载 PDF |

### Google Sheets

| 方法 | 路径 | 作用 |
|------|------|------|
| GET/PUT/DELETE | `/api/google-sheets/settings` | 表设置 |
| GET | `/api/google-sheets/status` | 状态 |
| POST | `/api/google-sheets/oauth/start` | OAuth 开始 |
| GET | `/api/google-sheets/oauth/callback` | OAuth 回调 |
| GET/POST | `/api/google-sheets/service-account` | Service Account |
| POST | `/api/google-sheets/test-connection` | 测连接 |
| POST | `/api/google-sheets/disconnect` | 断开 |
| POST | `/api/google-sheets/preview` | 同步预览 |
| POST | `/api/google-sheets/sync` | 执行同步 |
| POST | `/api/google-sheets/recent-seven-days/preview` | 近 7 天预览 |
| POST | `/api/google-sheets/recent-seven-days/start` | 近 7 天上传开始 |
| GET | `/api/google-sheets/recent-seven-days/status` | 近 7 天状态 |
| GET/POST | `/api/google-sheets/fake-test` | 仅 fake 模式 |

### Hotsnet

| 方法 | 路径 | 作用 |
|------|------|------|
| GET | `/api/hotsnet-uploader/health` | 引擎健康 |
| GET | `/api/hotsnet-uploader/export-runs` | 可选 Formal Export |
| POST | `/api/hotsnet-uploader/prepare` | 准备队列 |
| GET | `/api/hotsnet-uploader/prepares/[prepareId]` | 准备状态 |
| POST | `/api/hotsnet-uploader/preflight` | Preflight |
| POST | `/api/hotsnet-uploader/dry-run/start` | Dry Run |
| POST | `/api/hotsnet-uploader/upload/start` | 正式上传 |
| GET | `/api/hotsnet-uploader/runs/[runId]` | Run 状态 |
| POST | `.../stop` / `resume` / `retry-failed` / `verify-existing` | 控制 |
| POST/GET | `/api/hotsnet-uploader/large-jobs/*` | 大批次任务 |

## lib 关键模块

| 模块 | 路径 | 职责 |
|------|------|------|
| 路径/启动 | `lib/paths.ts`, `startup.ts`, `backup.ts` | 目录、备份 |
| DB | `lib/db/index.ts` | 连接、迁移、设置 |
| 导入完成态 | `lib/order-import-completion.ts` | `IMPORT_COMPLETED` 等 |
| 导入锁 | `lib/order-import-lock.ts` | 并发保护 |
| PDF | `lib/pdf-parser.ts`, `pdf-parser-core.ts` | 确定性解析 |
| 图片匹配 | `lib/source-image-reconciliation.ts` | 序号/单图规则 |
| 套装 | `lib/product-transformation.ts`, `split-bundle.ts` | bundle/split |
| 活跃形状 | `lib/active-product-shape.ts` | 列表可见性 |
| 售价 | `lib/selling-price.ts` | MYR 售价 |
| 直播名 | `lib/live-display-name.ts` | short + suffix |
| 匹配 | `lib/matching.ts`, `tracking.ts` | 物流匹配 |
| 导出 | `lib/export.ts` | Formal Live Import |
| Sheets | `lib/google-sheets/*`, `order-chronology.ts` | 同步与近 7 天 |
| Hotsnet | `lib/hotsnet-uploader/*` | 编排 CLI |

## Collector 功能（独立）

见 [`06_1688_ORDER_COLLECTOR_GUIDE.md`](./06_1688_ORDER_COLLECTOR_GUIDE.md)。主要能力：扫码登录、近 7 天扫描、最旧优先收集、打印 PDF、图片下载、Manifest、系统订单发布、Review/Retry、状态色。

## 非功能 / 明确不做（代码证明）

- Collector **不**自动写入 JC 导入（集成曾引入后已 rollback）。
- Hotsnet **不**保存登录密码；用户在 Playwright 窗口人工登录。
- 普通导入商品 **无** 通用硬删除 API；inactive 来自 bundle/split。
- AI/DeepSeek **不**解析订单事实；仅短名等辅助。

## 待确认 / 计划中

- 专用一键 restore 脚本：未找到（人工从备份恢复）。
- 部分验收报告中的一次性生产清理脚本：需用户授权才可对正式库执行，非正式日常功能。
