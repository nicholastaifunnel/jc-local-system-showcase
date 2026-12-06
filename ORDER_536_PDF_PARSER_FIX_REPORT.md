---
document_status: current-task-validation
authority: task-verification-evidence-not-system-specification
date: 2026-10-07
timezone: Asia/Kuala_Lumpur
---

# 系统订单 536 PDF 商品解析修复验收

STATE: **PASS**

验收对象为 `deterministic-parser-v13` 与独立验证构建。代码与回归测试通过后，已按用户的单独明确授权加载正式 build、重启本地服务，并仅对系统订单 536 完成一次现有 repair 入口写入。当前运行版本已由 health 确认为 v13；正式放行结果见下文。

ROOT CAUSE:

原始 PDF 共 3 页，商品分布为第 1 页 1–6、第 2 页 7–21、第 3 页 22–27。原解析器分别接受 6、15、0 行。

首个失败点在 `collectBuyerPreviewRowBlocksInRange()`：每个重复表头开始一个新范围，`current=null`，旧判断只允许首个候选 `rowIndex <= 20`。第三页首行 22 因此被拒绝，随后 23–27 同样被静默丢弃。页尾清空完整行后，headerless 分页也可能触发同一缺陷。

文本层已完整提取六个后续商品；不是 PDF 页数限制、Y 坐标、文本 block 排序或图片截断。真正的货品合计出现在第 27 行之后。修改业务代码前已保存根因记录并完成真实文件复现。

FIX:

1. 移除分页后首个商品候选的固定序号上限。活动行仍保留现有规格数字保护；候选仍必须通过商品名称及数量/价格尾部验证，损坏候选继续阻断 coverage。
2. 保持原有数量相等 Gate、重复行检查和数字文件名精确图片映射。额外数字图片此前会被静默忽略，现明确告警且不猜绑；尚无商品序号的失败文件暂存不产生误报。
3. 临时库回归发现：成功 repair 原先未清除旧 `parse_failed`，会影响完成态跳过。现在仅在用户确认执行、计划可执行且无冲突、商品/订单数量精确核验通过后，在同一 IMMEDIATE 事务内写成功解析状态。失败回滚；保留原 PDF 路径、指纹及首次导入时间。
4. Parser 标记升为 v13，同步版本断言和权威文档。没有订单白名单、正式商品手工补行或 Gate 放宽。

FILES CHANGED:

- `lib/pdf-parser-core.ts`
- `lib/import-parser-version.ts`
- `lib/source-image-reconciliation.ts`
- `lib/import-repair.ts`
- `tests/unit/buyer-preview-high-sequence-pagination.test.ts`（新增 16 项）
- `tests/integration/multipage-import-gate.test.ts`（新增 7 项）
- `tests/unit/multi-page-pdf-parser.test.ts`（版本断言）
- `tests/unit/system-order-84-pdf-readonly-diagnostic.test.ts`（版本断言）
- `tests/integration/system-order-84-import-recheck-route.test.ts`（版本断言）
- `docs/00_JC_SYSTEM_MASTER_INDEX.md`（仅更新本次 parser 版本，保留原有修改）
- `docs/04_FROZEN_BUSINESS_RULES.md`（仅更新本次 parser 版本，冻结标准不变）
- `docs/07_PRODUCT_IMPORT_RECEIVING_AND_BUNDLES.md`
- `ORDER_536_PDF_PARSER_FIX_REPORT.md`

ORDER 536 BEFORE / AFTER（首次只读解析验收，正式放行前）:

| 项目 | BEFORE | AFTER |
|---|---:|---:|
| 解析订单 | 1 | 1 |
| 商品行 | 21 | 27 |
| 解析数量 | 458 | 578 |
| PDF 声明数量 | 578 | 578 |
| coverage Gate | FAIL | PASS |
| 安全图片绑定 | 21 | 27 / 27 |
| DB 商品 | 0 | 0 |
| recheck 状态 | parser_fix_required | pdf_and_image_repairable |
| 解析/图片警告 | coverage 不完整、数量不符 | 无 |

27 个来源图片文件与 SHA-256 均唯一；每项精确映射 `序号.jpg`。前 21 项完整商品事实及图片指纹与原解析结果完全一致；没有位移、重复用图或丢图。新版完整扫描、来源 revision 检查和只读 recheck 均通过。

REGRESSION:

| 验证 | 结果 |
|---|---|
| 全量 unit | 68 文件 / 561 测试 PASS |
| 全量 integration | 52 文件 / 476 项完成验证；首次 468 PASS、8 项受沙箱限制；受影响的两个套件复跑 40/40 PASS |
| parser 专项 | 10 文件 / 87 测试 PASS，包含新增 16 项 |
| 既有 corpus 前后比较 | 12 份既有 corpus + 单页/多页 fixture，共 14 份完整事实完全一致 |
| 相关 Playwright | 6/6 PASS |
| Git diff whitespace | PASS |
| 正式资料保护 | 所有测试后 DB/WAL 指纹及修改时间、源目录与正式存储清单未变 |

集成测试初次的 8 项失败均有 Windows sandbox EPERM 证据：5 项备份 junction、3 项导入来源 canonical-path。只对这些套件进行工具批准的沙箱外复跑，仍使用全新的临时 DB/合成资产；没有修改测试断言。单元测试同类环境问题解决后，完整套件重新执行为 561/561 PASS。

用户要求的回归覆盖：

