# 系统订单 84 正式运行 PDF Parser 审核与修复报告

## 最终状态

`READY_FOR_USER_SYSTEM_ORDER_84_IMPORT_RETRY`

本次只完成正式运行路径修复、只读核对和验证。没有执行“开始导入”、一键修复、正式写入、重新抓单或 Collector Retry。

## 1. Git 与工作区保护

- 开始 HEAD：`3972c0b1f45bdacb6d927330f1adb4ef8c00b2bd`
- 开始分支：`master`
- 实现 Commit：`f45de8ddc86315d1101f59dc421a816b72d377d0`
- 完成 HEAD（功能代码及正式 production build）：`f45de8ddc86315d1101f59dc421a816b72d377d0`
- Commit 标题：`fix: deploy current PDF parser to import recheck`
- 审计报告另以 `docs: record system order 84 runtime parser audit` 提交；最终仓库 HEAD 见本任务交付信息。
- production build Git HEAD：`f45de8ddc86315d1101f59dc421a816b72d377d0`
- production Build ID：`f45de8ddc86315d1101f59dc421a816b72d377d0`
- `5891a53a393ec5de5c2c40d162609ed3568d323c` 是当前运行 build 的祖先。
- 没有 push。
- 没有使用 `git reset`、`git checkout`、`git clean`、`git stash`、`git add .`、`git add -A`、`git commit -a`。
- 开始时存在的用户 modified/untracked 文件全部保留；实现提交只暂存并提交了明确列出的目标文件。

重要纠正：`5891a53 fix: normalize empty 1688 print specifications` 只修改了 `tools/1688-order-collector` 的打印诊断、打印商品和对应测试，并没有修改 JC PDF parser。订单 84 的 candidate normalization 修复当时位于未提交的 JC parser 工作区源码中。

## 2. 端口 3847 旧运行状态

- 审核开始时端口 3847：没有活动监听进程。
- `.jc-local.pid` 记录的旧 PID：`3280`，但该 PID 已死亡，是陈旧 PID。
- `.jc-local.lock` 记录的旧启动时间：`2026-08-01 02:18:07.82 +08`。
- 因旧进程已死亡，无法再从 Windows 取得其 OS creation time、完整命令行或 cwd。
- `data/logs/server.log` 证明旧实例使用 `next start -p 3847`，即 production 模式。
- 旧 `.next/BUILD_ID`：`wFw0NsdALR1uVsj2BcABn`。
- 旧 `.next` 产物完成时间约为 `2026-07-31 14:53:24 +08`。
- `5891a53` 提交时间为 `2026-07-31 14:53:54 +08`，因此旧 production build 早于该提交。
- 旧编译产物包含 `deterministic-parser-v11`、`duplicate_sequence`、`coverage_incomplete`。
- 旧编译产物不包含订单 84 修复中的 `appendSplitSkuAttributeContinuation` / 当前 candidate normalization 行为。
- 没有另一个旧 Node 进程占用 3847。
- 在磁盘搜索范围内没有发现第二个 `C:\jc-local-system` 项目副本；浏览器目标就是本项目的 3847。

## 3. 新正式运行状态

- 新监听 PID：`4380`
- 新 PID 创建时间：`2026-08-01T23:07:33.999192+08:00`
- 新执行命令：
  - executable：`C:\nvm4w\nodejs\node.exe`
  - command line：`next start -p 3847`
- 新运行模式：`production`
- 新工作目录：`C:\jc-local-system`
- 新服务 health：

```json
{
  "ok": true,
  "version": "1.0.0",
  "parserVersion": "deterministic-parser-v12",
  "buildGitHead": "f45de8ddc86315d1101f59dc421a816b72d377d0",
  "buildId": "f45de8ddc86315d1101f59dc421a816b72d377d0",
  "nodeEnv": "production",
  "cwd": "C:\\jc-local-system"
}
```

`.next/BUILD_ID` 与 health 报告的 Git HEAD、Build ID 完全相同。新 production bundle 内可检索到 `deterministic-parser-v12`，因此当前 3847 不是仅看工作区 HEAD 推断，而是由运行服务自行证明使用修复提交构建。

