# JC Local System — 总入口（所有 AI 必读）

> **任何 AI / 开发者修改本项目之前，必须先阅读本文件，以及**
> [`04_FROZEN_BUSINESS_RULES.md`](./04_FROZEN_BUSINESS_RULES.md) 与
> [`14_SECURITY_AND_SECRET_HANDLING.md`](./14_SECURITY_AND_SECRET_HANDLING.md)。

---


## 文档权威等级

### 第一等级：当前事实来源

1. 当前真实代码
2. 当前数据库 schema 和 migration
3. 当前自动测试
4. 本总入口文档
5. 冻结业务规则（docs/04_FROZEN_BUSINESS_RULES.md）
6. 对应专项文档（docs/01–docs/15）

### 第二等级：当前验收与发布报告

- JC_LOCAL_SYSTEM_COMPLETE_DOCUMENTATION_AND_GITHUB_REPORT.md
- 当前未被标记为 archived / historical-only 的专项验收报告

### 第三等级：历史资料

- docs/archive/

历史资料不能覆盖当前代码或当前权威文档。
docs/archive/ **不属于默认阅读范围**。

## AI必读顺序

1. AGENTS.md
2. docs/00_JC_SYSTEM_MASTER_INDEX.md（本文件）
3. docs/04_FROZEN_BUSINESS_RULES.md
4. docs/14_SECURITY_AND_SECRET_HANDLING.md
5. 当前任务对应的专项文档
6. 当前真实代码和测试

只有在调查功能演变、旧设计来源、新旧对比或历史错误时，才可阅读 docs/archive/。
历史文档与当前代码或权威文档冲突时：**当前真实代码与当前权威文档优先**。

## 系统用途

**JC Local System** 是本地运行的商品、海运、点货、补货、正式导出、Google Sheets 同步与直播图片（Hotsnet）上传管理系统。
另有独立工具 **1688 Order Collector**，负责扫描/收集 1688 已发货订单并发布「系统订单 N」文件夹，供主系统手动导入。

## 正式名称与路径

| 项 | 值 |
|----|-----|
| 正式系统名称 | JC Local System |
| 本地项目路径 | `C:\jc-local-system` |
| 官方私人远程仓库 | `https://github.com/nicholastaifunnel/jc-local-system.git` |
| 旧仓库（禁止使用） | `nicholastaifunnel/jc-system` |
| 应用版本常量 | `1.0.0`（`lib/paths.ts` → `APP_VERSION`） |
| 当前 PDF Parser | `deterministic-parser-v13`（`lib/import-parser-version.ts`） |

## 当前 Git 基线

| 项 | 值 |
|----|-----|
| 审计开始 HEAD | `b4c7dd858f7f57efde0953334ba1ec11137b84fc`（`b4c7dd8`，184 commits） |
| 文档发布 HEAD | 以 `git rev-parse HEAD` / `origin/main` 与根目录完成报告为准 |
| 分支 | `master` → `origin/main` |

> 完成 HEAD / Push 结果以根目录 `JC_LOCAL_SYSTEM_COMPLETE_DOCUMENTATION_AND_GITHUB_REPORT.md` 为准。

## 端口

| 服务 | 端口 | 确认方式 |
|------|------|----------|
| JC Local System（Next.js） | **3847** | 仅监听 `127.0.0.1`；本机浏览器打开 `http://localhost:3847`，或 GET `/api/health` |
| 1688 Order Collector | **3858** | 浏览器打开 `http://localhost:3858` |

## 日常启动 / 关闭

### 主系统

1. 首次：双击 `install.bat`
2. 日常：双击 `start-jc-local.bat` → 自动打开 `http://localhost:3847`
3. 关闭：双击 `stop-jc-local.bat`
4. 开发：`npm run dev`（端口仍为 3847）

### Collector

1. 首次：`tools\1688-order-collector\install.bat`
2. 日常：`tools\1688-order-collector\start-1688-collector.bat`
3. 打开 `http://localhost:3858`
4. 关闭：在 Collector 管理页停止任务后关闭进程窗口（勿强制杀半途写入中的进程）

详细步骤见 [`03_DAILY_OPERATIONS_RUNBOOK.md`](./03_DAILY_OPERATIONS_RUNBOOK.md)。

## 关键路径

