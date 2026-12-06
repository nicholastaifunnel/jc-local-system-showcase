# JC Local System 补货页面表格布局对齐报告

日期：2026-07-17（Asia/Kuala_Lumpur）
任务性质：纯 UI／布局优化

## 1. 版本与范围

- 起始 HEAD：`d083e3c5806176ea20a0f7d6ba0dd33c64565428`
- 规定提交信息：`style: align restock layout with receiving`
- 最终提交：本报告与实现同属一个提交；确切 commit hash 在提交完成后的最终交接中提供。Git 提交对象不能在自身已追踪内容中预先写入自己的最终 hash。
- 正式 localhost:3847 服务未停止、未替换、未重启。
- 未 push。

任务前已有的 dirty/untracked 文件均保留原状；未 reset、checkout、clean 或 stash。

## 2. 修改前问题与 Receiving 参考结构

修改前 `/restock` 使用四区大型卡片：选择框、64px 图片、商品资料、右侧多行右对齐资料块。真实 10 条待处理记录的修改前基线显示，前三行高度均为 142px；数量、成本、编号、状态和来源没有固定列，扫描路径不稳定。

本次以 `/receiving` 的现有结构为唯一视觉基准：同一内容宽度、CSS Grid 表头/行、居中选择框、96px 图片、弹性商品资料列、固定数字列、相同面板边框/圆角/背景和固定批量操作栏。

## 3. 修改文件

- `app/restock/page.tsx`
- `app/globals.css`
- `tests/e2e/restock-workflow.spec.ts`
- `RESTOCK_LAYOUT_ALIGNMENT_REPORT.md`

未修改 Restock API、Restock service、Receiving 页面实现、Migration 016、数据库 schema 或其他业务模块。

## 4. 新 Restock 列结构

桌面端统一为七列：

| 选择 | 图片 | 商品资料 | 完整数量 | 已收数量 | 商品编号 | 补货状态 |
|---|---|---|---:|---:|---|---|

1366px viewport 下，页面内容宽 1094px，实际列宽为：`32px 96px 544px 72px 72px 112px 92px`，列间距 8px。表头和前三个真实商品行的各列 x 坐标均为：`261, 301, 405, 957, 1037, 1117, 1237`，逐列完全一致。

## 5. 商品资料展示规则

商品资料列继续显示且不改变来源：

1. 短名/主标题，两行截断；
2. 原始名称，单行省略并保留完整 title；
3. 订单编号、Product ID、Receiving ID；
4. 来源 Shipment、参考成本。

完整数量、已收数量使用独立居中等宽数字列和 tabular numbers。商品编号独立成列；空编号显示 `—`，并保留原有点货状态文字。补货状态使用稳定宽度的低强度 badge。

## 6. 图片、行高与视觉密度

- 图片：复用 `ProductImageCell`，由 64×64 调整为与 Receiving 相同的 96×96；原有 URL、加载和 fallback 逻辑未改。
- 真实数据行高：修改前 142px，修改后连续前五行均为 122px。
- 行宽：表头及连续前五行均为 1094px。
- 长标题：自动化夹具使用超长标题验证 `-webkit-line-clamp: 2`，不会推出右侧固定列。
- 1366×768：`document.scrollWidth = 1366`，等于 viewport 宽度，无横向滚动。

修改后截图：`C:\JC-Local-System\output\playwright\restock-layout-after\.playwright-cli\page-2026-07-16T16-17-27-326Z.png`

## 7. Pending / Refunded 共用布局

待处理和已退款继续走同一个 `filteredItems.map` 行组件。隔离库将真实 link 7311 临时标记为已退款后验证：

- 表头继续显示；
- 行仍有 7 个直接 cell；
- computed `grid-template-columns` 与待处理行完全相同；
- 仅状态 badge 和固定栏操作文字变化；
- 随后执行取消退款，隔离库恢复为 pending 10 / refunded 0。

已退款截图：`C:\JC-Local-System\output\playwright\restock-layout-after\.playwright-cli\restock-refunded-1366x768.png`

## 8. Sticky、Search、Tab、刷新与滚动

- 选择 1 件后固定栏出现，保留“带入海运批次 / 退款完成 / 取消选择”；固定栏底部为 756px，小于 768px viewport。
- 已退款页保留“取消退款”。
- 搜索订单 `5121391106041006438` 后仅显示 1 行，URL 保留 `q=5121391106041006438`；清除后 URL 移除 q 并恢复全部 10 行。
- Pending / Refunded tab 继续写入 `status` URL 参数。
- 硬刷新后 selection 为 0、transfer modal 为 0。
- 滚动恢复：刷新前 `scrollY=845`，刷新后 `scrollY=845`。
- “选择当前筛选结果”仍按当前过滤结果工作。

## 9. 浏览器与 API 证据

隔离服务：

- 端口：3851
- 数据库：`C:\JC-Local-System\tmp\restock-layout-acceptance-20260717_001212\isolated.db`
- 启动命令：`node node_modules\next\dist\bin\next start -p 3851`
- Health：`{"ok":true,"version":"1.0.0"}`

