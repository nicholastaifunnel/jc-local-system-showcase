# Google Sheets 产品资料同步 — 实施报告

## 版本

| 项 | 值 |
|----|----|
| 开始 HEAD | `37fbf1f` (`fix: prevent duplicate Hotsnet job starts`) |
| 完成 HEAD | `ebad36d` (`feat: add Google Sheets product data sync`) |
| Commit message | `feat: add Google Sheets product data sync` |
| Push | **未 push** |

## 只读审计证据

- 产品资料 Excel 调用链：`app/export/page.tsx` → `POST /api/export/order-products/excel` → `lib/order-product-excel.ts`（ExcelJS）
- Tracking 来源：`product_source_logistics` + `order_identifiers`（tracking_no / logistics_order_no）
- 卖价字段：`products.selling_price_myr`（既有列；无 Migration）
- Formal Export / Hotsnet 代码未改

## 实现摘要

### 产品资料 Excel

- 列扩展为 A:G，新增 **卖价/件（RM）**
- NULL → 真正空 cell；0 → 数字 0；正数 → 数字
- G 列格式与 F 一致（`"RM" 0.00`）
- 其余 Tracking / 边框 / 冻结 / 无 merge 规则保持

### Canonical builder

- `lib/product-data/canonical.ts`：Excel 与 Google Sheets 共用行生成与 payload hash

### Google Sheets

- OAuth 2.0（offline）+ 本机 token 目录
- Fake adapter 用于全部自动测试
- 预览：NEW / SKIPPED_EXISTING / CHANGED_REVIEW_REQUIRED
- 隐藏 `_JC_SYNC_LOG` + 可见 `JC产品资料`
- 日期排序、同日 sequence、日期间一行空白
- requestKey 幂等；WRITE_UNVERIFIED 不自动重试

## 测试结果

| Gate | 结果 |
|------|------|
| Unit (`npm run test`) | PASS — 272 tests |
| Integration (`npm run test:integration`) | PASS — 188 tests |
| Playwright product-excel + google-sheets | PASS — 2 tests |
| lint | PASS — 0 errors |
| typecheck | PASS |
| build | PASS |
| `git diff --check` | PASS（无 whitespace error） |

## 证据级别

**CODE AND TESTS REVIEWED — VERIFIED**

同时明确：

- REAL GOOGLE OAUTH NOT EXECUTED
- REAL GOOGLE SHEETS WRITE NOT EXECUTED
- PRODUCTION DB UNCHANGED
- HOTSNET FLOW UNCHANGED
- FORMAL EXPORT FLOW UNCHANGED
- NOT PUSHED
- READY_FOR_GOOGLE_SETUP

## 下一步（用户一次性设置）

1. 登录自己的 Google 账号  
2. 建立或选择 Google Cloud Project  
3. 开启 Google Sheets API  
4. 创建 OAuth Web Application credentials  
5. Authorized redirect URI：`http://localhost:3847/api/google-sheets/oauth/callback`  
6. 设置环境变量：`GOOGLE_SHEETS_CLIENT_ID` / `GOOGLE_SHEETS_CLIENT_SECRET` /（可选）`GOOGLE_SHEETS_REDIRECT_URI`  
7. 重启本地系统（正式端口 3847）  
8. 打开 `/export?mode=product-excel` →「连接 Google」  
9. 在 Google 官方页面授权  
10. 粘贴目标 Google Sheets link 并保存  
11. 先用少量测试订单做真实写入验证  

本任务不执行上述真实步骤。
