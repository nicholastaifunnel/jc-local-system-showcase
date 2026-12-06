# 1688 Order Collector JC Integration Rollback Report

## Verdict

`READY_FOR_USER_STANDALONE_COLLECTOR_AND_MANUAL_JC_IMPORT`

JC Collector 接入层已正向回滚删除。独立 Collector 与 JC 手动导入恢复为两个独立系统。

## 1–5. Git 状态

| Item | Value |
|---|---|
| 开始 HEAD | `f458ee1` |
| 功能回滚 HEAD | `9befddc` |
| Branch | `master` |
| 回滚 Commit | `9befddc` `revert: remove JC collector integration` |
| 跟随 Commit | `75bd50d` test e2e matchers；其后 docs 提交记录本报告 |
| Push | **NOT PUSHED** |

## 6. 接入提交实际范围

确认均为线性 JC 接入栈（`merge-base 7f454e5 HEAD = 7f454e5`）：

1. `83131dc` feat: add 1688 collector entry to JC system
2. `a831ce1` refactor: share subfolder import preview for collector
3. `5702cc3` test: cover collector JC integration
4. `654e89a` docs: record collector JC integration
5. `f458ee1` docs: finalize collector JC integration

- 未混入独立 Collector 核心修改（`tools/1688-order-collector` 在接入提交中未变）
- 未混入其它 JC 业务功能
- HEAD 之后无用户新提交
- 目标文件无用户 dirty 冲突（仅无关报告文件 dirty）

## 7–8. 回滚方式

- 使用 `git revert --no-commit`（最新→最旧）
- **未**使用 `git reset` / `checkout` / `clean` / `stash`
- 未改写历史
- 提交前逐文件审核 staged diff：42 files / 3528 deletions，范围仅为接入层

## 9. 子代理代码

无额外子代理残留接入代码；桥接目录删除后无 leftover。

## 10–15. 删除清单

### JC 页面
- `app/1688-collector/**`

### JC API
- `app/api/1688-collector/**`（status/health/system-orders/run/service/open/import preview+confirm）

### JC 适配器
- `lib/1688-collector/**`

### 导航
- `components/AppShell.tsx` 中「1688订单收集」入口与图标

### 集成/单元/E2E 测试与 Fake
- `tests/e2e/1688-collector.spec.ts`
- `tests/integration/1688-collector.test.ts`
- `tests/unit/1688-collector-*.test.ts`
- `tests/fixtures/fake-1688-collector-server.mjs`
- playwright / vitest 集成 env 中的 Collector bridge 配置

### 接入文档
- `1688_ORDER_COLLECTOR_JC_INTEGRATION_REPORT.md`

### 新增回滚验证
- `tests/unit/1688-collector-rollback.test.ts`
- `tests/e2e/smoke.spec.ts` 增加导航/404/API 断言

## 16. a831ce1 importer 抽取恢复

- `previewSubfolderImport` 仅被 `lib/1688-collector/import-bridge.ts` 使用
- 已从 `lib/import-service.ts` 完整移除
- 原 `app/api/import/subfolder` 继续只调用 `importSubfolderAsync`
- staged tree 对 importer / AppShell / 测试配置相对 `7f454e5` 无差异
- **原手动 import 行为等价：YES**

## 17. 原手动 import 等价性

UNCHANGED：request/response、错误码、事务、duplicate、PDF parser、image reconciliation、异步落盘与正式 DB 写入路径。

## 18. Collector 端 API 保留／删除

接入提交**未修改** `tools/1688-order-collector`。  
独立 Collector 自有 API（status/health/run/system-orders 等）全部保留。  
删除的仅为 JC 主系统内 `/api/1688-collector/**` 桥接层。

## 19–26. 独立 Collector 核心结果

| 规则 | 结果 |
|---|---|
| independent Collector engine | **UNCHANGED** |
| oldest-first | **UNCHANGED** |
| seven-day | **UNCHANGED** |
| eligible statuses | **UNCHANGED** |
| image naming | **UNCHANGED** |
| PDF generation / validation | **UNCHANGED** |
| system order numbering | **UNCHANGED** |
| Review/retry | **UNCHANGED** |
| reset:data / reset:zero | **UNCHANGED** |

## 27–35. 自动测试与门禁

| Gate | Result |
|---|---|
| JC Unit | PASS（335）含 rollback 4 |
| JC Integration | PASS（214） |
| JC Playwright | PASS（81 passed / 4 skipped；含接入移除 smoke；receiving 空态与 restock 完整品名断言已对齐） |
| Collector Unit | PASS（162） |
| Collector Integration | PASS（79） |
| Collector Playwright | PASS（11） |
| JC lint | PASS |
| JC typecheck | PASS |
| JC build | PASS（无 `/1688-collector` 路由） |
| Collector lint/typecheck/build | PASS |
| git diff --check | PASS |

## 36–43. Collector 测试资料清理

