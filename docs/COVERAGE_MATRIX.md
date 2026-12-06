# JC Local System V1 — Coverage Matrix

Maps master spec sections to primary implementation files.

| Spec Section | Feature | Implementation |
|--------------|---------|----------------|
| §三 技术栈 | Next.js app shell | `app/layout.tsx`, `components/AppShell.tsx` |
| §三 启动脚本 | install/start/stop | `install.bat`, `start-jc-local.bat`, `stop-jc-local.bat` |
| §四 目录结构 | data paths | `lib/paths.ts`, `.gitignore` |
| §六 九页面 | Routes | `app/page.tsx`, `app/import/`, `app/short-names/`, `app/products/`, `app/shipments/`, `app/receiving/`, `app/export/`, `app/pdf-library/`, `app/settings/` |
| §七 控制台 | Dashboard stats | `app/page.tsx`, `app/api/dashboard/route.ts` |
| §八 商品导入 | Subfolder import | `app/import/page.tsx`, `app/api/import/subfolder/route.ts`, `lib/import-service.ts` |
| §八 PDF Parser | Deterministic parse | `lib/pdf-parser-core.ts`, `lib/pdf-parser.ts` |
| §八 Tracking | Normalization | `lib/tracking.ts` |
| §八 图片映射 | Index map | `lib/import-service.ts` (`mapImages`) |
| §九 短名优化 | DeepSeek batch | `app/short-names/page.tsx`, `app/api/short-names/generate/route.ts`, `lib/deepseek.ts` |
| §十 商品池 | List/filter/edit | `app/products/page.tsx`, `app/api/products/` |
| §十一 拆分 | Split transaction | `lib/split-bundle.ts`, `app/api/products/[id]/route.ts` |
| §十二 配套 | Bundle transaction | `lib/split-bundle.ts` |
| §十三 海运 | Excel import | `app/shipments/page.tsx`, `lib/shipment-parser.ts`, `app/api/shipments/` |
| §十三 Matching | Idempotent match | `lib/matching.ts`, `app/api/shipments/[id]/match/route.ts` |
| §十四 点货 | Receiving CRUD | `app/receiving/page.tsx`, `app/api/receiving/` |
| §十五 商品编号 | Auto increment | `lib/product-code.ts`, receiving API |
| §十六 Export | Live package | `lib/export.ts`, `app/export/page.tsx`, `app/api/export/` |
| §十七 PDF资料库 | Library + download name | `app/pdf-library/page.tsx`, `lib/pdf-download-name.ts`, `app/api/pdf-library/` |
| §十八 设置 | Settings + maintenance | `app/settings/page.tsx`, `app/api/settings/`, `app/api/maintenance/` |
| §十九 图片清理 | Natural month retention | `lib/image-cleanup.ts`, `app/api/maintenance/cleanup-images/route.ts` |
| §二十 数据库 | Migrations | `migrations/001_initial.sql`, `lib/db/index.ts`, `scripts/migrate.ts` |
| §二十四 备份 | DB + full backup | `lib/backup.ts`, `app/api/maintenance/backup/route.ts` |
| §二十五 单实例 | Lock + port | `start-jc-local.bat`, `lib/paths.ts` (LOCK_FILE, PID_FILE) |
| §二十三 日志 | File logging | `lib/logger.ts`, `data/logs/` |
| Startup | Migrations on boot | `instrumentation.ts`, `lib/startup.ts` |
| Health | Ready probe | `app/api/health/route.ts` |

## Test Coverage Files

| Area | Tests |
|------|-------|
| Tracking | `tests/unit/tracking.test.ts` |
| Product code | `tests/unit/product-code.test.ts` |
| PDF parser | `tests/unit/pdf-parser.test.ts` |
| Shipment Excel | `tests/unit/shipment-parser.test.ts` |
| DeepSeek | `tests/unit/deepseek.test.ts` |
| Matching | `tests/unit/matching.test.ts` |
| Export | `tests/unit/export.test.ts` |
| PDF download name | `tests/unit/pdf-download-name.test.ts` |
| Image cleanup | `tests/unit/image-cleanup.test.ts` |
| Import mapping | `tests/unit/import.test.ts` |
| DB / split / bundle / backup | `tests/integration/db.test.ts` |
| Page smoke | `tests/e2e/smoke.spec.ts` |