为保护正式资料，本次受控启动设置了 `JC_SKIP_STARTUP_MAINTENANCE=1`，只跳过每日备份和图片清理等启动维护；默认正式启动行为没有改变。数据库初始化和 Migration 检查仍保留。

## 4. 正式 `/import` 调用链

### “重新核对全部”

1. `app/import/page.tsx`
   - `runRecheckAll`
   - `POST /api/import/recheck`
2. `app/api/import/recheck/route.ts`
   - `POST`
   - `recheckFolders` / `recheckSourceDocument`
   - 响应固定包含 `readonly: true`
3. `lib/import-repair.ts`
   - `recheckFolders`
   - `recheckSourceDocument`
   - 从永久保存路径只读读取 PDF
   - 调用 `parsePdfBuffer`
   - `buildRepairPlan`
   - 图片 reconciliation 使用 `dryRun: true`
4. `lib/pdf-parser.ts`
   - `parsePdfBuffer`
   - `extractPdfText`
   - `parsePdfDocument`
5. `lib/pdf-parser-core.ts`
   - `parseOrderPdfFactsFromText`
   - buyer preview row state machine
   - `appendSplitSkuAttributeContinuation`
   - `normalizeBuyerPreviewCandidateRows`
   - product facts construction
   - coverage 和严格 Gate 诊断
6. `lib/import-repair.ts`
   - 将 parser facts 与 DB 现有事实比较
   - 只生成 repair plan，不写入
7. `app/api/import/recheck/route.ts`
   - 返回 parser 版本、解析数量、分类和只读计划
8. `app/import/page.tsx`
   - 显示核对摘要和 parser 版本

### “首次导入”

1. `app/import/page.tsx` 的 `startImport`
2. `POST /api/import/subfolder`
3. `app/api/import/subfolder/route.ts`
4. `lib/import-service.ts` 的 `importSubfolderAsync`
5. 同一个 `lib/pdf-parser.ts` 的 `parsePdfBuffer`
6. 同一个 `lib/pdf-parser-core.ts`
7. `isDocumentCompleteForFormalWrite` / formal completeness Gate

结论：首次导入与重新核对没有两套 parser。两者共享完全相同的 `lib/pdf-parser.ts` 和 `lib/pdf-parser-core.ts`。测试也直接使用这套源码；原先差异是测试读取当前工作区 TypeScript，而 `next start` 读取旧 `.next` 编译产物。

没有发现：

- 旧 parser 副本；
- worker 内另一套 parser；
- dynamic import 指向旧路径；
- API route 调用另一 parser；
- 首次导入与 recheck 分叉到不同 parser；
- 固定 v11 parser 实例；
- 新 build 中遗留旧 module cache。

## 5. 精确根因

根因由三部分组成：

1. 端口 3847 之前使用的是 2026-07-31 的旧 `.next` production build；`next start` 不会读取后来修改的工作区 TypeScript。
2. 真正的系统订单 84 candidate normalization 修复当时没有提交，也没有重新编译进入 production bundle。
3. parser 行为改变后版本常量仍显示 `deterministic-parser-v11`，使运行代码身份更难核实。

`5891a53` 被误认为订单 84 parser 修复，但它实际只属于 1688 Collector 打印规格 normalization。旧 build 不包含它，但即使包含它，也不会修复 JC PDF parser。

## 6. 修改文件

实现 Commit `f45de8d` 修改：

- `lib/pdf-parser-core.ts`
  - 在商品匹配前规范化 candidate rows；
  - 移除隐藏模板候选；
  - 合并重复分页表头；
  - 相同 sequence 且名称、规格、数量完全一致时过滤重复渲染行；
  - 相同 sequence 但内容不同时继续保留并由严格 Gate 阻断；
  - 安全重接被断开的 SKU 规格，只在重建结果与当前 SKU 精确一致时合并；
  - coverage 使用 normalization 后的真实商品行。
- `lib/import-parser-version.ts`
  - 行为版本更新为 `deterministic-parser-v12`。
