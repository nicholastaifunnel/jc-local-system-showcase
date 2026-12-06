# PDF Import Repair Report

## 1. PDF 是主要 Source of Truth
永久保存在 PDF 资料库中的原始 PDF，加上最新确定性 Parser，是订单／商品／Tracking／金额等事实字段的 Source of Truth。DeepSeek 不参与事实字段。

## 2. 为什么旧的重复导入不能证明完整
旧逻辑只按 `sha256` 判断 PDF 已存在就返回“完成／PDF 重复”，不会用最新 Parser 重新建立 expected facts，也不会比较缺失商品／关系。因此第二次绿色完成不能证明第一次已完整。

## 3. PDF 重新读取流程
1. 读取永久保存 PDF  
2. 校验 fingerprint  
3. 使用 `deterministic-parser-v3` 解析  
4. 建立 expected / existing  
5. 生成 Repair Plan  
6. 无冲突才允许写入  
7. SQLite 事务补齐  
8. 重新审计，通过才 `repaired_verified`

## 4. 全部 PDF 事实字段清单
订单：订单号、下单／发货时间、金额、运费、优惠、Tracking、物流编号、PDF fingerprint、PDF 关系。  
商品：全局 item index、名称、颜色、规格、数量、单价、小计、所属订单／PDF。  
关系：order→product、PDF→order、PDF→product、identifiers。

## 5. Parser version
`deterministic-parser-v3`

## 6. Copy (23) 真实根因与修复
PDF 有完整 buyer-preview 表格与 1 件商品。旧 Parser 失败原因：行号 `1` 单独成行，`parseBuyerPreviewRowStart` 要求同行必须有剩余文本。  
修复：支持 lone row index。  
现在：订单 1，商品 1，数量 15。DB 仍为 0 商品 → `pdf_reparse_repairable`。

## 7. Copy (33) 真实根因与修复
PDF 有 1 件商品。旧 Parser 失败原因：单价行 `0.48 元/` 单位为空，尾部正则 `元(?:/\S+)?` 无法匹配。  
修复：改为 `元(?:/\S*)?`。  
现在：订单 1，商品 1，数量 150。DB 仍为 0 商品 → `pdf_reparse_repairable`。

## 8. Copy (29)/(31) 数量警告解释
旧警告来自 Parser 漏读商品行，不是 PDF 汇总字段本身错误。  
- Copy(29)：现解析 8 商品／数量合计 260；DB 仅 2；缺 6。声明 260 与完整解析一致。  
- Copy(31)：现解析 5 商品／数量合计 720；DB 仅 3；缺 2。声明 720 与完整解析一致。  
另修复：商品名以 `2元...` 开头不再被误判为价格行；货号 `--` 可作为占位。

## 9. 重新核对全部
`POST /api/import/recheck` 只读。从 PDF 资料库重读并更新审计分类，不写 products/orders。

## 10. 一键修复问题项
`POST /api/import/repair` 仅处理 `pdf_reparse_repairable` 且无冲突项。默认 `allowFormalWrite=false`，正式写入被阻断，等待用户批准。

## 11. Repair Plan
包含 expected/existing、missingOrders/Products/Identifiers/Relations、correctableProducts、blockedReasons、conflicts。只有 blocked/conflicts 为空才可自动修复。

## 12. 确定性身份
订单：PDF fingerprint + order number。  
商品：PDF fingerprint + order number + pdf_item_index，并核对名称／颜色／规格／数量／单价。  
禁止短名／模糊名／图片相似度／数组 index。

## 13. 事务与幂等保护
每个 PDF 独立事务；失败回滚该 PDF。重复执行在资料已完整时返回 `no_progress`，不新增重复商品。

## 14. 下游资料保护
已有 shipment／receiving／split／bundle／export 时，禁止覆盖原始事实。不覆盖 `current_quantity`、`short_name`、点货编号、图片。

## 15. 图片可选规则
无图商品正常。历史无图片清单时状态为 `unknown`，不因缺图阻止 PDF 事实修复。

## 16. 无图商品正常状态
UI 明确：无图商品属于正常状态，不计入导入失败。

## 17. 暂时错误与 Parser 错误的重试差异
暂时 I/O／busy：最多 3 次。  
Parser 仍得到订单 1／商品 0：立即 `parser_fix_required`，不空转重试。

## 18. 修复历史
`import_repair_batches` + `import_repair_attempts` 永久保留 before/plan/after 与补齐计数。

## 19. 页面 UI
`/import` 底部 Action Panel：重新核对全部、一键修复确认 Modal、可修复／解析器问题／来源警告摘要。

## 20. 当前正式资料只读计划
已对 Copy(16)-Copy(40) 运行只读重新核对。结果摘要：
- 完整：19
- 可安全修复：5（23 补 1 商品；25 纠正 17 个源字段差异；29 补 6 商品；31 补 2 商品；33 补 1 商品）
- 人工检查：1（Copy 27：DB 5 > 解析 4）
- 解析器仍无法处理：0

## 21. 正式资料未执行修复声明
本次未对正式 25 文件夹执行修复写入。未新增正式商品、未修改正式订单／Tracking／数量／价格。

## 22. 自动化测试
- buyer-preview 去敏 fixture：Copy23/33/31 版式  
- 旧 pdf-parser fixtures 继续通过  
- repair plan／事务补齐／幂等／formal_write_blocked／parser_fix_required 立即停止／recheck 只读

## 23. 功能回归
导入、重复验证、history、图片映射、点货等既有路径保持；修复为扩展，不是第二套导入系统。

## 24. 验证命令
- `npm run lint`：通过（10 个既有 warning，无新增）
- `npm run typecheck`：通过
- `npm run test`：22 files / 134 tests 通过
- `npm run test:integration`：15 files / 72 tests 通过
- `npm run test:e2e`：重跑后 40 passed / 1 skipped
- `npm run build`：通过（既有 Turbopack tracing warning）
- `npm run verify`：通过

## 25. commit
`feat: add PDF reread and import repair`

## 26. Push状态
未 push。

## 27. 遗留问题
- 等待用户批准后，才对正式可修复 5 项执行 `allowFormalWrite=true`
- Copy(27) 需人工检查为何 DB 比最新解析多 1 件
- Copy(25) 的 17 个源字段差异在批准修复前应再确认无下游依赖

## Final Verdict
- PDF REREAD ENGINE PASS
- PARSER REGRESSION COVERAGE PASS
- COPY 23 PARSER SUPPORT PASS
- COPY 33 PARSER SUPPORT PASS
- READ ONLY FULL RECHECK PASS
- DETERMINISTIC REPAIR PLAN PASS
- ORDER AND PRODUCT REPAIR PASS
- IDENTIFIER AND RELATION REPAIR PASS
- OPTIONAL IMAGE RULE PASS
- REPAIR IDEMPOTENCY PASS
- REPAIR TRANSACTION SAFETY PASS
- FORMAL DATA READ ONLY PLAN PASS
- FULL FUNCTION REGRESSION PASS
