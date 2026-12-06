# 04 — 冻结业务规则

每条格式：**规则 / 原因 / 受影响模块 / 允许修改的条件 / 回归测试**。
修改这些规则必须有用户明确授权，并先更新本文件与相关测试。

---

### F1. 1688 订单号必须作为字符串

- **规则**：订单号全程 `string`；使用 `normalizeOrderNo`；禁止 `Number(orderNo)`。
- **原因**：长订单号超过 JS 安全整数会丢精度。
- **模块**：`lib/tracking.ts`、导入、Collector、Sheets、匹配。
- **允许修改**：仅当全链路改为 BigInt/十进制库且通过长号回归，并经用户授权。
- **回归**：含长订单号的 unit/integration；导入幂等测试。

### F2. 已完成订单普通导入只能一次

- **规则**：`IMPORT_COMPLETED` 时标准导入跳过，0 订单/商品/图片/tracking 写入。
- **原因**：防止重复库存与重复物流证据。
- **模块**：`lib/order-import-completion.ts`、`lib/import-service.ts`。
- **允许修改**：用户明确授权改变幂等语义，并更新报告与测试。
- **回归**：`tests/unit/order-import-completion.test.ts`、`tests/integration/completed-order-reimport-protection.test.ts`、`tests/e2e/completed-order-reimport-protection.spec.ts`。

### F3. 套装整合不能重新开放订单导入

- **规则**：bundle 后组件 `active=0` 仍计入 `importProductCount`；完成态不清除。
- **原因**：套装是商品层变换，不是「未导入」。
- **模块**：`product-transformation.ts`、`order-import-completion.ts`。
- **允许修改**：同 F2。
- **回归**：完成态保护套件 + bundle 相关测试。

### F4. inactive 商品仍可作为历史导入证据

- **规则**：统计 `pdf_item_index > 0` 的可追溯原始导入事实，包含普通 `source_type='import'` 行（无论 active），以及由当前拆分 ledger 的变换前 snapshot 明确证明原来是 import 的保留父行。
- **原因**：拆分/套装后仍证明订单已导入；继承 PDF 序号的 split child、bundle 或手工商品不是新的原始导入事实，也不能重复计数。
- **模块**：`order-import-completion.ts`。
- **允许修改**：同 F2。
- **回归**：同上。

### F5. 部分导入只能走受控修复

- **规则**：`IMPORT_PARTIAL` → repair 路径；需明确确认写；禁止普通二次导入掩盖。
- **原因**：避免半成品重复叠加。
- **模块**：`import-repair.ts`、`/api/import/repair`。
- **允许修改**：用户授权 redesign 修复协议。
- **回归**：repair 相关 integration。

### F6. PDF 严格验证不能取消

- **规则**：正式写入需 `parseStatus=success` 且 coverage complete（`passesFormalCompletenessGate`）。
- **原因**：错解析导致错货。
- **模块**：`pdf-parser*.ts`、`import-service.ts`；现行 `deterministic-parser-v13`。
- **允许修改**：新 parser 版本 + 全量 corpus 回归 + 用户授权升版。
- **回归**：buyer-preview corpus fixtures、parser unit tests。

### F7. 图片规则不能放宽

- **规则**：manifest 序号 / 数字 basename / 单商品单图；禁止多图猜测映射。
- **原因**：错图绑定。
- **模块**：`source-image-reconciliation.ts`；Collector `1.ext`…`N.ext`。
- **允许修改**：用户授权新映射协议 + 测试。
- **回归**：image reconciliation tests。

### F8. 失败订单不能占系统订单编号

- **规则**：仅完整准备发布时分配；失败不消耗号码。
- **原因**：编号与真实系统订单文件夹对齐。
- **模块**：Collector `system-order-output.ts`、allocations。
- **允许修改**：用户授权改变编号策略（极少）。
- **回归**：Collector system order tests。

### F9. 系统订单编号永久递增且不回收

- **规则**：`系统订单 N` 递增；不填补缺号；同 1688 订单复用原号；普通 reset 不归零。
- **原因**：历史可追溯；用户可移动文件夹。
- **模块**：`.jc-system-order-index.json` + `system_order_allocations`。
- **允许修改**：仅 `reset-zero` 类危险操作且用户确认短语。
- **回归**：Collector index/allocation tests。