- `next.config.ts`
  - production Build ID 绑定构建时 Git HEAD；
  - 将 `JC_BUILD_GIT_HEAD` 注入运行产物。
- `app/api/health/route.ts`
  - 暴露 parserVersion、buildGitHead、buildId、nodeEnv、cwd。
- `instrumentation.ts`
  - 增加仅供受控只读运行使用的启动维护跳过开关；默认行为不变。
- `tests/fixtures/system-order-84-readonly-pdf-text.txt`
- `tests/unit/system-order-84-pdf-readonly-diagnostic.test.ts`
- `tests/unit/multi-page-pdf-parser.test.ts`
- `tests/integration/system-order-84-import-recheck-route.test.ts`

本报告：

- `JC_SYSTEM_ORDER_84_RUNTIME_PARSER_AUDIT_REPORT.md`

## 7. Parser 业务语义范围

有修改，但范围严格限制在用户指定的 PDF parser candidate row normalization 层，以及将未部署的订单 84修复纳入正式 build。

没有修改或放宽：

- PDF 商品完整性 Gate；
- 未知商品阻断；
- 不同内容重复 sequence 阻断；
- 商品数量和采购数量验证；
- Tracking 验证；
- 图片匹配规则；
- 一键修复审批要求；
- 正式资料默认阻断写入。

未知候选行仍会进入 `unparsedCandidateRows` 并导致 Gate 失败；冲突 sequence 仍保留重复并导致 `duplicate_sequence`。没有硬编码系统订单 84，也没有强制 coverage complete。

## 8. 系统订单 84 唯一一次正式只读核对

执行条件：

- URL：`http://localhost:3847/import`
- 已验证运行 build：`f45de8ddc86315d1101f59dc421a816b72d377d0`
- 已重新选择文件夹：`系统订单 84`
- 文件数：8（1 个 PDF + 7 张图片）
- 点击“重新核对全部”：恰好一次

没有点击：

- “开始导入 (1)”；
- “重新读取并一键修复（1项）”；
- 正式写入；
- 重新抓单；
- Collector Retry。

页面显示的实际响应摘要：

```json
{
  "readonly": true,
  "summary": {
    "complete": 0,
    "repairable": 1,
    "parserFixRequired": 0,
    "manualReview": 0
  },
  "item": {
    "documentId": 511,
    "folderName": "系统订单 84",
    "parserVersion": "deterministic-parser-v12",
    "outcomeStatus": "duplicate_partial",
    "repairability": "pdf_and_image_repairable",
    "parsedOrderCount": 1,
    "parsedProductCount": 7,
    "dbProductCount": 0,
    "safeMissingImageCount": 7
  }
}
```

页面原文：

- `重新核对完成：完整 0，可修复 1，解析器问题 0，人工核实 0`
- `解析订单 1 / 解析商品 7 / DB商品 0 / 可补图片 7 · pdf_and_image_repairable`
- `商品与图片均可修复，可安全补绑图片7张`
- `本次核对解析器：deterministic-parser-v12`

由于正式 DB 中该 document 原状态是 `parse_failed` 且 DB 订单/商品均为 0，现有分类规则正确地给出“可安全导入/修复”状态，而不是 `not_needed`。本任务没有执行该修复。

为严格遵守“只允许一次”限制，没有为了抓第二份 raw body 重放 `/api/import/recheck`。上面的响应内容是该唯一请求在正式 UI 中显示的权威字段，字段名与 route 的 JSON contract 对应。

## 9. 正式 PDF 解析证据

同一永久保存正式 PDF 的只读解析结果：

- parser：`deterministic-parser-v12`
- parse status：`success`
- formal completeness Gate：`true`
- 订单数：`1`
- 真实商品行：`7`
- 数量合计：`196`
- coverage：`complete`
- sequences：`[1, 2, 3, 4, 5, 6, 7]`
- duplicateSequences：`[]`
- unparsedCandidateRows：`[]`
- warnings：`[]`

商品数量：

