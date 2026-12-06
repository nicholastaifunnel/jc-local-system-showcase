# SHIPMENT COMPLETION REPORT

## 1. Shipment 状态数据模型

状态属于 `shipments` 本身，不使用 `hidden`，不复用其他语义的 status 字段。

| 字段 | 类型 | 说明 |
|------|------|------|
| `workflow_status` | TEXT NOT NULL DEFAULT `'in_progress'` | 合法值：`in_progress` / `completed` |
| `completed_at` | TEXT NULL | 完成时间；重新开启后清空 |

点货、商品池、Export 均读取同一 `workflow_status`，禁止各页独立 hidden 开关。

## 2. Migration

- 文件：`migrations/005_shipment_workflow_status.sql`
- 现有 shipment 默认 `in_progress`，`completed_at` 为空
- 新导入默认 `in_progress`
- 由 `schema_migrations` 版本控制，可安全重复启动
- 不修改 shipment 编号、display_name、matching/导入时间、receiving 资料

正式库已应用：`60978115｜第一批` 与 `60979853` 均为 `in_progress`（未在正式测试中标记完成）。

## 3. 海运页面完成／重新开启

`/shipments`：

- 筛选：`[未完成] [已完成] [全部]`，默认未完成，显示数量
- Badge：未完成 / 已完成（文字，不只靠颜色）
- 未完成操作：修改名称、重新匹配、标记已完成
- 已完成操作：查看、重新开启；重新匹配 disabled + tooltip
- 完成后从未完成列表移除并 Toast；重新开启恢复

## 4. 完成摘要与警告

确认弹窗统计来自 DB：

- 商品总数 / 已确认 / 待点货 / 缺商品编号 / 未匹配 Tracking / 最后 Export

有未完成资料时黄字警告，不硬拦。首次 API 返回 `requiresConfirmation: true`；二次 `force: true` 才写入。

## 5. 点货默认未完成筛选

`/receiving`：

- 海运状态 JcSelect：未完成 / 已完成 / 全部（默认未完成）
- 批次下拉随状态过滤；切换时清除旧选择并选第一项
- 商品点货 tabs（待点货／已点货／全部）保留且独立

## 6. 点货已完成只读

- Banner：已完成只读，请到海运页重新开启
- UI 禁用：添加、保存、确认、数量/编号编辑、配套、图片修改等
- Tooltip：`海运批次已完成，请先重新开启`

## 7. 商品池状态筛选

仅在「已入海运／点货」显示海运状态 + 批次 JcSelect；默认未完成。  
切换主视图时清空勾选/合并，状态回到未完成。

## 8. 商品池已完成只读

已完成批次视图：只读 Banner；禁止短名/数量/配套/图片等写入。  
不全局冻结 product；同商品在其他未完成 shipment 视图仍可操作。

## 9. 同商品多 shipment 边界

完成 Shipment A：

- 不 inactive 商品
- 不影响 Shipment B receiving / confirmed / product_code
- 集成测试覆盖 A 完成、B 仍可写

## 10. Matching 保护

已完成：`POST /api/shipments/[id]/match` → 409  
`海运批次已完成，请先重新开启后再匹配。`  
重新开启后可匹配。

## 11. 重复导入 completed shipment 保护

同集运单号且已完成：不自动重新开启、不 Matching，返回 409：  
`该海运批次已完成，请先重新开启后再重新导入或匹配。`

## 12. Export 保留策略

Export 下拉 `workflowStatus=all`：未完成在前，已完成带「｜已完成」。  
可预览、下载历史、生成新 Export；不因完成删除历史 Export。

## 13. 空状态

无未完成时：点货 / 商品池「已入海运」显示「目前没有未完成海运批次」+「查看已完成海运」。  
不自动选中已完成批次。

## 14. API 后端保护

- `PATCH /api/shipments/[id]/workflow-status`
- 写入守卫（409）：receiving PATCH/add/transform、shipment-scoped bundle/split/cancel、match、import（completed 重复）、可选 shipmentId 的图片写入
- 允许：修改 display_name（不改状态、不触发 Matching）、Export

## 15. 正式资料保护

- 修改前备份：`data-backup-pre-workflow-20260710-174531`
- 未将 `60978115｜第一批` 标记完成
- 自动化测试使用隔离测试库 + `TEST-A` / `TEST-B` 等临时 shipment

## 16. 自动化测试

- `tests/integration/shipment-workflow.test.ts`（migration、API、幂等、force、多 shipment、import/match）
- `tests/unit/receiving-ui.test.ts`（标签格式）
- `tests/e2e/shipment-workflow.spec.ts`（海运/点货/商品池/Export UI）

## 17. 功能回归

原导入、匹配、点货、配套拆分、图片、Export、JcSelect、商品池编辑等经 `verify` + e2e 覆盖，未发现回归。

## 18. 验证命令

```
npm run lint
npm run typecheck
npm run test
npm run test:integration
npm run test:e2e
npm run build
npm run verify
```

全部 PASS。未新增 lint warning（既有 10 条 warning 保持不变）。

## 19. Commit

`feat: add shipment completion workflow`

## 20. Push 状态

无 remote，未 push。

## 21. 遗留问题

- ProductDetailModal 在已完成 shipment 作用域下，部分取消/拆分按钮仍可能可见，但后端 409 为最终保护；后续可加前端只读透传。
- 商品池「全部商品」视图按需求未加简单全局完成状态筛选（避免多 shipment 语义混乱）。

---

## 最终判定

| 项 | 结果 |
|----|------|
| SHIPMENT COMPLETION DATA MODEL | **PASS** |
| SHIPMENT COMPLETE AND REOPEN | **PASS** |
| RECEIVING ACTIVE SHIPMENT FILTER | **PASS** |
| RECEIVING COMPLETED READ ONLY | **PASS** |
| PRODUCT POOL SHIPMENT STATUS FILTER | **PASS** |
| PRODUCT POOL COMPLETED READ ONLY | **PASS** |
| COMPLETED SHIPMENT MATCHING PROTECTION | **PASS** |
| EXPORT COMPLETED SHIPMENT ACCESS | **PASS** |
| MULTI SHIPMENT PRODUCT ISOLATION | **PASS** |
| FULL FUNCTION REGRESSION | **PASS** |