### F10. 最近 7 天使用 Malaysia 时间

- **规则**：`Asia/Kuala_Lumpur` 日历「今天 + 前 6 个完整日」。
- **原因**：业务时区固定为马来西亚。
- **模块**：Collector `config.ts`；`lib/order-chronology.ts`；Sheets 近 7 天。
- **允许修改**：用户明确改业务时区。
- **回归**：chronology / recent-seven-day tests。

### F11. Collector 扫描最新→最旧；处理最旧→最新

- **规则**：扫描顺序跟随网站；队列按 `orderTime ASC` 处理。
- **原因**：先清旧单、编号稳定。
- **模块**：Collector `candidate-selection.ts`、UI 文案。
- **允许修改**：用户授权。
- **回归**：oldest-first Collector tests/报告。

### F12. 已成功收集自动跳过

- **规则**：`COLLECTED_COMPLETE` / `LEGACY_IMPORTED` / 已分配系统订单 / 成功 Manifest 等排除再收集。
- **原因**：幂等与省时间。
- **模块**：Collector exclusion / queue。
- **允许修改**：用户授权。
- **回归**：Collector skip tests。

### F13. 不确认成功的 save 不能盲目重做

- **规则**：Hotsnet / Sheets / 导入在未确认成功前禁止无脑重放。
- **原因**：重复写入或重复上传。
- **模块**：Hotsnet resume（默认跳过 SUCCESS）、Sheets 去重与 upload lock、导入完成态。
- **允许修改**：改进幂等键后经授权。
- **回归**：idempotency / replay 相关测试与报告。

### F14. Google Sheets 去重以目标 Sheet 订单号为准

- **规则**：可见 Sheet 订单号已存在 → **整单跳过**。
- **原因**：防止重复行。
- **模块**：`lib/google-sheets/*`、recent-seven-day upload。
- **允许修改**：用户授权改去重策略。
- **回归**：Sheets idempotency / visible reconciliation tests。

### F15. 日期相同只显示一次；不同日期组之间只留一个全空白行

- **规则**：同日期组内日期列只显示一次；不同日期组之间只留一行 A:G 空白。日常最近 7 天上传只把新订单插入正确日期组，禁止重排全历史或整张 rewrite。
- **原因**：人工可读与固定版式。
- **模块**：`date-grouping.ts`、`chronological-layout.ts`、recent-seven-day upload。
- **允许修改**：用户授权改版式。
- **回归**：chronological layout、recent-seven-day integration、Google Sheets E2E。

### F15A. Google Sheets 可见历史 cutover 为 2026-08-15

- **规则**：可见 `JC产品资料` 只保留 2026-08-15（含当天）以后的订单；更早订单不得由自动上传或 `_JC_SYNC_LOG` reconciliation 自动恢复。cutover 清理仅为一次性维护，不得变成每日 cleanup。
- **原因**：固定当前可见业务历史边界，同时保留其他来源的完整原始历史。
- **模块**：`visible-history-policy.ts`、manual sync classifier、recent-seven-day upload。
- **允许修改**：用户明确授权新的 cutover 或恢复策略，并先备份与更新测试/文档。
- **回归**：pre-cutoff exclusion、sync-log non-restore、cutoff boundary、chronological insert tests。

### F16. Hotsnet 商品编号与图片文件名严格匹配

- **规则**：basename（忽略大小写）= 完整商品编号 + 支持扩展名。
- **原因**：防止传错图。
- **模块**：`tools/hotsnet-image-uploader`、Formal Export `images/<code>.ext`。
- **允许修改**：用户授权。
- **回归**：hotsnet engine tests + JC bridge tests。

### F17. 批次串行

- **规则**：Hotsnet 子批次（如最多 10）及 large-job 批次串行；Collector 下载串行。
- **原因**：稳定与可停。
- **模块**：Hotsnet constants / large-jobs；Collector collector loop。
- **允许修改**：用户授权并行模型 + 压力测试。
- **回归**：large job / serial tests。

### F18. 正式 DB 写操作必须有明确授权

