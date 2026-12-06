# 13 — AI 交接上下文

## 你是谁、你在哪

- 项目：JC Local System @ `C:\jc-local-system`
- 远程：仅 `nicholastaifunnel/jc-local-system`（private）
- 主端口 3847；Collector 3858
- Next.js **16** 可能与训练数据不同：改前读 `node_modules/next/dist/docs/`（见根 `AGENTS.md`）

## 开工顺序（强制）

1. `docs/00_JC_SYSTEM_MASTER_INDEX.md`
2. `docs/04_FROZEN_BUSINESS_RULES.md`
3. `docs/14_SECURITY_AND_SECRET_HANDLING.md`
4. 专项文档 06–10（按任务）
5. `git status` — **保护所有 dirty/untracked**，禁止 clean/stash/checkout 覆盖

## 事实优先级

代码 > schema/migration > 测试 > 脚本 > 验收报告 > git 历史 > 冻结规则说明
不确定就标 **待确认**，不要编造「已实现」。

## 当前关键能力快照

- 11 个主页面（含 restock、hotsnet-upload）
- Parser `deterministic-parser-v12`
- Migrations 至 `017`
- Collector 独立（集成曾 rollback）
- 完成态二次导入保护已落地并有测试
- Sheets：SA + OAuth + 近 7 天 + 日期分组
- Hotsnet：Formal Export 后上传，严格文件名匹配

## 绝对不要做

- 写正式 `jc-local.db` / Collector DB（无授权）
- 真实 1688 收集、真 Sheets 上传、真 Hotsnet 上传、真 Formal Export（无授权）
- Reset、force push、`git add .`、删用户文件
- 提交 secrets / data / runtime / profile

## 改代码时

- 小范围 diff；匹配现有风格
- 涉及冻结规则必须先更新 `04` 与测试
- 跑相关 unit/integration；需要时 typecheck/lint
- 不要主动写用户未要的 Markdown（本操作系统文档除外，且已授权）

## 交接检查清单

- [ ] 读完 00/04/14
- [ ] 知道正式库与 secrets 路径
- [ ] 知道完成态与套装规则
- [ ] 知道 Collector 与主系统边界
- [ ] `git status` 已查看且未破坏 dirty
- [ ] 测试用临时 DB