| 用途 | 路径 |
|------|------|
| 正式 JC 数据库 | `C:\jc-local-system\data\jc-local.db` |
| PDF | `data\files\pdfs\` |
| 商品图片 | `data\files\images\` |
| 源图 | `data\files\source-images\` |
| 海运 Excel | `data\files\shipments\` |
| Formal Export | `data\exports\<shipment>\<timestamp>\` |
| DB 备份 | `data\backups\db\` |
| 完整备份 v2 | `data\backups\full\`（主库 + 主系统资产/历史导出 + SHA256 manifest；不含 Collector/外部账号） |
| 主系统日志 | `data\logs\` |
| Collector 数据根 | `C:\jc-local-system\data\1688-order-collector\` |
| Collector DB | `...\1688-order-collector\collector.db` |
| Collector Profile | `...\1688-order-collector\profile\` |
| 系统订单编号索引 | `...\1688-order-collector\.jc-system-order-index.json` |
| 系统订单输出根 | `C:\Users\HP\Desktop\JC SYSTEM 订单\系统订单\` |
| Hotsnet 运行时 | `runtime\hotsnet-image-uploader\` |
| Google Sheets OAuth / settings | `%LOCALAPPDATA%\JC Local System\google-sheets\` |
| Google Service Account | `%LOCALAPPDATA%\JC Local System\secrets\` |

## 哪些资料不能上传 GitHub

- `data/` 全部（含 `jc-local.db`、WAL/SHM、PDF、图片、exports、logs、Collector）
- `backups/`、`runtime/`、`profiles/`、`secrets/`、`output/`、`tmp/`
- `.env` / `.env.local` / 真实 API key / OAuth token / refresh token
- Service Account JSON、private_key、client_secret
- Chrome/Chromium Profile、Cookies、1688/Hotsnet 登录会话
- 顾客姓名/电话/地址、订单详情、物流编号、诊断包、真实 PDF/商品图
- 详见 [`14_SECURITY_AND_SECRET_HANDLING.md`](./14_SECURITY_AND_SECRET_HANDLING.md)

允许：`.env.example`、`tests/fixtures` 脱敏资料、示例配置。

## 页面用途（已实现）

| 路由 | 用途 |
|------|------|
| `/` | 控制台 |
| `/import` | 商品导入（系统订单文件夹） |
| `/short-names` | 短名优化（DeepSeek 批次） |
| `/products` | 商品池 |
| `/shipments` | 海运 / Tracking 匹配 |
| `/receiving` | 点货 |
| `/restock` | 补货 |
| `/export` | Formal Export / 订单商品 Excel / Google Sheets |
| `/hotsnet-upload` | 直播图片上传 |
| `/pdf-library` | PDF 资料库 |
| `/settings` | 设置 / 备份 / 完整性 |

## 模块文档索引

| 文档 | 内容 |
|------|------|
| [01_SYSTEM_ARCHITECTURE](./01_SYSTEM_ARCHITECTURE.md) | 架构、目录、启动链路 |
| [02_FEATURE_CATALOG](./02_FEATURE_CATALOG.md) | 功能目录与 API |
| [03_DAILY_OPERATIONS_RUNBOOK](./03_DAILY_OPERATIONS_RUNBOOK.md) | 日常操作（中文步骤） |
| [04_FROZEN_BUSINESS_RULES](./04_FROZEN_BUSINESS_RULES.md) | 冻结业务规则 |
| [05_DATA_DATABASE_AND_BACKUP](./05_DATA_DATABASE_AND_BACKUP.md) | 数据库 / migration / 备份 |
| [06_1688_ORDER_COLLECTOR_GUIDE](./06_1688_ORDER_COLLECTOR_GUIDE.md) | Collector 专项 |
| [07_PRODUCT_IMPORT_RECEIVING_AND_BUNDLES](./07_PRODUCT_IMPORT_RECEIVING_AND_BUNDLES.md) | 导入 / 点货 / 套装 |
| [08_GOOGLE_SHEETS_GUIDE](./08_GOOGLE_SHEETS_GUIDE.md) | Google Sheets |
| [09_HOTSNET_IMAGE_UPLOAD_GUIDE](./09_HOTSNET_IMAGE_UPLOAD_GUIDE.md) | Hotsnet 上传 |
| [10_FORMAL_EXPORT_AND_LOGISTICS](./10_FORMAL_EXPORT_AND_LOGISTICS.md) | 导出与物流 |
| [11_TROUBLESHOOTING](./11_TROUBLESHOOTING.md) | 故障排查 |
| [12_TESTING_RELEASE_AND_RECOVERY](./12_TESTING_RELEASE_AND_RECOVERY.md) | 测试与恢复 |
| [13_AI_HANDOFF_CONTEXT](./13_AI_HANDOFF_CONTEXT.md) | AI 交接 |
| [14_SECURITY_AND_SECRET_HANDLING](./14_SECURITY_AND_SECRET_HANDLING.md) | 安全与密钥 |
| [15_CHANGELOG_AND_KNOWN_DECISIONS](./15_CHANGELOG_AND_KNOWN_DECISIONS.md) | 变更与决策 |
| [SHORT_NAME_V2_CANDIDATE](./SHORT_NAME_V2_CANDIDATE.md) | 直播短名 V2 候选实现、审计与对照计划 |

旧文档（仍可参考，以本系列为准）：`JC_LOCAL_SYSTEM_V1_MASTER_SPEC.md`、`DATA_MODEL.md`、`OPERATIONS_AND_BACKUP.md` 等。

## 最重要冻结规则（摘要）

1. **1688 订单号必须当字符串**，禁止 `Number()`。
2. **已完成订单普通导入只能一次**；`IMPORT_COMPLETED` 含 inactive/已套装商品。
3. **套装整合不能重新开放订单导入**。
4. **系统订单编号永久递增、失败不占号、不回收**。
5. **最近 7 天使用 Malaysia（Asia/Kuala_Lumpur）日历**。
6. **Collector：扫描最新→最旧；处理最旧→最新**。
7. **Google Sheets 去重以目标 Sheet 订单号为准**；同日期只显示一次；不同日期组之间一个全空白行。
8. **Hotsnet：商品编号与图片文件名严格匹配**；批次串行。
9. **正式 DB 写操作必须有用户明确授权**；AI 不得自行 Reset / 真实导入 / 真实上传。
10. **禁止上传 secret 与个人/顾客资料**。

完整列表与回归测试见 [`04_FROZEN_BUSINESS_RULES.md`](./04_FROZEN_BUSINESS_RULES.md)。

## 修改前必读

| 场景 | 必读 |
|------|------|
| 任意修改 | 本文件 + 04 + 14 |
| 导入 / Parser / 套装 | 07 + 04 |
| Collector | 06 + 04 |
| Google Sheets | 08 + 04 |
| Hotsnet | 09 + 04 |
| Export / 物流 | 10 + 04 |
| DB / 备份 | 05 + 14 |
| 发布 / 测试 | 12 |

## 测试命令（不写正式资料）

```powershell
npm run lint
npm run typecheck
npm run test
npm run test:integration
npm run build
npm run verify
npm run test:e2e