初始只读布局验收只有页面 GET、`GET /api/restock?status=pending` 和图片 GET。为验证 refunded 共用布局，只有隔离库执行了两次 `POST /api/restock/status`（退款、取消退款）；没有调用 transfer、Receiving PATCH、Matching、Repair、Export Preview 或 Formal Export。

正式 localhost:3847 的只读 API GET 最终返回 pending 10、refunded 0；没有 POST、PATCH、PUT 或 DELETE。

正式只读视觉检查未完成：现存 3847 服务在本轮 production build 后仍引用旧静态资源，`/_next/static/chunks/0cpzt07yjjk9t.css` 和 `/_next/static/chunks/0ydamklksebww.js` 返回 500，页面无法挂载。按本任务禁止重启/替换正式服务的约束，没有尝试修复或重启；当前构建的完整视觉验收已在 3851 隔离服务通过。这一静态资源版本不一致不涉及数据库写入。

## 10. Receiving 页面回归

- `app/receiving/page.tsx` 未修改。
- 1366×768 隔离 DOM 验收：Receiving 表格存在，列模板仍为 `32px 96px 296px 76px 100px 210px 210px`，无横向溢出。
- 四个状态 tab 继续存在：待点货、已点货、所有商品、已隐藏。
- 定向 Playwright 同时覆盖源 Receiving 转入补货、目标 Receiving 记录显示和滚动恢复。
- 完整 Unit / Integration 覆盖 manual hide、Restock transfer/refund、Export、Matching、Bundle/Split 等回归，全部通过。

## 11. 业务、API 与 Migration 冻结确认

- Restock 筛选、状态变化、退款/取消退款、transfer preflight/transfer、弹窗、URL、选择、滚动恢复函数未改。
- Restock API/service 文件未改。
- Receiving GET/写入逻辑未改。
- Product、Receiving 数量、成本、编号、confirmed/completed、Export、Matching、Bundle/Split/Undo 逻辑未改。
- Migration 文件未改，正式库最高版本仍为 16。

## 12. 一致性备份与隔离验证

未停正式服务，使用 SQLite Backup API 创建一致性副本：

- 最终未触碰备份：`C:\JC-Local-System\tmp\restock-layout-acceptance-20260717_001212\formal-pristine-final.db`
- SHA-256：`a609c524e801e12c9e474c8720830e3c2637c1a2ed013f4008fe3aa8df343daa`
- Length：2,330,624 bytes
- Integrity：`ok`
- Restock：none 913 / pending 10 / refunded 0

所有写入型 Playwright 均连接此正式库一致性备份的独立工作副本；正式数据库从未作为写入型测试目标。

## 13. 自动化与构建结果

- `npm run lint`：PASS，0 errors；2307 warnings 来自任务前未跟踪的 Playwright trace 等既有文件。
- `npm run typecheck`：PASS。
- `npm run test`：PASS，32 files / 221 tests。
- `npm run test:integration`：PASS，25 files / 131 tests。
- `npm run build`：PASS，Next.js production build 成功；保留既有 NFT tracing warning。
- `npm run verify`：PASS，exit code 0，包含 lint/typecheck/unit/integration/build 全矩阵。
- 定向 Playwright：PASS，1/1；覆盖表头、7 列对齐、真实备份初始 pending 10、图片、全资料、数量、编号、状态、长名、pending/refunded 同布局、选择、固定栏、操作按钮、刷新、search/tab URL、滚动、1366×768、Receiving 回归、隔离 refund/cancel/transfer。
- `git diff --check`：PASS。

## 14. 正式数据库开始 / 结束证据

正式库：`C:\JC-Local-System\data\jc-local.db`

| 项目 | 开始 | 结束 |
|---|---|---|
| SHA-256 | `da08487463ef79dceedbc69435f44741dfae81a6b92f133fe90cd70b19c92089` | 相同 |
| mtime UTC | `2026-07-16T15:45:30.2529429Z` | 相同 |
| length | 2,326,528 | 相同 |
| Migration | 16 | 16 |
| Restock | none 913 / pending 10 / refunded 0 / transferred 0 | 相同 |

业务表计数开始与结束一致：orders 332、products 1052、shipments 6、shipment_product_links 923、receiving_records 923、product_transformations 25、export_runs 8、export_items 339、lightweight_audit_logs 3。

历史 Export 开始与结束 hash 一致：

- export_runs 全行：`eb82a6aed44594bb71d9fc16c0eaf353def18191d0bf265eb9f4cf71a7c6e282`
- export_items 全行：`ffffc259d93bfae7f7be85c06683508f3085cdea262fdef36e554cb96214e6bc`
- snapshot_json values：`a154f40d3013d56901376b3230edf853992fd63f7e82a7ea744be3ac2706ee41`
- 正式 pending API items：`a9cfcd2855e5eef4447f5ad41fccbbbb7bff9ac3d0ac303de701fe4fb70a4315`

结束 integrity_check：`ok`。正式补货数量未变化。

## 15. 最终判定

- RESTOCK LAYOUT ALIGNMENT PASS
- RESTOCK BUSINESS RULES UNCHANGED PASS
- RECEIVING UI REGRESSION PASS
- FORMAL DATABASE UNCHANGED PASS
