# 15 — 变更记录与已知决策

本文件记录**已落地**的重要决策与修复方向。详细验收以根目录 `*_REPORT.md` 与 git log 为准。

## 架构决策

| 决策 | 状态 | 说明 |
|------|------|------|
| 主系统端口 3847 | 已实现 | `start-jc-local.bat` / `package.json` |
| Collector 独立端口 3858 | 已实现 | 曾短暂 JC 集成后 **rollback**（`9befddc`） |
| 确定性 PDF parser | 已实现 | 现行 `deterministic-parser-v12` |
| 订单号字符串 | 已实现 | 冻结 F1 |
| 系统订单永久编号 | 已实现 | Collector 私有 index + allocations |
| Formal Export → Hotsnet | 已实现 | CLI 引擎，无独立服务端口 |
| Google SA 优先于 OAuth | 已实现 | `lib/google-sheets/auth.ts` |

## 近期重要修复（由新到旧，节选）

| Commit / 主题 | 原因 |
|---------------|------|
| 2026-09-11 八项 Code Review 修复（自 `4ca216d` 起，含 Step 9 累计验收修正） | 主系统改为 loopback；Settings 不回传 key；变换取消原子保护；拆分后保留原始导入证据；Receiving 数量严格验证且不自动改单位本钱；每日 DB 备份成功后才记完成；full backup v2 覆盖主系统资产/exports 并通过独立 TEMP 恢复 |
| 2026-09-06 Sheets 一次性 cutover 整理 + 新单按日期原子插入 | 可见历史从 2026-08-15（含）开始；before/after 快照保留；后续上传只插新单、不重排或整张 rewrite 历史；sync log 不恢复 cutover 前订单 |
| 2026-08-26 `/import` 固定绑定系统订单来源 | 页面自动只读扫描默认桌面目录；必须人工点击才导入；手动 Choose Files 保留为备用；无 DB migration |
| 2026-08-26 Hotsnet Large Job 父任务容量 100 → 200 | 子批次上限仍为 10，子批次数上限为 20，严格串行；历史父任务 snapshot 不重写 |
| Added reversible receiving confirmation | 已点货商品可安全恢复为待点货；保留 `product_code` 与 `received_quantity`，不自动清空 |
| 完成态二次导入保护 | 套装/inactive 后仍禁止普通再导入 |
| Collector 打印规格 W 重复兼容 | 1688 打印规格异常 |
| Collector 状态着色 | 可读性 |
| 导入 recheck 使用当前 parser | 避免旧 runtime parser |
| 空打印规格归一化 | 收集稳定性 |
| Sheets 日期分组与组间空白行 | 版式冻结 |
| Sheets 近 7 天上传 | Malaysia 窗口 |
| Service Account 连接 | 服务器到服务器授权 |
| 订单时间 backfill / 多 PDF 例外 | 导出时间序 |
| 系统订单 index 迁入 collector data | 避免桌面依赖 |
| Collector 文件夹打开 / UI / 暗色主题 | 可用性 |
| 最旧优先处理队列 | 编号与业务顺序 |
| Review 恢复与零点 reset 工具 | 运维（reset 仍危险） |

## 已知生产清理（历史背景，非日常功能）

- 重复商品 1915–1918 清理（单独授权与报告）
- 若干 `data-backup-pre-*` 本地目录：仅本地，不进 Git

## 文档体系决策（本轮）

- `docs/00_JC_SYSTEM_MASTER_INDEX.md` 为所有 AI 第一入口
- 旧 `JC_LOCAL_SYSTEM_V1_MASTER_SPEC.md` 等保留作参考，**冲突时以 00–15 与代码为准**
- 官方远程仅为 `nicholastaifunnel/jc-local-system`；不用 `jc-system`

## 待确认事项

1. 是否提供一键 DB restore 脚本（当前只提供人工受控恢复说明与 TEMP 验证 helper，没有生产 Restore 按钮）
2. Settings 是否覆盖全部 env 配置项
3. Receiving 与 bundle 组件可见性的完整 UI 矩阵（超出报告部分）
4. 用户桌面 `SYSTEM_ORDER_ROOT` 是否在其他机器改路径（环境相关）

## 版本锚点

- 文档审计开始 HEAD：`b4c7dd858f7f57efde0953334ba1ec11137b84fc`
- 应用版本常量：`1.0.0`
- Migration 顶端：`017_add_product_selling_price.sql`