cd tools\1688-order-collector
npm test
npm run test:integration

cd tools\hotsnet-image-uploader
npm test
```

测试必须使用临时 DB / fixture；`lib/paths.ts` 会拒绝指向正式 `data/` 的 `TEST_DB_PATH`。

## 出现故障先查什么

1. `data\logs\` 与 `start-jc-local` 的 `data\logs\server.log`
2. GET `http://localhost:3847/api/health`
3. Collector：管理页错误码 + `data\1688-order-collector\logs\` / `failures\`
4. [`11_TROUBLESHOOTING.md`](./11_TROUBLESHOOTING.md)

## AI 不得执行的危险操作

- `git reset` / `git checkout` 覆盖工作区 / `git clean` / `git stash` / discard
- `git add .` / `git add -A` / `git commit -a` / force push
- 删除用户文件；修改正式数据库；执行真实导入/采集/上传/导出/Reset
- 擅自 rewrite Git 历史；向旧仓库 `jc-system` 推送
- 在未授权时运行 `reset-collector-*.bat` / `npm run db:migrate`（若会改变正式库）

## 事实优先级

1. 当前真实代码
2. 当前数据库 schema 与 migration
3. 自动测试
4. 启动脚本及配置
5. 本总入口、冻结规则与专项权威文档
6. 当前未归档的验收 / 发布报告
7. Git 历史与 docs/archive/ 历史资料（仅调查用）

无法由代码证明的内容必须标注：**用户业务规则** / **历史背景** / **待确认功能**。
不得把计划中的功能写成已经实现。
不得仅凭文件名含有 FINAL、REPORT、MASTER 就假设它是当前权威文件；必须检查 document_status / authority。
