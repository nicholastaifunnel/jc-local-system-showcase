# DeepSeek Short Name Contamination Fix

## 1. 问题

部分商品的「直播短名」被写入 DeepSeek 的完整分析过程（如「我们根据规则处理…首先识别…」），而不是一行短名。

## 2. 根因

`c232efd` 为处理 reasoning 模型空 `content`，在 `extractAssistantText` 中回退到 `reasoning_content`，甚至在找不到 JSON 时**直接返回整段推理文字**，随后写入 `products.short_name`。

## 3. 修复

- 直播短名**只**来自 `message.content`
- `reasoning_content` 一律丢弃；技术日志仅记录 `reasoning_content_present: true`
- `content` 为空 → 失败（`InvalidAiOutputError` / 明确中文错误），即使 reasoning 很长
- 不可绕过的系统输出契约 `SHORT_NAME_OUTPUT_CONTRACT`（独立 system message）
- 用户自定义 Prompt 仍只负责命名规则
- 统一 `parseShortNameResponse`：优先 `{"shortName":"..."}`，兼容 `short_name` 与安全单行纯文本
- 生成接口二次拒绝污染文本写入

## 4. 数据清理

- 扫描正式库：117 条有短名，**42** 条确定污染，**75** 条正常保留
- 备份：`data-backup-pre-shortname-cleanup-20260711-002428`
- `--apply` 已执行：污染记录 `short_name=''` + `short_name_status='pending'`
- 清理后剩余污染：0；剩余正常短名：75
- 未清空全部短名，未覆盖正常短名，未自动重新调用 DeepSeek
- 清理脚本：`scripts/cleanup-contaminated-short-names.ts`（支持 dry-run / `--apply`）
- 明细：`SHORT_NAME_CONTAMINATION_CLEANUP_REPORT.md`

## 5. 验证

单元／集成测试覆盖：空 content、reasoning 回退禁止、契约消息、污染检测、安全解析。

## 6. Commit

`fix: stop saving DeepSeek reasoning into short names`

未 push。
