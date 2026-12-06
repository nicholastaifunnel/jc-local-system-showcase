# JC Local System — 正式环境商品导入失败报告

## 测试时间

2026-07-09 16:24–16:30 (UTC+8)

## 用户看到的错误

```
SyntaxError: Unexpected end of JSON input
```

5 个子文件夹（`订单 - Copy (1)` 至 `(7)`）在 `http://localhost:3847/import` 全部显示失败，商品池为空。

## 真正 HTTP 状态

- 浏览器 `fetch` 收到 **空响应体**（Next.js 未捕获异常导致连接中断）
- 前端无条件 `response.json()` 解析空字符串 → `Unexpected end of JSON input`

## 真正后台异常

`data/logs/server.log` 记录：

```
ENOENT: no such file or directory, open
'C:\jc-local-system\data\files\pdfs\b4bfc3400206080d_订单1\订单 - Copy (2)\订单详情预览.pdf'
```

同类错误 5 次，对应 5 个子文件夹。

## 根本原因

1. **浏览器文件夹上传**时，`File.name` 含 `webkitRelativePath`（如 `订单1/订单 - Copy (2)/订单详情预览.pdf`）
2. `import-service.ts` 直接将 `pdfFilename` 拼入存储路径：
   `files/pdfs/{hash}_{pdfFilename}`
3. `fs.writeFileSync` 不会自动创建中间目录 → **ENOENT**
4. API route **无 try/catch** → Next.js 返回空响应
5. 前端 **无安全 JSON 解析** → 用户只看到 SyntaxError

## 为什么隔离测试 PASS 但正式 3847 失败

| 差异 | 隔离测试 (3849) | 正式 UI (3847) |
|------|-----------------|----------------|
| 上传方式 | 脚本 `FormData` 仅传 basename | 浏览器 `webkitdirectory` 传完整相对路径 |
| `pdfFilename` | `订单详情预览.pdf` | `订单1/订单 - Copy (2)/订单详情预览.pdf` |
| 结果 | 写入扁平路径成功 | 嵌套路径 ENOENT |

数据库、端口、migration 均正常；问题在 **文件名含路径** + **错误未返回 JSON**。

## 正式 data 目录检查

| 检查项 | 结果 |
|--------|------|
| `data/` 及子目录 | 存在且可写 |
| `jc-local.db` | 可打开，integrity_check OK |
| foreign_keys | 开启 |
| migrations | `001_initial.sql` 已应用 |
| 指向测试目录 | 否（无 `JC_LOCAL_DATA_ROOT`） |

**修复前备份：** `data-backup-before-import-fix-20260709-162439`

## 半完成资料检查（修复前）

| 表 | 记录数 |
|----|-------:|
| source_documents | 0 |
| orders | 0 |
| products | 0 |
| product_images | 0 |

失败发生在文件写入阶段，**事务未提交**，无半完成数据库记录，无孤立 PDF。

## 修复内容

1. **`safeUploadBasename()`** — 存储 PDF/图片时只保留 basename
2. **`buildStoredPdfPath()`** — 扁平化 PDF 存储路径
3. **事务失败文件清理** — `removeCreatedFiles()` 回滚刚复制的文件
4. **API try/catch** — 始终返回 `{ success: false, error, details }` JSON
5. **`parseJsonResponse()`** — 前端空响应/非 JSON 显示中文友好错误

## Regression Tests

| 测试 | 文件 |
|------|------|
| basename 剥离 webkit 路径 | `tests/unit/import-filename.test.ts` |
| 空/非 JSON 响应中文错误 | `tests/unit/fetch-json-client.test.ts` |
| 路径文件名导入成功 | `tests/integration/import-api.test.ts` |
| API 异常仍返回 JSON | `tests/integration/import-api.test.ts` |
| 重复导入不增加 | `tests/integration/import-api.test.ts` |
| DB 失败清理文件 | `tests/integration/import-api.test.ts` |

## 正式 UI 重测结果（localhost:3847）

| 指标 | 结果 |
|------|------|
| 5 个子文件夹 | 全部 200 + JSON success |
| 商品池 | **9 件** |
| 短名优化页待处理 | **9 件** |
| PDF 资料库 | **5 份** |
| `订单 - Copy (2)` 订单号 | `5118******6438` ✅ |
| 重复导入 | 5/5 duplicatePdf，商品仍为 9 |

## 验证命令

| 命令 | 结果 |
|------|------|
| npm run lint | PASS |
| npm run typecheck | PASS |
| npm run test | PASS（72） |
| npm run test:integration | PASS（16） |
| npm run test:e2e | PASS（10） |
| npm run build | PASS |
| npm run verify | PASS |

## Git

- **Commit：** （提交后更新）
- **Push：** 未 push（无 remote）

## 最终结论

**PRODUCTION LOCAL IMPORT PASS**
