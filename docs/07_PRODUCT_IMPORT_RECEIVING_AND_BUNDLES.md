# 07 — 商品导入、点货与套装

## 导入入口

- UI：`/import`
- 默认来源：`C:\Users\HP\Desktop\JC SYSTEM 订单\系统订单`（server 可用 `JC_SYSTEM_ORDER_IMPORT_ROOT` 覆盖）
- 只读扫描 API：`GET /api/import/system-orders/source`
- 绑定文件夹导入 API：`POST /api/import/system-orders/subfolder`
- 原手动备用 API：`/api/import/subfolder`；其它 API：`runs`、`recheck`、`repair`
- 核心：`lib/import-service.ts`、`pdf-parser.ts`、`order-import-completion.ts`

`/import` 进入时只自动扫描直接子目录，不建立 import run、不解析 PDF、不写 DB。正式导入仍需用户点击「开始导入」，并按文件夹严格串行处理。

绑定模式只接受 `folderName` / `sourceRevision` / `importRunId`；根目录由 server 决定。每个标准「系统订单 N」必须恰好有一个 PDF，并以文件名、size、mtime 的 SHA-256 revision 防止扫描后来源改变。路径穿越、绝对路径、UNC/drive 注入以及 symlink/junction 均 fail closed。源文件始终只读，不移动、删除、rename 或写入 flag。

绑定和手动两种来源最终都只调用 `importSubfolderAsync()`；Parser、coverage gate、图片匹配、完成态幂等与 order import lock 没有分叉。

## 输入契约（系统订单文件夹）

```
系统订单 N/
  {订单号}.pdf
  1.jpg|png|webp
  2.ext
  ...
```

图片序号必须与 PDF 商品顺序一致（Collector 已保证时）。

## Parser

- 现行版本常量：`deterministic-parser-v13`（分页后商品候选不再受首行序号上限限制；数量 coverage Gate 保持严格）
- **无 AI** 解析订单事实；文本确定性规则
- 正式门禁：`passesFormalCompletenessGate` / coverage complete
- recheck 使用当前 parser（历史修复：runtime parser 部署问题）
- 曾因 Gate 失败保留的 PDF 继续走“重新核对／一键修复”；预览不写正式商品。用户确认后，完整修复在同一事务内更新解析成功状态，后续普通导入按已完成订单跳过。

历史报告中的 v6–v12 为演进过程；**不得**文档写成现行仍是旧版。

## 图片匹配（严格）

`lib/source-image-reconciliation.ts`：

1. Manifest 序号精确
2. 否则数字文件名 = 商品序号
3. 否则「恰好 1 商品 + 1 非数字图」
4. 否则不猜测

## 完成态与二次导入（冻结）

| 状态 | 含义 | 标准导入 |
|------|------|----------|
| `IMPORT_COMPLETED` | 已有可追溯原始导入商品证据（含 inactive/已拆分父行） | 跳过 |
| `IMPORT_PARTIAL` | 不完整 | 走 repair |
| `IMPORT_FAILED` | 失败 | 可按规则重试 |
| `NOT_FOUND` | 未见过 | 可导入 |

原因码例：`ORDER_ALREADY_IMPORTED_SKIP`、`ORDER_IMPORT_PARTIAL_USE_REPAIR` 等。

**套装后不能重新导入**：F3/F4。

原始导入证据按原商品行计数。普通 import 行即使 inactive 仍有效；商品全部拆分后，只有能由当前 transformation 的变换前 snapshot 证明原来是 import 的保留父行继续代表该原始事实。split child 继承的 PDF 序号只用于来源追溯，不会被重复统计；manual、bundle 或由它们拆出的商品也不会因此升级为完成态。证据缺失或损坏时维持 partial/unknown，并走受控检查或 repair。

## 并发

`order-import-lock.ts` + 事务，防止同单并行双写。

## 商品列表 / 详情

- 列表过滤：`activeProductShapePredicate`（active、非 split_parent、非被 bundle 消费等）
- PATCH：短名、备注、数量、成本等
- 售价：独立 PATCH `selling-price`
- 直播后缀：`live-name-suffix`
- 导入商品无通用 DELETE；`active=0` 来自变换

## 套装 / 拆分

- `POST /api/products/bundle`、`split`
- 套装消耗组件数量至 0 并 inactive
- `bundle_request_dedup` 幂等（migration 012）
- 取消变换：`transformations/cancel`（可逆性以 migration 003 为准）
- 取消资格在实际写事务内复核；已完成海运、已处理 Receiving、后续名称/成本/数量变更、后续变换或历史 Export 会阻止取消。冲突时整项回滚，不留下部分恢复。

## Receiving（点货）

1. 海运 Excel → matching（tracking 规范化）
2. `/receiving` 确认、填编码、搜索过滤
3. 手动隐藏不影响「订单已导入」
4. 手工商品：`manual_receiving`；硬删有资格校验
5. 修改实收数量不会自动重算或分摊单位本钱；单位本钱只在用户明确手工编辑时改变并写入审计。

### 已点货撤销

- 未完成海运中的 `confirmed` 记录可从商品详情执行「取消点货」。
- 专用 API：`POST /api/receiving/[id]/unconfirm`。
- 状态恢复为 `draft`，同时 `confirmed_at=NULL`；不新增其他 Receiving 状态。
- `received_quantity`、`product_code`、数量模式、成本、备注及全部商品/物流/套装拆分资料保持不变。
- 操作与 `receiving_unconfirmed` audit 在同一事务中完成；已完成海运继续只读。
- 取消后只影响未来 Formal Export 的资格；历史 `export_runs`、`export_items` 和旧产物不回滚。

## Restock（补货）

- migration 016；页面 `/restock`
- 从点货移入、改状态、transfer + preflight
- Formal Export 排除不当 restock 状态行

## 物流字段

- `normalizeOrderNo` / tracking 规范化（NFKC、空白、ASCII 大写）
- 匹配：`product_source_logistics` 与 `order_identifiers`

## 危险边界

| 操作 | 级别 |
|------|------|
| 普通导入 | 普通（写正式库） |
| repair `confirmWrite=true` | 危险，需授权 |
| 生产清理脚本 | 危险，需授权 |
| 放宽 parser/图片规则 | 禁止未经授权 |

## 测试锚点

- `tests/integration/completed-order-reimport-protection.test.ts`
- `tests/e2e/completed-order-reimport-protection.spec.ts`
- buyer-preview corpus under `tests/fixtures/`