| Sequence | 数量 |
|---:|---:|
| 1 | 20 |
| 2 | 20 |
| 3 | 20 |
| 4 | 48 |
| 5 | 48 |
| 6 | 20 |
| 7 | 20 |
| 合计 | 196 |

### 第 4 项规格合并

原始断行：

```text
颜色:TH-202
7 卡皮巴拉0.7
```

只在 continuation 与当前 SKU `TH-2027` 精确匹配时重接为：

```text
颜色:TH-2027 卡皮巴拉0.7 自动铅笔套装【单卡价】
```

解析结果：

- sequence：`4`
- raw SKU：`TH-2027`
- 商品：`NO-2027卡皮巴拉自动铅笔按动铅笔套装卡通活动铅笔学生文具批发`
- 数量：`48`

断行开头的 `7` 没有成为假商品 sequence；真实 sequence 7 仍被保留，数量为 20。

旧错误结果：

- `duplicate_sequence:7`：已消失
- `unparsed_candidate_rows:1`：已消失
- `coverage_incomplete:7:196:196`：已消失
- `parser_fix_required`：已消失

## 10. 正式数据库保护证据

### 正式主库和 WAL

唯一正式 UI 核对前后完全相同：

| 文件 | Size | Mtime | SHA256 |
|---|---:|---|---|
| `data/jc-local.db` | 4,612,096 | `2026-08-01T01:44:30.2406133+08:00` | `78DAFF4A343F5842B40A29CC3A86986966DA751B7A4151498719C694C1055385` |
| `data/jc-local.db-wal` | 4,185,952 | `2026-08-01T02:18:48.0327061+08:00` | `42EA941154BD46620A722B986B363E00E7874B31631F61BF481DB7678B85BA26` |
| `data/jc-local.db-shm` | 32,768 | `2026-08-01T23:07:34.6283475+08:00` | `B2E9596D79CBC0854220258C70376399C95E94AD0C079CCC8E9855CCDD1563D4` |

说明：SQLite reader 启动时会更新 ephemeral SHM 协调文件，所以其时间相较任务最初的“服务停止”基线发生过变化；在正式 UI 核对前后，SHM 的 size、mtime 和 SHA256 完全相同。正式主库与 WAL 从任务开始到核对完成均未改变。

### 逻辑状态

唯一正式 UI 核对前后：

- `integrity_check`：`ok`
- `foreign_key_check`：`[]`
- `user_version`：`0`
- journal mode：`wal`
- Orders：count `494`，max id `514`，id sum `124905`
- Products：count `1808`，max id `1876`，id sum `1668884`，原始数量合计 `55878`
- Source documents：count `499`，max id `521`，id sum `127670`
- Product images：count `1707`，max id `1775`，id sum `1491750`
- Migration：count `17`，max version `17`
- 同一序列化规则的逻辑指纹：核对前后均为 `4aade79271208e7feedcec60d73c6c5f20d723c97a40b359033acd6077d91c58`

## 11. 原始资料保护证据

正式保存 PDF：

- `data/files/pdfs/50c44f4fafb5ae94_5126979961859106821.pdf`
- size：`192812`
- SHA256：`50C44F4FAFB5AE94DE9EB23A4FD5F2DC9E063D3F97119D51FC49048ED5CB22A3`

metadata：

- `data/1688-order-collector/metadata/5126979961859106821.manifest.json`
- size：`5442`
- SHA256：`13CEE2DE5527504EF77ABE6DF408B02D783ECD32C57EF16CE70E83260DA6E63F`

原始系统订单 84 文件夹中的 PDF 与正式保存 PDF SHA256 相同。7 张图片的 SHA256：

