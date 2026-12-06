# IMAGE IMPORT FAILURE REPORT

**Date:** 2026-07-09  
**Project:** `C:\JC-Local-System`  
**Backup:** `C:\JC-Local-System\data-backup-20260709-201845`

## 用户看到的现象

- 商品导入成功，商品池出现新商品
- 最新批次（`订单 - Copy (8)`）5 件商品全部显示「缺图」
- 用户确认导入文件夹内实际有 5 张商品图片

## 实际图片文件名类型（真实文件夹盘点）

**父文件夹：** `C:\Users\HP\Desktop\JC SYSTEM 订单\订单`

**子文件夹 `订单 - Copy (8)`：**

| 类型 | 文件名 |
|------|--------|
| PDF | `订单详情预览.pdf` |
| 图片 ×5 | `O1CN010mn3pp1ssX2TVsIcv_!!6000000005822-0-cib.jpg` |
| | `O1CN01A3TdNZ1gWkoeUGTLw_!!6000000004150-0-cib.jpg` |
| | `O1CN01hme0o71P94sCSr4hD_!!6000000001797-0-cib.jpg` |
| | `O1CN01k2jFGw1Zt0koMNq1u_!!6000000003251-0-cib.jpg` |
| | `O1CN01OMkvgt1eJoN2zPa0x_!!6000000003851-0-cib.jpg` |

- 图片扩展名：`.jpg`（非数字命名，1688 O1CN 风格）
- 无 `1.jpg` / `2.jpg` 等数字序号图
- PDF 解析商品数：**5 件**

## 正式数据库盘点（修复前）

| 指标 | 数量 |
|------|------|
| products | 14 |
| product_images | 9 |
| 有图商品 | 9 |
| 缺图商品 | 5（全部来自 document_id=6 / 订单 - Copy (8)） |
| data/files/images 文件 | 9（`1.jpg` … `9.jpg`，来自早期数字命名批次） |

**根因：**

1. 旧版 `mapImages()` **仅支持数字文件名**（`1.jpg`、`2.png` 等），O1CN 文件名被完全忽略
2. 重复 PDF 导入时直接返回 `duplicatePdf`，**不尝试补缺失图片**
3. `订单 - Copy (8)` 为 **5 商品 + 5 张非数字图片**，按业务规则禁止自动猜测配对

## 修复内容

### 映射规则（修复后）

| 规则 | 行为 |
|------|------|
| 规则1 | 数字图精确映射：`1.jpg` → 商品1，缺号不补位 |
| 规则2 | **新增**：单商品 + 单张非数字图 → 自动映射（如 O1CN） |
| 规则3 | 多商品 + 多张非数字图 → 不猜测，报告警告，保存候选图 |
| 规则4 | 数字图优先，非数字图不覆盖已有数字图 |
| 规则5 | 单商品 + 多张非数字图 → 不自动选，提示人工处理 |

### 代码改动

- `lib/import-service.ts`：`planImageMapping()`、重复 PDF 缺图补映射、候选图保存至 `data/files/image-candidates/{documentId}/`
- `app/import/page.tsx`：导入报告显示数字图/单商品图/缺图/未映射/多图候选统计

### 重复 PDF 补图

- 订单与商品不重复建立
- 仅对**当前无图**商品尝试安全映射
- 不覆盖已有人工/已有图片

## 正式补图重测（修复后）

使用真实文件夹 `订单 - Copy (8)` 重新导入（duplicatePdf）：

| 指标 | 修复前 | 修复后 |
|------|--------|--------|
| products | 14 | 14 |
| product_images | 9 | 9 |
| 有图商品 | 9 | 9 |
| 缺图商品 | 5 | 5 |
| 未映射非数字图片 | 5（未保存） | 5（已保存至 `image-candidates/6/`） |

**导入报告：**

- 成功映射数字图片：0
- 成功映射单商品非数字图片：0
- 缺图商品：5
- 未映射非数字图片：5
- 警告：`发现 5 张非数字图片，无法安全匹配 5 个商品`

> `订单 - Copy (8)` 属于规则3场景，系统**故意不乱配**。需人工将图片重命名为 `1.jpg`…`5.jpg` 后重新导入，或在详情中手动上传主图。

其余早期批次（Copy 1/2/4/5/7）已用数字图成功映射，本次父文件夹中未包含这些子目录，未重测。

## Regression Tests

新增/更新：

- `tests/unit/import.test.ts` — 数字图、O1CN 单商品、多图候选、混合场景、大写扩展名、webkit 路径
- `tests/integration/import-image-backfill.test.ts` — 重复 PDF 补图、不覆盖已有图
- `tests/integration/import-api.test.ts` — 原有回滚测试保留

## 验证命令

| 命令 | 结果 |
|------|------|
| `npm run lint` | PASS |
| `npm run typecheck` | PASS |
| `npm run test` | PASS（95/95） |
| `npm run test:integration` | PASS（24/24） |
| `npm run test:e2e` | PASS（14/14） |
| `npm run build` | PASS |
| `npm run verify` | PASS |

## Git

- **Commit：** `6aae32c`
- **Push：** 未 push（无 remote）

## 最终结论

**PRODUCTION IMAGE IMPORT PARTIAL**

- 根因已修复：单商品 O1CN 图、重复 PDF 补图、导入统计均已实现
- `订单 - Copy (8)` 因 5 商品 + 5 张 O1CN 图无法安全自动配对，仍缺图（符合规则）
- 5 张候选图已保存，可供后续人工处理
- **建议用户操作：** 将 5 张图重命名为 `1.jpg` … `5.jpg` 后，在 `/import` 重新选择同一父文件夹导入，即可自动补图