- **规则**：AI/脚本不得对 `data/jc-local.db` 与 Collector 正式库执行写/迁移/Reset，除非用户本会话明确授权。
- **原因**：生产数据不可逆。
- **模块**：全部运维脚本、repair、reset bats。
- **允许修改**：N/A（流程规则）。
- **回归**：文档审计；测试隔离断言。

### F19. 不允许 AI 自行执行 Reset

- **规则**：禁止擅自跑 `reset-collector-data.bat` / `reset-collector-to-zero.bat` / 清空正式库。
- **原因**：`reset-zero` 可删编号与正式文件夹（危险）。
- **模块**：Collector reset scripts。
- **允许修改**：用户现场确认短语后，由用户或受权操作员执行。
- **回归**：reset 脚本安全检查测试（若有）。

### F20. 不允许上传 secret 或个人资料

- **规则**：GitHub 不得含 DB、PDF、真图、token、Profile、顾客 PII。
- **原因**：隐私与账号安全。
- **模块**：`.gitignore`、发布流程、本文档 14。
- **允许修改**：无（合规底线）。
- **回归**：secrets 扫描、tracked 文件检查。

### F21. 订单导入完成态以订单为准，不以商品 active 为准

- **规则**：幂等键 = 规范化订单号 + 导入完成分类；非「商品池是否还有 active 行」。
- **原因**：与 F2–F4 一致。
- **模块**：`order-import-completion.ts`。
- **允许修改**：同 F2。
- **回归**：completed-order-reimport-protection。

### F22. 并发导入保护

- **规则**：同订单导入使用锁 + `BEGIN IMMEDIATE` 等机制，防止并行双写。
- **原因**：竞态重复导入。
- **模块**：`order-import-lock.ts`、import-service。
- **允许修改**：用户授权换锁策略 + 并发测试。
- **回归**：并发相关 integration（若有）+ 完成态测试。

### F23. 取消点货只撤销 Receiving 确认

- **规则**：仅未完成海运中的 `confirmed` Receiving 记录可取消；取消只执行 `confirmed → draft`、`confirmed_at → NULL`，并更新时间。保留 `received_quantity`、`product_code`、成本、售价、图片、tracking、订单 lineage、商品状态及所有 transformation 资料。
- **原因**：用户可能点错商品或需重新核对数量，但撤销确认不能造成已录入资料丢失。
- **模块**：Receiving、`ProductDetailModal`、Formal Export eligibility。
- **允许修改**：必须由用户明确授权改变取消点货语义。
- **回归**：`tests/integration/receiving-unconfirm.test.ts`、`tests/e2e/receiving-unconfirm.spec.ts`、`tests/unit/receiving-ui.test.ts`。

### F24. 取消商品变换必须保留已完成成果并原子恢复

- **规则**：拆分/套装只能在原始 snapshot 可验证且结果没有后续业务依赖时取消；已完成海运、点货确认/编号/数量等后续资料、名称或成本修改、后续变换及历史 Export 均阻止取消。资格检查与恢复写入必须处于同一个 IMMEDIATE 事务，冲突时零部分写入。
- **原因**：不能为恢复变换前商品而破坏已经确认、导出或继续加工的业务成果。
- **模块**：`lib/transformation-cancel.ts`、取消变换 API 与商品详情。
- **允许修改**：用户明确授权改变取消资格或恢复语义，并补齐对应数据保护测试。
- **回归**：`tests/integration/transformation-cancel.test.ts` 及 Receiving/Restock 变换回归。

### F25. 实收数量与单位本钱独立

- **规则**：实收数量必须是有限且大于或等于 0 的数字；修改或确认实收数量不自动重算、分摊或覆盖单位本钱。单位本钱只在用户明确编辑该字段时改变并写审计。
- **原因**：数量与成本是不同业务事实；用户已明确不采用自动分摊。
- **模块**：Receiving API/UI、成本审计与 Formal Export 映射。
- **允许修改**：用户明确授权新的成本处理规则，并更新冻结测试与界面说明。
- **回归**：Receiving 数量验证、成本审计、净成本与 Formal Export integration。

---

## 标注说明

- **用户业务规则**：时区 Malaysia、系统订单桌面路径默认值等运营约定。
- **历史背景**：Collector 曾短暂接入主系统后 rollback（commit `9befddc`）。
- **待确认**：专用 restore 自动化是否将来提供。
