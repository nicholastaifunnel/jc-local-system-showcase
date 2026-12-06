# JC Local System V1 — Test Matrix (48 Fixed Cases)

| ID | Test Case | Test File | Status |
|----|-----------|-----------|--------|
| TC01 | 一个 PDF、一个订单、一个商品 | `tests/unit/pdf-parser.test.ts` | PASS |
| TC02 | 一个 PDF、多个订单 | `tests/unit/pdf-parser.test.ts` | PASS |
| TC03 | 一个订单、多个商品 | `tests/unit/pdf-parser.test.ts` | PASS |
| TC04 | 一个订单、多个 Identifier | `tests/unit/pdf-parser.test.ts` | PASS |
| TC05 | 图片 1,2,3,5 不移位 | `tests/unit/import.test.ts` | PASS |
| TC06 | 同一 PDF 重复导入 | `tests/integration/db.test.ts` | PASS |
| TC07 | 相同订单号重复出现 | `tests/integration/db.test.ts` | PASS |
| TC08 | DeepSeek 返回 JSON | `tests/unit/deepseek.test.ts` | PASS |
| TC09 | DeepSeek 返回普通文字 | `tests/unit/deepseek.test.ts` | PASS |
| TC10 | DeepSeek API 失败 | `tests/unit/deepseek.test.ts` | PASS |
| TC11 | DeepSeek 返回空白 | `tests/unit/deepseek.test.ts` | PASS |
| TC12 | 海运 Excel 读取集运单号 | `tests/unit/shipment-parser.test.ts` | PASS |
| TC13 | 海运 Excel 只使用明细区「单号」 | `tests/unit/shipment-parser.test.ts` | PASS |
| TC14 | 包裹号不能成为 Tracking | `tests/unit/shipment-parser.test.ts` | PASS |
| TC15 | Tracking 保留前导零 | `tests/unit/tracking.test.ts` | PASS |
| TC16 | Tracking 保留下划线 | `tests/unit/tracking.test.ts` | PASS |
| TC17 | 初次导入海运自动匹配一次 | `tests/unit/matching.test.ts` | PASS |
| TC18 | 打开海运页面不自动匹配 | `tests/unit/matching.test.ts` | PASS |
| TC19 | 后导入商品再手动重新匹配 | `tests/unit/matching.test.ts` | PASS |
| TC20 | 重新匹配按多次不重复商品 | `tests/unit/matching.test.ts` | PASS |
| TC21 | 同一订单多个 Tracking 命中仍只加入一次 | `tests/unit/matching.test.ts` | PASS |
| TC22 | 同一订单可进入另一个海运批次 | `tests/unit/matching.test.ts` | PASS |
| TC23 | 点货数量未改，只输入编号即可确认 | `tests/integration/db.test.ts` | PASS |
| TC24 | 点货数量改变，必须选择本钱方式 | `tests/integration/db.test.ts` | PASS |
| TC25 | 商品编号自动预填下一个 | `tests/unit/product-code.test.ts` | PASS |
| TC26 | 商品编号手动跳到 12000 后继续 12001 | `tests/unit/product-code.test.ts` | PASS |
| TC27 | 商品编号保留 00123 宽度 | `tests/unit/product-code.test.ts` | PASS |
| TC28 | 同批重复编号被阻止 | `tests/unit/product-code.test.ts`, `tests/unit/export.test.ts` | PASS |
| TC29 | 不同批次可以重复编号 | `tests/unit/product-code.test.ts` | PASS |
| TC30 | 保存 Draft 不进入 Export | `tests/unit/export.test.ts` | PASS |
| TC31 | Confirmed + 有编号进入 Export | `tests/unit/export.test.ts` | PASS |
| TC32 | 批次中其他未确认商品不阻止 Export | `tests/unit/export.test.ts` | PASS |
| TC33 | 缺图不阻止 Excel Export | `tests/unit/export.test.ts` | PASS |
| TC34 | 同批重复编号阻止 Export | `tests/unit/export.test.ts` | PASS |
| TC35 | Excel 栏位顺序正确 | `tests/unit/export.test.ts` | PASS |
| TC36 | 产品名字格式正确 | `tests/unit/export.test.ts` | PASS |
| TC37 | 规格格式正确 | `tests/unit/export.test.ts` | PASS |
| TC38 | 图片命名为编号.jpg | `tests/unit/export.test.ts` | PASS |
| TC39 | PDF 下载名称使用日期、订单数、RMB 金额 | `tests/unit/pdf-download-name.test.ts` | PASS |
| TC40 | PDF 跨日期使用日期范围 | `tests/unit/pdf-download-name.test.ts` | PASS |
| TC41 | 图片满 3 个月自动删除 | `tests/unit/image-cleanup.test.ts` | PASS |
| TC42 | 图片未满 3 个月不删除 | `tests/unit/image-cleanup.test.ts` | PASS |
| TC43 | PDF 永不随图片清理删除 | `tests/unit/image-cleanup.test.ts` | PASS |
| TC44 | 拆分事务完整 | `tests/integration/db.test.ts` | PASS |
| TC45 | 配套事务完整 | `tests/integration/db.test.ts` | PASS |
| TC46 | 数据库每日备份 | `tests/integration/db.test.ts` | PASS |
| TC47 | Migration 失败回滚 | `tests/integration/db.test.ts` | PASS |
| TC48 | 第二实例不会重复启动 | `tests/integration/db.test.ts` | PASS |

## Commands

```bash
npm run test              # 56 unit tests
npm run test:integration  # 12 integration tests
npm run test:e2e          # 10 smoke tests (requires build + server)
npm run verify            # lint + typecheck + tests + build
```

## Fixtures

| Fixture | Status |
|---------|--------|
| `fixtures/60984616明细 (1).xlsx` | REAL_FIXTURE_PENDING — synthetic Excel used in unit tests |
| `fixtures/live_operational_export_*.xlsx` | REAL_FIXTURE_PENDING — export format validated via code tests |
| PDF sample text | `SAMPLE_ORDER_PDF_TEXT_5119943040534006438` in `lib/pdf-parser-core.ts` |
