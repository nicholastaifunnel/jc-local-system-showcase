# 08 — Google Sheets 指南

## 能力（已实现）

1. 商品数据同步（可见 Sheet + 日志 Sheet）
2. Service Account 连接（优先）
3. OAuth fallback
4. 最近 7 天 PDF/订单资料上传（Malaysia 日历）
5. 日期分组与组间空白行
6. 以 Sheet 订单号去重（整单跳过）
7. 上传锁（避免与其他同步冲突）
8. 新订单按日期插入正确分组，不重排或整张重写既有历史

代码：`lib/google-sheets/*`、`lib/order-chronology.ts`、相关 `app/api/google-sheets/*`。
补充：`docs/GOOGLE_SHEETS_PRODUCT_DATA_SYNC.md`。

## 认证优先级

1. **Service Account**（已导入且 verified active）
2. **OAuth** tokens
3. Fake（仅 `GOOGLE_SHEETS_FAKE`）/ 无

### Service Account

- 导入 API：`/api/google-sheets/service-account`
- 落盘：`%LOCALAPPDATA%\JC Local System\secrets\google-sheets-service-account.json`
- **禁止**提交到 Git

### OAuth

- 需 env：`GOOGLE_SHEETS_CLIENT_ID`、`GOOGLE_SHEETS_CLIENT_SECRET`
- 回调默认：`http://localhost:3847/api/google-sheets/oauth/callback`
- Tokens：`%LOCALAPPDATA%\JC Local System\google-sheets\oauth-tokens.json`
- 设置：同目录 `settings.json`

## 最近 7 天上传

| 项 | 规则 |
|----|------|
| 窗口 | Malaysia「今天 + 前 6 日」 |
| API | `recent-seven-days/preview` → `start` → `status` |
| 去重 | 目标 Sheet 已有该订单号 → 整单 skip |
| 写入 | 串行按单原子插入正确日期组；只写新单；失败停止；post-verify |
| 锁 | `GOOGLE_SHEETS_UPLOAD_ALREADY_RUNNING` 等 |

写后回读会对 A:G 整体执行严格版式与完整 snapshot 验证。Google Values API
把 E:G（数量、本钱、卖价）的有限十进制数返回为格式化字符串时，仅这三列按数值语义比较；
空白与 `0` 仍不同，A:D（尤其订单编号）继续保留严格字符串语义。写入请求、写后读取、
严格布局与 snapshot 不一致分别返回脱敏阶段/错误码；任何未确认结果仍停止且不自动重试。

单次上传执行会缓存一次 Spreadsheet metadata（文件标题与可见分页 ID），并以一次完整 A:G
读取建立 confirmed baseline。之后每笔订单只发一次原子写入和一次完整 A:G 写后回读；成功回读
直接成为下一笔的 confirmed baseline，最后一笔的回读也直接承担最终验证，不再重复读取 metadata、
写前状态或最终状态。生产任务在 write → readback 之间保持约 1.3 秒节流；只有安全的读取请求在
HTTP 429 / `RESOURCE_EXHAUSTED` 时执行有界指数回退（1s、2s、4s 加 jitter），写入请求绝不盲目
重试。写入响应不确定时，仍只有完整 A:G snapshot 精确匹配才能确认为成功，否则立即停止。

请求预算回归：41 个 pending orders 的执行阶段为 `getSpreadsheet=1`、`getValues=42`
（initial + 每单一次 post-readback）、`batchUpdate=41`，即 43 reads + 41 writes；连同用户刚完成的
只读 Preview，总计 45 reads + 41 writes。Preview 始终只读，部署后也不得由 AI 自动调用 upload。

## 日期分组版式（冻结）

- 相同日期：日期只显示一次
- 不同日期组之间：插入 **一个** 全空白行（A:G）
- 新单只插入所属日期组末尾；新日期则建立新组并维持日期升序
- 日常上传禁止通过重排全历史或整张 rewrite 来定位新单
- 详见 date-grouping / separator 实现与验收报告

## 可见历史 cutover（冻结）

- 可见 `JC产品资料` 的业务 cutover 为 **2026-08-15**（含当天）；此前订单不得由自动上传或 `_JC_SYNC_LOG` reconciliation 自动恢复。
- 2026-09-06 已完成一次性历史维护：先保存完整 before 快照，再移除可见 Sheet 中早于 cutover 的订单，并只对保留历史重新按真实下单时间排序。
- 这是一次性维护，不是每日 cleanup；不得删除或修改 SQLite、PDF、Collector、系统订单文件夹或其他来源资料。
- cutover 后的新订单仍只走单订单原子插入，不触发历史全表重排。

## 错误码（节选）

`RECENT_7_DAY_SHEET_UPLOAD_BLOCKED`、`GOOGLE_SHEET_CHRONOLOGICAL_INSERT_BLOCKED`、`GOOGLE_SHEET_UPLOAD_POST_VERIFY_FAILED`、`GOOGLE_SHEETS_UPLOAD_ALREADY_RUNNING`、`SHEET_ORDER_EXISTS_SKIP_ENTIRE_ORDER`。

## 日常操作（管理员）

1. Settings 导入 SA JSON 或配置 OAuth env 后走 OAuth 连接。
2. `test-connection` 确认可写。
3. 先 preview，再 sync / recent-seven-days start。
4. 不要在未确认成功时盲目重放同一批。

## 测试

- Unit/integration：`tests/unit/google-sheets-*.test.ts`、`tests/integration/google-sheets-*.test.ts`
- E2E 使用 fake adapter；禁止测真实客户表 unless 用户授权

## 禁止

- 提交真实 SA / token
- AI 擅自对生产 Sheet 执行 sync/upload
