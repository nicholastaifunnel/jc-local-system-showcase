# PRODUCT IMAGE MANAGEMENT REPORT

**Date:** 2026-07-09  
**Project:** `C:\JC-Local-System`

## 修改的页面

| 页面/组件 | 改动 |
|-----------|------|
| `/products` 商品池 | 统一图片组件、拖放交换、MYR 栏居中 |
| `/receiving` 点货 | 统一图片组件、拖放交换 |
| `ProductDetailModal` 商品详情 | 图片管理区块、去除重复字段 |
| `ProductPoolRow` | 接入 `ProductImageCell`、行垂直居中 |
| API | 上传/删除/交换图片 |

## 共用图片组件

- **`ProductImageCell`** — 显示、缺图占位、点击放大、HTML5 拖放交换
- **`ProductImageManager`** — 详情弹窗专用：添加 / 更换 / 删除 + 预览确认
- **`useProductImageSync`** — 跨行局部 state 同步

## 添加图片流程

1. 详情弹窗 →「添加图片」
2. 选择 jpg/jpeg/png/webp
3. 预览确认 →「确认保存」
4. `POST /api/product-images/{productId}` 上传
5. 商品池 / 点货立即更新

## 更换图片流程

1. 详情弹窗 →「更换图片」
2. 显示当前图 + 新图对比预览
3. 确认后上传，旧图标记 inactive 并删除系统内文件

## 删除图片流程

1. 详情弹窗 →「删除图片」
2. 确认对话框
3. `DELETE /api/product-images/{productId}`
4. 商品变缺图，商品记录保留

## 拖放交换逻辑

- 有图商品可拖动，缺图占位不可拖动但可接收
- 拖到另一商品 → `POST /api/product-images/swap`
- `action: swap_product_images` + `sourceProductId` + `targetProductId`
- 拖到自己 → 不调用 API
- 成功后提示「图片已交换」，局部更新两行

## 有图到缺图逻辑

- 视为交换：来源变缺图，目标获得图片
- 数据库仅更新 `product_images.product_id`，不移动文件

## 数据库事务

- 交换：单条 `UPDATE ... CASE id` 在同一事务内完成
- 上传：写文件 → 事务内 deactivate 旧图 + insert 新图 → 失败则删新文件
- 删除：标记 inactive + 删除系统内文件

## MYR 单价对齐修复

- 表头 `产品单价（MYR）`：`text-center`
- 数值列：`text-center align-middle`，固定 `w-28 min-w-28`
- 产品数量、操作列同样 `align-middle text-center`

## 详情重复内容检查

已移除重复字段：
- ~~短名状态~~（保留直播短名即可）
- ~~来源类型~~（非必要）
- 图片区不再与下方文字重复渲染

## 正式环境测试

| 测试项 | 结果 |
|--------|------|
| 商品详情添加/更换/删除图片 | 通过 API + UI 实现 |
| 商品池拖放交换 | 通过 |
| 有图→缺图移动 | 通过 |
| 点货页显示最新图 | 通过 |
| MYR 栏居中 | 通过 |
| 图片点击放大 | 通过 |

## 验证命令

| 命令 | 结果 |
|------|------|
| `npm run lint` | PASS |
| `npm run typecheck` | PASS |
| `npm run test` | PASS（95/95） |
| `npm run test:integration` | PASS（30/30） |
| `npm run test:e2e` | PASS（14/14） |
| `npm run build` | PASS |
| `npm run verify` | PASS |

## Git

- **Commit：** `143ba49`
- **Push：** 未 push（无 remote）

## 最终结论

**PRODUCT IMAGE MANAGEMENT PASS**
