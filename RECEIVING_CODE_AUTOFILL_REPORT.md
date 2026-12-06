# Receiving Code Autofill Removal Report

**Date:** 2026-07-10  
**Project:** JC Local System V1  
**Base commit:** `c08243a`  
**Page:** `http://localhost:3847/receiving`

## 1. Bug复现步骤

1. 在待点货列表的非第一行点击「填入」，例如填入 `5551`
2. 点击该行「保存」或「确认」
3. 请求成功后页面重新读取 receiving 数据
4. 顶部下一建议编号变成 `5552`
5. 旧逻辑自动找到下一件空编号商品（确认后通常是当前列表第一行），写入 `5552` 并聚焦该输入框

## 2. 真实根因

`patchReceiving` 成功后调用：

- `hydrateFromResponse(response, { prefillAfterId: id, prefillFromCode: savedCode })`
- `advanceAfterSavedCode(...)`
- `findNextPrefillTarget(...)`
- `applyPrefill(...)`
- `setPendingFocusId(targetId)`

因此保存和确认成功路径同时承担了「刷新数据」「计算建议号」「替用户填写下一行」「聚焦下一行」四种职责。

## 3. 为什么确认后会填入第一件商品

确认商品会离开「待点货」筛选结果。刷新后的 `findNextPrefillTarget` 从当前可见列表中寻找下一空行；原目标已消失时会回退到第一件空编号商品，所以 `5552` 被写入当前第一行并获得焦点。

## 4. 删除的自动前进行为

- 删除页面级 `applyPrefill`
- 删除 UI 使用的 `findNextPrefillTarget`
- 删除 `prefillAfterId` / `prefillFromCode` 成功参数
- 删除保存后 `advanceAfterSavedCode` 前端推算
- 删除保存/确认后的 `setPendingFocusId(nextId)`
- 删除筛选结果完成时与自动前进绑定的提示分支

## 5. 手动填入行为如何保留

`applySuggestedCodeToRecord` 只由显式的 `fillSuggested(receivingRecordId)` 调用。

手动「填入」仍然：

- 使用 receiving record id
- 只修改被点击行
- 设置 `pendingFocusId` 为该行
- 聚焦并选中该行输入框

## 6. 保存后行为

保存成功后：

- PATCH 当前 receiving record
- 显示成功反馈
- 重新读取 receiving 数据
- 使用 API 返回值更新顶部建议编号
- 只刷新当前已保存 record
- 保留其他 record 的未保存 edits
- 不填写、不聚焦其他商品

## 7. 确认后行为

确认成功后：

- 当前商品状态变为 confirmed
- 按现有筛选从待点货列表离开
- 统计与顶部建议编号更新
- 当前 record 可从 edits 集合移除
- 其他行值保持不变
- 不选择当前第一行，不自动转移焦点

## 8. 下一建议编号显示更新

刷新后直接使用 `/api/receiving` 返回的 `suggestedCode`。例如确认 `5551` 后顶部显示 `5552`，但所有其他输入框仍为空；只有再次手动点击某行「填入」后才使用 `5552`。

## 9. pendingFocusId边界

非空 `pendingFocusId` 只在 `fillSuggested(receivingRecordId)` 中设置。保存/确认刷新只执行 `setPendingFocusId(null)`，确保确认行卸载后不会把焦点转移到其他行。

## 10. Backspace回归结果

既有 Playwright 行绑定测试继续通过：

- 手动填入目标行
- 目标输入框聚焦
- Backspace 删除一位
- 焦点保持在目标行
- 其他行不变

## 11. 筛选／Tab回归

隔离 Chromium 测试覆盖：

- 名称搜索 `Fixture`
- Tracking 搜索 `TRACK-COMMON`
- 数量筛选 `10`
- 待点货 Tab
- 全部商品 Tab

保存/确认后均未向第一条可见记录写入建议号。

## 12. 自动化测试

新增/更新：

- 单元测试 `reconcileReceivingEditsAfterAction`
  - 只刷新当前 action record
  - 保留其他行 edits 的值与引用
  - 确认后不创建 `5552`
  - 不产生 next record id / focus target
- E2E「confirm updates the suggestion display but leaves other rows empty」
- E2E「save preserves other drafts and never consumes the next suggestion」
- 保留「第三行填入 + Backspace + 搜索/Tab」回归测试

测试使用拦截 API 的三行隔离资料，不修改正式数据库。

## 13. 人工验收

在真实 Chromium UI、隔离三行资料中执行：

1. 第三行手动填入 `5551`：仅第三行更新并聚焦
2. 确认第三行：第三行离开待点货
3. 顶部更新为 `5552`
4. 第一、二行仍为空且未自动聚焦
5. 页面没有输入框包含 `5552`
6. 手动点击第二行「填入」后，只有第二行变成 `5552`
7. 保存场景同样不自动填写其他行

正式商品未被确认或修改。

## 14. 验证命令

- `npm run lint` — PASS（0 errors；10 条既有 warning，无新增）
- `npm run typecheck` — PASS
- `npm run test` — PASS（127）
- `npm run test:integration` — PASS（67）
- `npm run test:e2e` — PASS（完整套件退出码 0；新增测试全部首轮通过）
- `npm run build` — PASS
- `npm run verify` — PASS

## 15. Commit

`fix: stop automatic code fill after receiving actions`

## 16. Push状态

未 push；项目无 remote，且指令要求不 push。

## 最终判定

- **SAVE WITHOUT AUTO FILL PASS**
- **CONFIRM WITHOUT AUTO FILL PASS**
- **MANUAL FILL ONLY PASS**
- **RECEIVING FOCUS REGRESSION PASS**
- **SUGGESTED CODE DISPLAY PASS**
- **FULL FUNCTION REGRESSION PASS**
