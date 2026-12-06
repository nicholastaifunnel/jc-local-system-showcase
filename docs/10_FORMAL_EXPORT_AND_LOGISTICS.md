# 10 — Formal Export 与物流

## Formal Export（已实现）

- UI：`/export`
- 核心：`lib/export.ts`
- API：`preview` / `run` / `download` / `open-folder`

### 纳入条件（代码层）

- 点货已确认且有商品编号
- 商品满足 active shape
- 未手动隐藏（`manual_hidden`）
- `restock_status` 为合适值（如 `none`；以 `export.ts` 为准）

### 产出

- 目录：`data/exports/<shipment_no>/<timestamp>/`
- Live 列概念：产品名字 / 数量 / 本钱价 / 卖价 / 规格
- 名字使用直播显示名合成
- 图片 ZIP：`images/<完整商品编号>.ext`
- 售价可空（预览统计缺失数）

图片优化策略见 `docs/FORMAL_EXPORT_IMAGE_OPTIMIZATION.md`。

## 订单商品 Excel

- API：`/api/export/order-products/orders`、`/excel`
- 支持按订单分组、tracking 行等（见相关报告与 `order-product-excel.ts`）

## 海运与 Tracking

1. `/shipments` 导入 Excel（`shipment-parser.ts`）
2. `matching.ts` 用规范化 tracking / 物流号 / 订单号关联商品
3. 未匹配可查看 unmatched APIs
4. Workflow status（migration 005）
5. 手动整单拉取（migration 010）— 受控，勿滥用

### Tracking 规范化

- NFKC、trim、空白折叠、ASCII 大写（`lib/tracking.ts`）
- 订单号始终字符串

## PDF 资料库

- `/pdf-library`：浏览/下载已存 PDF（相对路径解析，防目录穿越）

## 与 Sheets / Hotsnet 关系

```
点货确认 → Formal Export → (可选) Hotsnet 上传
                ↘ (可选) Google Sheets 同步 / 近 7 天上传
```

近 7 天 Sheets 上传基于订单时间与成功 PDF 资格，不一定等于「刚做完 Formal Export」。

## 危险边界

- `export/run` 写本地导出目录（普通业务）
- Sheets sync/upload：管理员 + 生产表风险
- 手动整单拉取：改变 shipment 关联，需理解后果
