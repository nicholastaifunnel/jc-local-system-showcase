# 直播名称补充功能验收报告

## 数据与边界

- 已在修改前建立完整备份：`data-backup-pre-live-name-suffix-20260711-175839`。
- Migration `009_live_name_suffix.sql` 已应用到正式数据库；`products.live_name_suffix` 为 `TEXT NOT NULL DEFAULT ''`，历史商品均保持空值。
- `short_name` 与 `live_name_suffix` 分开保存；保存后缀仅更新后缀和通用 `updated_at`，不会修改 `short_name_revision`。
- 后缀为商品级资料。合法未完成海运中修改后，其他海运页面与之后重新导出都会读取最新商品级名称；历史已下载 Excel 不会被回写。

## 视觉验收

使用隔离的视觉测试资料检查 `/receiving`。未执行正式导出、未修改正式点货状态、数量、编号或商品资料。

| 宽度 | 结果 |
| --- | --- |
| 1920 | PASS，补充入口可见，既有数据列未挤压 |
| 1600 | PASS，补充入口可见，既有数据列未挤压 |
| 1440 | PASS，补充入口可见，既有数据列未挤压 |
| 1366 | PASS，补充入口可见，既有数据列未挤压 |

已在隔离测试资料中完成去敏视觉检查；结果已记录在本报告中。

## 验收结果

| 项目 | 结果 |
| --- | --- |
| NORMALIZATION TEST PASS | PASS |
| COMPOSE NAME TEST PASS | PASS |
| API SCOPE AND READONLY TEST PASS | PASS |
| RECEIVING ROW LOCAL UPDATE PASS | PASS，按 `productId` 同步所有可见行，不刷新页面 |
| MULTI ROW PRODUCT SYNC PASS | PASS，前端状态按 `productId` 更新 |
| DEEPSEEK ISOLATION PASS | PASS，后缀 API 不调用 DeepSeek，也不改短名版本 |
| SPLIT AND BUNDLE SUFFIX RULE PASS | PASS，数量拆分继承后缀，配套默认空，回滚检测子商品后缀冲突 |
| PRODUCT POOL DISPLAY PASS | PASS，已有直播名称显示组合名，基础短名编辑保持独立 |
| SHIPMENT DISPLAY PASS | PASS，点货与海运关联商品读取组合名 |
| SUFFIX SEARCH PASS | PASS，点货名称搜索同时匹配基础短名、后缀和组合名 |
| EXPORT USES COMBINED NAME PASS | PASS |
| EXPORT PREVIEW CONSISTENCY PASS | PASS，预览与 Excel 都经同一 `buildLiveRow` mapper |
| EXPORT IMAGE NAMING REGRESSION PASS | PASS，图片仍为 `code.jpg` |
| FULL FUNCTION REGRESSION PASS | PASS |

## 自动化验证

- `npm run typecheck` PASS
- `npm test` PASS: 25 files, 168 tests
- `npm run test:integration` PASS: 16 files, 76 tests
- `npm run build` PASS
- `npm run lint` PASS（仅保留项目原有 10 条 warning，未新增 warning）

## 未包含的操作

- 未自动为任何正式商品填写或推断后缀。
- 未调用 DeepSeek 生成后缀。
- 未执行正式导出。