| TEST | 覆盖及结果 |
|---|---|
| 1 | 多页继续商品，高序号页首与 headerless 分页全部保留：PASS |
| 2 | 每页重复表头不成为商品：PASS |
| 3 | 页前最后行/页后第一行、相同渲染去重、冲突重复阻断：PASS |
| 4 | 最后合计/买家留言不成为商品：PASS |
| 5 | 解析总数量等于声明总数量，Gate PASS：PASS |
| 6 | 删除一个商品行后 Gate FAIL；导入及 repair 均零商品写入：PASS |
| 7 | 原单页完整解析事实不变：PASS |
| 8 | 既有多页 corpus 完整事实不变、无重复：PASS |
| 9 | 图片等量，预览/执行逐序号一致：PASS |
| 10 | 少图明确缺失且后续不移位；多图明确告警并写入导入历史：PASS |

另验证了未确认 repair 零写、修复失败回滚、修复成功后重导跳过、PDF 与导入时间保留，以及现有 14 天窗口/Asia-Kuala_Lumpur、整单去重、导入历史、图片补绑相关测试。未修改这些业务规则。

Playwright 的完成态用例为 DOM 文案验证，真实数据库幂等性以 integration 为准。浏览器测试在最终 repair 状态修改前完成；该修改不涉及浏览器流程，最终 repair 行为已由其后的完整 integration 覆盖。

BUILD: **PASS** — 独立目录完成 Next.js 16.2.10 构建；1 条非致命 NFT tracing warning。

TYPECHECK: **PASS** — 包括三份原有 untracked 运维脚本的静态检查；未执行或修改这些脚本。

LINT: **PASS** — 0 errors / 7 existing warnings，均位于本次未修改的文件。

REAL REPAIR EXECUTED: **YES（现有正式入口，1 次请求、1 次尝试）**

ORDER_536_IMPORT_COMPLETE: **YES**

正式放行验收（2026-10-07）：

- BUILD_ID 为 `local-1791378611896`，运行中的 health 返回 `deterministic-parser-v13`；正式导入页与商品池正常。
- 写入前现有只读 recheck 为 `pdf_and_image_repairable`：1 订单、27 商品、578/578、coverage PASS、27/27 安全图片绑定、DB 商品 0。执行前再次核对 PDF fingerprint、来源 revision 与全部图片 SHA/文件映射，均未改变。
- 仅调用一次现有正式 repair transaction；结果为 `repaired_verified`，数据库为 1 订单、27 商品、数量 578、图片 27/27。解析状态为 `success`，旧 `parse_failed` 已清除；原 PDF path、fingerprint 与首次导入时间保留。
- 随后只读 recheck 为 `not_needed`、`canRepair=false`，完成态为 `IMPORT_COMPLETED` / `ORDER_ALREADY_IMPORTED_SKIP`。未再次执行真实导入，没有重复商品、重复图片、缺图或部分写入。
- 36 张表逐行核对，变更仅属于该订单正常 repair/import 记录；原有 11,880 个资产文件内容与元数据不变。商品池、导入历史与 16 个海运的只读导出预览均验证通过；未执行真实导出。
- 所有正式资料与详细诊断证据仅保留在 ignored 本地目录 `tmp/order-536-release/`；旧 build 已保留。本次启动跳过自动维护，避免备份或图片清理产生额外业务变更。

PUSHED: **NO**

COMMIT: 本修复按用户授权独立创建本地 commit，消息为 `fix(import): handle high-sequence multipage PDF rows in parser v13`；具体哈希以 Git 历史为准。父基线为 `88336e8d068baa245c0c359534f05f85a18607aa`。原有 unrelated dirty/untracked 及混合文档中的 Sheets 修改均保留在工作区，不包含在本次提交中。

测试命令（unit/integration 配置自动建立独立 DB/storage；构建与浏览器命令在独立验证副本执行）：

```powershell
npm test
npm run test:integration
npm run test:integration -- tests/integration/full-backup.test.ts
npm run test:integration -- tests/integration/import-api.test.ts
npm run lint
npm run typecheck
npm run build
npm run test:e2e -- tests/e2e/system-order-import-source.spec.ts tests/e2e/completed-order-reimport-protection.spec.ts tests/e2e/google-sheets-product-data.spec.ts
```

验证日志 / 报告路径（全部位于 `C:/jc-local-system/tmp/order-536/`，该目录已由原有 .gitignore 排除）：

- `root-cause-before-change.md`：修改前首个失败点记录。
- `preview-before.json` / `preview-after.json` / `preview-final.log`：真实只读前后预览。
- `full-fact-comparison.log` / `corpus-baseline.local.json`：原实现前 21 项事实及既有 corpus 比对。
- `final-acceptance.log`：严格断言与全量测试后的正式资料不变验证。
- `unit-final.log`：561/561。
- `integration-full.log`、`integration-environment-recheck.log`、`integration-api-recheck.log`：全部集成结果及环境复跑。
- `build-20261007-125649.log`、`typecheck-20261007-125933.log`、`lint-20261007-125933.log`。
- `test-e2e-20261007-125514.log`：6/6。
- `isolated-validation-commands.txt`：隔离副本路径、完整安全环境、复现命令。
- `final-build-source-hashes.json`：最终 build 与当前四个核心源文件指纹一致。
- `existing-untracked-static-check-hashes.json`：原有脚本未改证明。

真实 PDF、图片及文本层证据仅作本地读取/ignored 诊断资产，没有进入新增测试夹具或 Git。