| 文件 | SHA256 |
|---|---|
| `1.jpg` | `E60B592BDD23C9EB8A1C921277447887E7C60AE1FE151DD71CB4A12FDD447E8E` |
| `2.jpg` | `6939C35879B6FEC0837978ADB864EC892790BBAF582FE37141F200A0C0880DE6` |
| `3.jpg` | `C879EFF2E141F409E942769C6FCD443C211EDB4D0CF1BC0B70EE56C4E0BB6145` |
| `4.jpg` | `CE1160B2FAF8A0578C632F8AD97A46E44F915DE7A7E79C862C2428CBEF84CE3E` |
| `5.jpg` | `47FB9ABE46FD5C4383E2C84D367CFCFD699D3A1E1DA52796A7C5B1F1081744DE` |
| `6.jpg` | `03B04AC86415646E0719DCF89E16F85723D4335D8B6F0A5D4845DBF3F4734F85` |
| `7.jpg` | `B53FDDA1C7C5811D3C8AE7849A2D88DC17BF623F700AE8873C8FFEECC43CECF7` |

PDF、7 张图片、文件夹和 metadata 均未修改、移动、重命名或覆盖。

## 12. 测试结果

| 检查 | 结果 |
|---|---|
| Unit | PASS：55 files，402 tests |
| Integration | PASS：41 files，236 tests |
| 系统订单 84 targeted Unit | PASS；包含 7 项、TH-2027、真实 sequence 7、196、coverage complete |
| production import/recheck route targeted Integration | PASS；首次导入与 recheck 均调用同一 `parsePdfBuffer`，route 为 readonly，DB 逻辑快照不变 |
| Playwright | PASS：83 passed，4 skipped，0 failed |
| `/import` smoke | PASS |
| production route | PASS |
| typecheck | PASS |
| lint | PASS：0 errors；321 个仓库既有 warnings |
| build | PASS：Next.js 16.2.10 production build |
| production bundle parser version | PASS：包含 `deterministic-parser-v12` |
| production Build ID | PASS：等于实现 Git HEAD |
| `git diff --check` | PASS |

production build 输出的 12 个 broad filesystem trace warnings 和 lint warnings 均为仓库既有警告，不是本次改动产生的错误。

新增测试覆盖：

- production API 使用当前 parser；
- “重新核对全部”使用当前 parser；
- 首次导入与重新核对共享 parser；
- parser version 与实现绑定；
- 系统订单 84 为 7 项、合计 196；
- TH-2027 不产生假 sequence；
- 真实 sequence 7 保留；
- sequence 1–7 各一次；
- coverage complete；
- 完全相同 duplicate render 可过滤；
- 同 sequence 不同内容继续失败；
- 未知候选行继续失败；
- recheck 保持只读；
- 图片 reconciliation 仅 dry run。

## 13. 未改变系统确认

- PDF 商品完整性 Gate：未降低
- 未知商品阻断：未改变
- 冲突 sequence 阻断：未改变
- 商品数量验证：未改变
- 采购数量验证：未改变
- Tracking 验证：未改变
- 图片规则：未改变
- 一键修复审批：未改变
- 正式资料默认阻断写入：未改变
- JC Import：未修改、未执行
- Google Sheets：未修改、未写入
- 1688 Collector：未修改、未运行
- System Order 编号规则：未改变
- Formal Export：未修改、未执行
- Hotsnet：未修改、未执行
- Migration 17：保持不变
- 正式导入：未执行
- 正式数据库：未修改
- Push：未执行

## 14. 最终明确确认

- THE RUNNING JC LOCAL SYSTEM USES THE FIXED PDF PARSER
- THE IMPORT RECHECK PATH USES THE SAME CURRENT PARSER AS TESTS
- SYSTEM ORDER 84 PARSES SEVEN PRODUCTS
- THE TOTAL QUANTITY IS 196
- SEQUENCES 1 THROUGH 7 EACH APPEAR EXACTLY ONCE
- THE SPLIT TH-2027 SPECIFICATION IS REJOINED SAFELY
- DUPLICATE_SEQUENCE_7 IS RESOLVED
- UNPARSED_CANDIDATE_ROWS IS RESOLVED
- COVERAGE_IS_COMPLETE
- THE PDF COMPLETENESS GATE WAS NOT RELAXED
- NO PRODUCTION IMPORT WAS EXECUTED
- PRODUCTION DATABASE WAS NOT MODIFIED
- GOOGLE SHEETS WAS NOT MODIFIED
- COLLECTOR WAS NOT MODIFIED
- NOT PUSHED
