# ACTION FEEDBACK REPORT

## 1. 原问题根因

系统缺少统一的操作反馈层：`Btn` 无 loading API，成功/失败多依赖 PageHeader subtitle 的 `flash`/`notice`，或完全静默（设置保存、维护、打开文件夹）。用户无法判断请求是否进行中，也容易重复点击。

## 2. 按钮操作 inventory（摘要）

| 页面 | 操作 | 修正 |
|------|------|------|
| 点货 | 保存/确认 | 行级 loading + Toast |
| 点货 | 添加/配套 | ActionButton loading + Toast |
| 商品池 | 短名保存 | 行级 loading + Toast |
| 商品池 | 数量/配套/拆分 | Modal ActionButton loading |
| 海运 | 导入/匹配/改名/完成/开启 | loading + Toast + 匹配摘要 |
| 导出 | 生成/打开文件夹/下载 | 阶段文案 + Toast |
| 短名 | 批量生成 | 进度文案 + 成功/失败摘要 Toast |
| 设置 | 保存/测试/维护 | loading + Toast |
| 导入 | 开始导入 | ActionButton loading |
| PDF | 下载 | Toast「下载已开始」 |
| 控制台 | 跳转 | 无需 Toast |

完整盘点见实现前 explore 结果；本次已覆盖全部异步写入与主要长任务入口。

## 3. ActionButton 组件

- `components/ActionButton.tsx` + `ActionSpinner.tsx`
- `components/ui.tsx` 的 `Btn` 转发 `loading` / `loadingText` / `success` / `successText`
- `aria-busy`、disabled、spinner `aria-hidden`、focus-visible

## 4. Toast 系统

- `components/ToastProvider.tsx` + `useToast()`
- 挂载于 `AppShell`
- success / error / warning / info；去重；自动关闭；手动关闭；`aria-live`

## 5. 异步状态 Hook

- `lib/use-async-action.ts`：`idle|loading|success|error`、pending 防重入、mounted 保护、success hold
- `lib/action-feedback.ts`：可读错误提取与 Toast 时长

## 6. 各页面修正清单

见第 2 节。点货失败保留输入；筛选与批次不因保存重置。

## 7. 长任务进度策略

- 短名：按钮文案 `生成中 X / Y` + 页面进度卡
- 导出：阶段「正在生成 Excel…」「正在整理图片并打包 ZIP…」（不伪造百分比）
- 导入/匹配：处理中文案 + 结果摘要

## 8. 重复提交保护

loading disabled + handler `if (pending) return`（行级/页面级）。后端既有幂等/冲突保护保留。

## 9. 错误信息规范

优先 API `error` 原文（如海运已完成 409）；网络失败给出可读提示；不用 alert。

## 10. 成功反馈规范

例如：点货资料已保存、商品已确认点货、直播短名已保存、海运名称已更新、重新匹配完成摘要、设置已保存、导出完成。

## 11. 页面状态保留

点货 hydrate 继续使用 `filtersRef`；不因单行保存清空筛选或滚回顶部。

## 12. 无障碍

loading `aria-busy`；Toast polite/assertive；spinner 不朗读。

## 13. 自动化测试

- `tests/unit/action-feedback.test.ts`
- `tests/unit/action-button.test.tsx`
- `tests/e2e/action-feedback.spec.ts`

## 14. 人工验收

建议在 `localhost:3847` 点一遍设置保存、点货保存/确认、海运匹配、导出、短名生成；确认 Toast 与按钮 loading。

## 15. 验证命令

```
npm run lint
npm run typecheck
npm run test
npm run test:integration
npm run test:e2e
npm run build
npm run verify
```

## 16. Commit

`feat: add system-wide action feedback`

## 17. Push 状态

无 remote，未 push。

## 18. 遗留未覆盖操作

- ProductDetailModal 内部分取消/图片操作仍以局部 flash 为主，已可通过 `onFlash` 与全局 Toast 并存；后续可完全统一。
- PDF 下载为浏览器 `window.open`，仅 Toast「下载已开始」，无法确认磁盘写入完成。
- 控制台纯导航无 Toast（符合规范）。

---

## 最终判定

| 项 | 结果 |
|----|------|
| SHARED ACTION BUTTON | **PASS** |
| GLOBAL TOAST SYSTEM | **PASS** |
| ASYNC LOADING FEEDBACK | **PASS** |
| SUCCESS AND ERROR FEEDBACK | **PASS** |
| DUPLICATE SUBMISSION PROTECTION | **PASS** |
| LONG RUNNING ACTION FEEDBACK | **PASS** |
| PAGE STATE PRESERVATION | **PASS** |
| FULL FUNCTION REGRESSION | **PASS** |
