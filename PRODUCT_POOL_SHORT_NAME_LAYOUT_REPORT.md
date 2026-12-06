# 商品池直播短名布局修复报告

## 根因与修复

根因是商品池 `ProductPoolRow` 在基础直播短名 textarea 与保存按钮之间渲染了“显示名称：{组合名称}”预览。这一额外 flex 子节点占用了短名栏横向空间，造成 textarea、保存按钮及后续栏位跑位。

已移除该组合名称计算与渲染节点。商品池短名栏现在只保留：

1. `short_name` textarea
2. 保存按钮及原有保存状态提示

## 最终展示与数据边界

- 商品池只显示和编辑基础 `short_name`，不显示 `live_name_suffix`、组合名称、括号后缀、Badge 或说明。
- 后端仍返回 `live_name_suffix`，以保留搜索及其他页面所需数据。
- 商品池保存仍只提交 `shortName`；集成测试确认修改基础短名后后缀保持不变。
- 点货继续显示组合名称；导出预览和 Excel mapper 继续使用 `composeLiveDisplayName`。

## 视觉验收

| 宽度 | 结果 |
| --- | --- |
| 1920 | PASS：textarea 与保存按钮对齐，数量、价格、详情栏位不受影响 |
| 1600 | PASS：textarea 宽度一致，无额外预览行 |
| 1440 | PASS：textarea 宽度一致，无额外预览行 |
| 1366 | PASS：textarea 宽度一致，无额外预览行 |

自动化布局测试确认同一页面相邻商品行的 textarea 左边界、宽度和保存按钮位置一致，编辑容器只含 textarea 与保存区两个直接子节点。

## 回归结果

- 点货组合名称：PASS
- Export 预览和 Excel 组合名称：PASS
- suffix 搜索：PASS
- 图片命名 `code.jpg`：PASS
- 正式商品资料：未修改
- 正式 Export：未执行

## 自动化验证

- `npm run lint` PASS：仅原有 10 条 warning，无新增 warning
- `npm run typecheck` PASS
- `npm run test` PASS：25 files，169 tests
- `npm run test:integration` PASS：16 files，77 tests
- `npm run test:e2e` PASS：40 passed，2 skipped（既有缺图片资料条件）
- `npm run build` PASS
- `npm run verify` PASS

## 最终判定

| 项目 | 结果 |
| --- | --- |
| PRODUCT POOL SHORT NAME ALIGNMENT | PASS |
| DISPLAY NAME PREVIEW REMOVED | PASS |
| SHORT NAME EDITING | PASS |
| LIVE NAME SUFFIX PRESERVED | PASS |
| RECEIVING COMBINED NAME REGRESSION | PASS |
| EXPORT COMBINED NAME REGRESSION | PASS |
| SUFFIX SEARCH REGRESSION | PASS |
| FULL FUNCTION REGRESSION | PASS |

未 push。