### 开始时资料
- orders=59, revisions=1, runs=1, events=44, queue=1, allocations=1
- 系统订单文件夹：`系统订单 1`（1 PDF + 2 images）
- PDF sha256=`a33c7d6a…` **未**出现在正式 `source_documents`
- 正式 JC 已存在同订单号 `5125021200766006438`（历史订单 id=404）；**仅删除 Collector 副本，未动正式 JC**
- Profile + 绑定账号 `卧龙力咕力咕` 存在

### reset:zero
- Dry Run：unknownItems=[]；deletableFolders=[系统订单 1]；bindingPreserved=true
- 执行：`--confirm RESET_COLLECTOR_TO_ZERO` → `RESET_ZERO_COMPLETE`
- 删除：订单资料 59；系统订单文件夹 1；PDF 1；图片 2

### 归零后
- orders/revisions/runs/events/queue/history/allocations = 0
- 系统订单文件夹 = 0；index 不存在
- staging/metadata/partial/failures/runtime/logs/locks = 0
- next = **系统订单 1**
- Profile 保留；账号绑定保留（`卧龙力咕力咕`）

## 44. 正式 DB 五次证据

目标指纹（任务开始）：

| Field | Value |
|---|---|
| size | 3551232 |
| mtime | 2026-07-22T06:34:43.700Z |
| sha256 | `54ee0d9e2624714059f6532554eefb109f7d533431db29b6a72a41e221d6f1c5` |
| migrationMax | 17 |
| integrity | ok |
| foreign_key_check | 0 |

检查点：任务开始 / 代码回滚 staged / 自动测试后 / reset:zero 后 / 最终只读验收后 —— 必须完全一致。

## 45–50. 禁止操作

| Item | Result |
|---|---|
| 正式 JC Import | NO |
| Google Sheets | NO |
| Formal Export | NO |
| Hotsnet | NO |
| Migration | NO |
| Push | NO |

## 51. 用户最终操作流程

1. 单独启动独立 Collector：`tools/1688-order-collector/start-1688-collector.bat` → http://localhost:3858  
2. 在 Collector 抓取最近 7 天订单  
3. Collector 生成 `C:\Users\HP\Desktop\JC SYSTEM 订单\系统订单\系统订单 N`  
4. 打开 JC Local System → http://localhost:3847  
5. 使用原本「商品导入」手动文件夹导入  
6. 用户自行选择系统订单文件夹并确认导入  

## 行为差异

**旧行为：** JC 内有 Collector 桥接入口（启动/监控/待导入列表/预览确认）。  
**新行为：** JC 恢复原本手动导入；Collector 恢复完全独立日常使用。

## 冻结 UNCHANGED 清单

- independent Collector engine
- oldest-first
- seven-day
- eligible statuses
- image naming
- PDF generation
- PDF validation
- numbered folders
- Review/retry
- reset semantics
- manual subfolder import
- duplicate detection
- Product Pool
- Receiving
- Shipment
- Google Sheets
- Formal Export
- Hotsnet
- production DB schema

## Final Markers

```
JC COLLECTOR INTEGRATION WAS REMOVED
JC NAVIGATION WAS RESTORED
JC /1688-COLLECTOR PAGE WAS REMOVED
JC COLLECTOR BRIDGE APIS WERE REMOVED
JC COLLECTOR ADAPTERS WERE REMOVED
JC COLLECTOR IMPORT PREVIEW BRIDGE WAS REMOVED
THE ORIGINAL MANUAL SUBFOLDER IMPORT FLOW WAS RESTORED
THE STANDALONE COLLECTOR WAS PRESERVED
THE STANDALONE COLLECTOR REMAINS AVAILABLE AT LOCALHOST:3858
OLDEST-FIRST IS UNCHANGED
SEVEN-DAY FILTER IS UNCHANGED
ELIGIBLE STATUS RULES ARE UNCHANGED
NUMERIC IMAGE NAMING IS UNCHANGED
PDF GENERATION IS UNCHANGED
PDF VALIDATION IS UNCHANGED
SYSTEM ORDER NUMBERING IS UNCHANGED
REVIEW AND RETRY ARE UNCHANGED
RESET SEMANTICS ARE UNCHANGED
PRODUCT POOL IS UNCHANGED
RECEIVING IS UNCHANGED
GOOGLE SHEETS IS UNCHANGED
FORMAL EXPORT IS UNCHANGED
HOTSNET IS UNCHANGED
COLLECTOR TEST DATA WAS CLEARED
NEXT SYSTEM ORDER IS 系统订单 1
LOGIN PROFILE WAS PRESERVED
ACCOUNT BINDING WAS PRESERVED
PRODUCTION JC DATABASE WAS NOT MODIFIED
NO REAL JC IMPORT
NO MIGRATION
NOT PUSHED
READY_FOR_USER_STANDALONE_COLLECTOR_AND_MANUAL_JC_IMPORT
```
