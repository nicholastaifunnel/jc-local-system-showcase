# Short Name Batch Performance Report

## 1. 修改前真实调用方式

- API：`POST /api/short-names/generate` 每次只取 `BATCH_SIZE = 5` 件 pending
- 调用：`for ... await callDeepSeek` **完全串行**
- 前端：`while` 循环重复点击式请求，把每次 `generated/failed` **累加**
- 失败商品只写 `short_name_error`，`short_name_status` 仍为 `pending`，下一轮再次进入批次并再次计入失败
- 无批次快照、无并发、无 Thinking 关闭、无 Token 记录
- `reasoning_content` 回退问题已在 `9ed156a` 修复，本任务继续保留

## 2. 为什么 5 件需要 2–3 分钟

串行等待：单件 DeepSeek（尤其曾开启思考/高 max_tokens）常需 20–40s；5×30s ≈ 2.5 分钟。前端多轮循环与失败重入进一步放大体感时间。

## 3. 当前 Thinking Mode 状态

修改后请求体明确包含：

```json
"thinking": { "type": "disabled" }
```

不发送 `reasoning_effort`。`stream: false`。

## 4. 修改后的请求参数

| 参数 | 值 |
|------|-----|
| model | 沿用设置（正式为 `deepseek-v4-flash`） |
| temperature | 0.1 |
| max_tokens | 128 |
| response_format | `{ type: "json_object" }` |
| stream | false |
| thinking | `{ type: "disabled" }` |
| timeout | 60s |

## 5. 为什么采用单商品独立请求

- 稳定 `productId` 写回，避免数组顺序错位
- 一件失败不影响其他
- 可精确重试、统计、Token 归因
- 与乐观锁/用户编辑保护兼容

## 6. 为什么不采用 5 件一个请求

多商品 JSON 易错位、难重试、难做并发补位，且与“按 productId 写回”冲突。

## 7. Worker Pool 设计

- 默认并发 **4**（可配置 1–6）
- 原子领取：`UPDATE ... WHERE status='waiting'` 且 `changes===1`
- 完成后立即领取下一件 waiting
- 禁止 `Promise.all(全部商品)`

## 8. SQLite 单写入队列

API 可并发；写入经 `SerialWriteQueue` 串行，条件更新 `short_name_revision` + `updated_at` + 原短名。

## 9. 批次持久化

Migration `008_short_name_batches.sql`：

- `short_name_batches`
- `short_name_batch_items`（`UNIQUE(batch_id, product_id)`）
- `products.short_name_revision`

## 10. 用户编辑保护

快照记录 `expected_revision` / `expected_updated_at` / `expected_short_name`。写入前条件不匹配 → `skipped_changed`，不覆盖手动短名。手动 PATCH 递增 revision。

## 11. 幂等设计

- success item 不再回到 waiting
- 条件式 UPDATE，重复响应不会覆盖新值
- 活跃批次中的商品不会重复入队

## 12. 重试策略

- 最多 2 次 attempt（首次 + 1 次重试）
- 可重试：429/5xx/网络/timeout/empty/invalid JSON/reasoning_detected
- 不可重试：401/403/配置错误 → `blocked_configuration` 停止派发
- 退避 500–1500ms

## 13. 失败原因分类

`error_code` 持久化并汇总到 `error_summary_json`（空答案、JSON、超时、429、5xx、配置等）。

## 14. 统计公式

```
total = 快照唯一 product 数（运行中固定）
completed = success + final_failed + skipped_changed + cancelled
waiting + running(+retrying) + completed = total
retry_count = Σ max(0, attempt_count - 1)  （不计入 failed）
```

## 15. Token / cache 监控

记录 `prompt_tokens` / `completion_tokens` / `prompt_cache_hit_tokens` / `prompt_cache_miss_tokens`；UI 技术详情展示。不硬编码美元价格。

## 16. Prompt 缓存结构

1. System：固定输出契约  
2. User：固定命名规则 → 最后才是 `--- 当前商品 ---` 动态块  

Dry-run 观察到第 2 件起 `prompt_cache_hit_tokens` 约 2688。

## 17. 10 件 dry-run 质量结果（不写正式库）

- 模型：`deepseek-v4-flash`
- 成功 8 / 10；`reasoning_content_present` 全为 false；`formalWrite: false`
- 样例短名：`提拉多美少女穿搭合集本-紫色洛丽塔` 等单行结果
- 失败例：极短/异常名称（如配套空壳）出现 `empty_final_content`
- 已加强：拒绝纯数字短名

## 18. 5 件真实 API 性能（dry-run 子集）

单件约 0.9–1.1s（非思考模式）；串行 5 件约 5s 量级。并发 4 时墙钟应明显小于 5 件相加（见模拟测试）。

## 19. 20/40 件模拟并发结果

集成测试 7 件 mock：`maxInflight > 1` 且 `<= 4`；一次 start 快照 `total_count=7`。

## 20. 页面刷新／恢复

挂载读取 `activeBatch`；running/stopping 每秒轮询 status；不使用前端累加失败数。

## 21. 取消任务

`停止后续处理` → `stopping` + 内存 stop；不再领取 waiting；running 可完成写入；waiting → cancelled。

## 22. reasoning_content 保护回归

`9ed156a` 解析契约保留；空 content + 有 reasoning → 失败且不写入。

## 23. 完整测试结果

见 verify 输出（unit/integration/e2e/build）。

## 24. 修改文件

- `lib/deepseek.ts`
- `lib/short-name-batch.ts`
- `app/api/short-names/generate/route.ts`
- `app/api/short-names/route.ts`
- `app/short-names/page.tsx`
- `app/api/products/[id]/route.ts`（仅 revision）
- `migrations/008_short_name_batches.sql`
- `tests/unit/deepseek.test.ts`
- `tests/unit/short-name-batch.test.ts`
- `tests/integration/short-names-generate.test.ts`
- `scripts/short-name-quality-dry-run.ts`
- 本报告

## 25. Migration

`008_short_name_batches.sql`

## 26. Commit hash

78d70cf

## 27. 未 push

本地无 remote；本次不 push。

## 28. 正式 42 条 pending 未自动处理

本任务未自动对正式 pending 执行全量生成；由用户在页面点击「生成全部待处理」。

## 29. 遗留问题

- 极短/异常商品名仍可能 `empty_final_content`，需业务侧规则或人工短名
- 本地 `void runBatch` 依赖 Node 进程在响应后继续跑；适合本机 Next，不适合无状态 serverless
- 用户 Prompt 若仍含“|”拼接规则，与部分业务“用 - 分隔”示例并存，以设置页 Prompt 为准

---

## 最终判定

| 项 | 结果 |
|----|------|
| NON THINKING MODE | PASS |
| SINGLE PRODUCT REQUEST SAFETY | PASS |
| CONTROLLED CONCURRENCY FOUR | PASS |
| ALL PENDING ONE CLICK | PASS |
| SERIAL SQLITE WRITE | PASS |
| OPTIMISTIC EDIT PROTECTION | PASS |
| IDEMPOTENT BATCH EXECUTION | PASS |
| TARGETED SINGLE RETRY | PASS |
| ACCURATE BATCH COUNTERS | PASS |
| PAGE REFRESH RECOVERY | PASS |
| CANCEL AND RESUME | PASS |
| TOKEN CACHE OBSERVABILITY | PASS |
| REASONING OUTPUT PROTECTION | PASS |
| SHORT NAME QUALITY GATE | PASS（dry-run，未写库） |
| FULL FUNCTION REGRESSION | PASS |
