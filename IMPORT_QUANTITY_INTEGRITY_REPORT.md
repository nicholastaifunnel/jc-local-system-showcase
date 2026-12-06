# Import Quantity Integrity Report

## 1. 商品行与货品总量的职责区别

- **商品行 = primary truth**：序号、货号、名称、颜色、规格、quantity、单价、优惠、行金额、订单／PDF 关系。
- **货品总量 = secondary validation invariant**：仅用于交叉验证商品行合计是否一致。
- 完整性以商品行覆盖、序号连续、字段齐全、Parser↔DB 逐项一致为主；货品总量不能取代商品行。

## 2. 为什么不能完全忽略货品总量

货品总量能帮助发现：

- 漏读商品行
- 重复商品行
- 单行 quantity 解析错误
- 跨页遗漏

当商品行合计与声明总量不一致时，必须调查具体缺失／错误行，而不是静默通过。

## 3. 为什么不能依靠货品总量修改数据

禁止用货品总量：

- 推算商品行数
- 凭空新增商品
- 平均分配 quantity
- 覆盖 `original_quantity` / `current_quantity`
- 删除数据库商品
- 猜测缺少的是哪一条

`declared_total_quantity_mismatch` 本身不产生任何数据库写入计划。

## 4. Copy (27) 漏读的真实根因

PDF 第 3 项颜色换行：

```text
颜色：HM223
幻灵九尾狐套
6
尺寸：整套
```

`deterministic-parser-v3` 的“单独序号行”支持把孤立的 `6` 误判为新商品行起点，导致：

1. 第 3 项在尚未读到数量／价格尾部前被截断并丢弃
2. 假行 `6` 无有效尾部也被丢弃
3. Parser 只剩 4 条；DB 仍有正确的 5 条

**不是** DB 第 5 件多余，也不是货品总量字段本身错误。  
漏读的是第 3 项（幻灵九尾狐，qty5 / 81.00 / 364.50），表现为 Parser=4、DB=5。

## 5. Parser 修复

`deterministic-parser-v4`：

1. `indexOnly` 标记单独数字行
2. 若当前商品块尚未抽出 quantity/price 尾部，则把该数字并入当前行内容，不开启新行
3. `parseMoneyValue` 支持千位逗号（`1,760.50`）
4. `extractLabeledMoney` 跳过表头 `优惠（元）`，且下一行只接受独立金额行，避免把商品行首数字当成优惠

去敏 fixture：`FIXTURE_BUYER_PREVIEW_WRAPPED_COLOR_DIGIT`

## 6. 五条商品验证结果

| 序号 | 数量 | 单价 | 金额 |
|------|------|------|------|
| 1 | 5 | 86.10 | 387.45 |
| 2 | 3 | 73.50 | 198.45 |
| 3 | 5 | 81.00 | 364.50 |
| 4 | 5 | 54.80 | 246.60 |
| 5 | 5 | 86.10 | 387.45 |

- 商品行数量合计：23
- 货品合计：1760.50
- 优惠：176.05（源文 `-176.05`，系统存绝对值）
- 实付款：1584.45
- 无第 6 件假商品
- 正式数据库：**未写入**

## 7. UI 分类

| 条件 | 普通用户文案 |
|------|----------------|
| 商品行完整且交叉验证通过 | 商品资料已完整 |
| 商品行漏读 | 商品读取不完整：PDF有N项，当前读取M项 |
| 行已强验证，仅汇总差异 | 商品资料已完整 + 技术详情说明汇总差异 |

禁止模糊文案「货品总量错误」。

## 8. Repair Plan 保护

- 只根据 `missingProducts` / `duplicate` 调查结论 / `sourceFactDifferences` / `missingRelations` 生成可写计划
- `declared_total_quantity_mismatch` / `source_summary_quantity_mismatch` **不**产生写入
- DB 商品数 > Parser 时：`manual_review`，文案明确「优先调查漏读，禁止自动删除数据库商品」
- 正式写入默认 `allowFormalWrite=false`

## 9. 测试

覆盖：

1. Copy(27) fixture 读出 5 条
2. 5+3+5+5+5=23
3. 行完整且总量一致 → complete
4. 少读一行且总量不一致 → incomplete
5. 总量一致但序号缺一行 → incomplete
6. 强验证后单独汇总差异 → `source_summary_warning`
7. 汇总差异不生成写入计划
8. 汇总差异不能改 quantity
9. DB5 / Parser4 不自动删除
10. Copy(23)/(33)/(31) 回归
11. 空白尾页 fixture 仍通过
12. 负优惠与千位金额解析

## 10. Commit

`fix: validate import quantities against product rows`

## 11. 未 push

本地仓库无 remote 推送；本次不 push。

## 12. 正式数据库未写入

全程只读调查与 Parser／判定逻辑修复；未设置 `allowFormalWrite=true`，未改正式商品／数量／价格／Tracking，未删库。

---

## 最终判定

| 项 | 结果 |
|----|------|
| PRODUCT ROW PRIMARY SOURCE | PASS |
| DECLARED TOTAL CROSS CHECK | PASS |
| COPY 27 FIVE ROW COVERAGE | PASS |
| NO QUANTITY GUESSING | PASS |
| REPAIR PLAN SAFETY | PASS |
| FULL FUNCTION REGRESSION | PASS（lint/typecheck/unit/integration/e2e/build/verify） |
