# Receiving Code Fill Bug Report

**Date:** 2026-07-10  
**Project:** JC Local System V1  
**Base commit:** b74b49f  
**Service:** http://localhost:3847/receiving

## 1. Bug复现步骤

1. 打开 `/receiving`，选择未完成海运批次（如 60978115｜第一批）
2. 切到「待点货」
3. 确认至少三件商品编号为空，顶部显示下一建议编号（如 5549）
4. 点击**第三行**「填入」
5. 观察：建议编号出现在第一行，第一行输入框获焦并选中文字

## 2. 真实根因

复合根因（两层）：

### A. 视觉错行（主因之一）

1. 页面加载时 `hydrateFromResponse` 调用 `applyPrefill` / `findNextPrefillTarget`，把建议编号写入**第一件空编号**行，并 `setPendingFocusId` 聚焦该行。
2. 「填入」点击后按钮因 `!value.trim()` 卸载，焦点逃逸到页面第一个商品编号输入框（通常是第一行）。
3. `fillSuggested` 原先**没有**把 `pendingFocusId` 设为被点击行，因此第三行即使写入成功，焦点仍落在第一行，表现为「写进了第一行」。

### B. Toast 触发整表重载（生产环境致命）

`showFlash` → 依赖 `toast` → `hydrateFromResponse` 依赖 `showFlash` → `load` 依赖 `hydrateFromResponse` → `useEffect([load])` 重新拉 `/api/receiving`。

点击「填入」弹出 Toast 后，整表 `edits` 被 API 数据重建覆盖，未保存的填入值被清空。调试可见：Toast「已填入建议编号 5549」出现，但所有 input 仍为空，且 click 后立刻再发一次 `GET /api/receiving`。

## 3. 为什么第三行会写进第一行

- 加载预填把建议号放进第一空行；
- 填入后焦点跳到第一行输入框并选中该值；
- 用户看到第一行高亮选中建议号，判定为写错行。

在生产构建下，Toast 重载还会让第三行写入瞬间被冲掉，进一步放大错乱感。

## 4. 行身份字段

- React `key={item.id}`（receiving record id）
- 输入框：`id` / `name` = `receiving-code-${recordId}`
- 填入按钮：`data-testid={fill-suggested-code-${recordId}}`
- 状态更新键：`edits[receivingRecordId]`

## 5. Handler 按 record id 更新

```ts
function fillSuggested(receivingRecordId: number) {
  // guards: suggestedCode / readOnly / confirmed / rowAction
  setEdits((prev) =>
    applySuggestedCodeToRecord(
      { ...prev, [receivingRecordId]: baseline },
      receivingRecordId,
      nextCode,
    ),
  );
  setPendingFocusId(receivingRecordId);
  showFlash(`已填入建议编号 ${nextCode}`, 'info');
}
```

`ReceivingCodeInput`：`onClick={() => onFillSuggested(recordId)}`  
禁止按 index / 第一空行查找。

## 6. Input ref 与 DOM id

- `codeInputRefs = useRef(new Map<number, HTMLInputElement>())`
- 每行 `ref` 按 `item.id` set/delete
- 唯一 `id={`receiving-code-${recordId}`}`

## 7. 聚焦逻辑修复

- 填入后 `setPendingFocusId(receivingRecordId)`
- `useEffect` 只消费一次：focus → select → 清空 pending
- 填入按钮 `onMouseDown` preventDefault，避免按钮卸载抢焦点
- **初始加载不再 auto-prefill**；仅保存/确认后 `prefillAfterId` / `prefillFromCode` 才预填下一空行

## 8. Backspace 回归结果

浏览器实测 + E2E：

- 第三行填入后获焦
- End + Backspace 只删第三行末位
- 焦点仍在第三行
- 第一、二行保持为空

**BACKSPACE FOCUS REGRESSION PASS**

## 9. 搜索／筛选／排序边界

E2E 覆盖：待点货 Tab、名称搜索后再次填入、全部商品 Tab 切回、已完成海运无填入按钮。  
更新始终按 receiving record id，不依赖可见数组 index。

**FILTERED LIST ROW IDENTITY PASS**

## 10. 普通／拆分／配套／手动商品

同一 `ReceivingCodeInput` + `item.id` 路径；凡显示「填入」的行均按 record id 更新。未改商品类型分支。

## 11. 自动化测试

- 单元：`applySuggestedCodeToRecord`（只改目标 id、不 mutate、缺失安全失败）
- E2E：`receiving suggested code row binding` — Playwright 真实点击第三行「填入」，断言一二行空、第三行值与焦点、Backspace、第二行填入、搜索、Tab、已完成只读

## 12. 人工／浏览器验收

在重启后的开发服 / 生产构建上：

| 步骤 | 结果 |
|------|------|
| 待点货三件空编号 | 通过（加载不再预填第一行） |
| 点第三行填入 → 仅第三行=5549 且获焦 | 通过 |
| 第一、二行仍空 | 通过 |
| Backspace 焦点不跳 | 通过 |
| 点第二行填入 → 只改第二行 | 通过 |
| 无 PATCH 保存请求 | 通过 |

## 13. 验证命令

| 命令 | 结果 |
|------|------|
| `npm run lint` | PASS（既有 10 warnings，无新增 error） |
| `npm run typecheck` | PASS |
| `npm run test` | PASS（127） |
| `npm run test:integration` | PASS（67） |
| `npm run build` | PASS |
| `npm run test:e2e` | PASS（38 passed, 1 skipped） |
| `npm run verify` | PASS（lint→typecheck→test→integration→build） |

## 14. Commit

`26960a1` — `fix: bind suggested codes to receiving rows`

## 15. Push 状态

未 push（按指令不 push）

## 16. 遗留风险

- 连续对两行点「填入」且均未保存时，两行会得到**相同**建议号（编号推进仍在保存后；未改生成算法）
- `ToastProvider` 的 `toast` 引用若再被错误放进 `load` 依赖链，可能再次触发重载；已用 `showFlashRef` 切断
- 初始加载不再自动预填：需点「填入」或保存后预填；属有意行为变更以匹配行绑定 SoT

## 修改文件

- `app/receiving/page.tsx`
- `components/ReceivingCodeInput.tsx`
- `lib/receiving-ui.ts`
- `tests/unit/receiving-ui.test.ts`
- `tests/e2e/receiving.spec.ts`
- `tests/e2e/product-code-display.spec.ts`（select 等待稳定性）
- `RECEIVING_CODE_FILL_BUG_REPORT.md`

## 最终判定

| 项 | 判定 |
|----|------|
| SUGGESTED CODE ROW BINDING | **PASS** |
| RECEIVING INPUT FOCUS | **PASS** |
| BACKSPACE FOCUS REGRESSION | **PASS** |
| FILTERED LIST ROW IDENTITY | **PASS** |
| FULL FUNCTION REGRESSION | **PASS** |
