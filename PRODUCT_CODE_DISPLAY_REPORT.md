# PRODUCT CODE DISPLAY REPORT

## 1. 商品编号真实数据来源

商品编号来自当前海运批次的 `receiving_records.product_code`（shipment-scoped），不是 `products` 表全局字段。

- 点货页：直接使用 receiving API 已返回的 `productCode` + `status`
- 商品池「已入海运／点货」：`GET /api/products?filter=in_shipment&shipmentId=` 新增只读字段  
  - `receivingProductCode`  
  - `receivingStatus`  
  查询绑定 `shipment_id = 当前选择 shipment AND product_id = 当前 product AND is_hidden = 0`，按 `rr.id DESC LIMIT 1`

## 2. 为什么不能作为 product 全局编号

同一 product 可出现在多个 shipment，并拥有不同编号。若写入 products 或按 product_id 任意取一条 receiving，会造成串号。完成 Shipment A 也不影响 Shipment B 的编号。

## 3. 商品池显示规则

| 视图 | 行为 |
|------|------|
| 商品池商品 | 不显示 |
| 已入海运／点货（已选 shipment） | confirmed 且编号非空 → 规格／颜色下显示「商品编号：xxxx」 |
| 全部商品（无 shipment 上下文） | 不显示 |
| 已完成 shipment | 仍显示（只读可查看） |
| draft / 空编号 | 不显示资料区摘要 |

样式：与规格／颜色同级（12px / 400 / 1.5），`tabular-nums`，长编号可换行。

## 4. 点货显示规则

- 已确认：商品资料区在订单编号／海运批次／参考成本下显示「商品编号：xxxx」
- 待点货：不重复显示摘要；右侧输入框保留
- 全部商品：仅 confirmed 显示摘要
- 右侧商品编号列始终保留（含已点货核对）

样式：与辅助资料同级（14px / 400 / 1.45）

## 5. 多 shipment 商品处理

集成测试：同 product 在 SHIP-A=`1154`、SHIP-B=`2301`；切换 shipmentId 后 API 返回对应编号，互不串号。

## 6. 已完成 shipment 显示

完成状态不隐藏编号；商品池 completed 视图与点货只读视图均可查看。

## 7. 普通／配套／拆分／手动覆盖

规则统一：只要当前 shipment 的 receiving 为 confirmed 且 `product_code` 非空即显示，不区分来源类型。

## 8. 响应式验收

编号落在商品资料列内，使用 `overflow-wrap`；不改动采购数量／已收数量／编号输入／操作列网格。卡片可略增高一行辅助资料。

## 9. 自动化测试

- `tests/unit/product-code-display.test.ts`
- `tests/integration/product-code-display.test.ts`
- `tests/e2e/product-code-display.spec.ts`

## 10. 功能回归

未改编号生成、保存、确认、Export、配套／拆分、workflow。仅增加只读展示与 API 读取字段。

## 11. 验证命令

```
npm run lint
npm run typecheck
npm run test
npm run test:integration
npm run test:e2e
npm run build
npm run verify
```

## 12. Commit

`feat: show confirmed product codes in product views`

## 13. Push 状态

无 remote，未 push。

---

## 最终判定

| 项 | 结果 |
|----|------|
| PRODUCT POOL PRODUCT CODE DISPLAY | **PASS** |
| RECEIVING PRODUCT CODE DISPLAY | **PASS** |
| MULTI SHIPMENT CODE ISOLATION | **PASS** |
| FULL FUNCTION REGRESSION | **PASS** |
