# 09 — Hotsnet 图片上传指南

## 架构

- UI：`/hotsnet-upload` + `HotsnetUploadClient.tsx`
- 编排：`lib/hotsnet-uploader/*` → 调用 `tools/hotsnet-image-uploader/`（**无独立 HTTP 端口**）
- 运行时：`runtime/hotsnet-image-uploader/`（gitignore）

## 前置

1. 已完成 Formal Export，且 artifact 完整（Excel + `images/<商品编号>.ext`）
2. 用户已在 Hotsnet 侧导入同一份 `Live_Import.xlsx`（人工确认）
3. Playwright Chromium 已安装（`install.bat`）

## 严格匹配（冻结）

- 图片文件名（无扩展名）必须等于完整商品编号（大小写不敏感）
- Hotsnet 搜索必须唯一精确命中一行
- 错误例：`SEARCH_RESULT_ZERO`、`SEARCH_RESULT_AMBIGUOUS`、`SEARCH_RESULT_NOT_EXACT`

## 标准审核并上传流程

1. 选择 Formal Export run
2. Prepare 队列
3. Preflight 全通过
4. 系统默认选中所有安全 READY 商品（最多 200 件），可取消部分选择；历史 SUCCESS、SAVED_UNVERIFIED 或已尝试保存但未确认成功的商品不可选择
5. 勾选“我确认已将同一份 Live_Import.xlsx 导入直播系统”，点击一次“开始审核并上传（N 件）”
6. 如需登录，在同一个任务的浏览器中人工登录 Hotsnet（系统不存密码）
7. 系统逐件精确查找商品、核对编辑页编号与主图入口，核对通过后立即上传、只保存一次并验证，再处理下一件

标准流程不需要先运行整批 Dry Run，也不需要输入 `UPLOAD` 或第二次弹窗确认。按钮本身是用户的明确写入授权；前端仅在点击时向新 API 内部发送 `confirmUpload='UPLOAD'`。找不到、多个匹配或编号不一致时跳过该商品，不保存。旧 Dry Run 和旧任务仍可在高级诊断/历史入口查看与恢复。

## 批次与 Large Job

- 单次上传子批上限常见为 **10**
- Large job 父任务：最多 **200 件** / 最多 **20 个子批次**，**严格串行**
- 每个子批次仍最多 **10 件**；200 是父任务编排容量，不是单批上传容量
- 新任务启动 API：`POST /api/hotsnet-uploader/large-jobs/review-upload/start`
- 文档：`docs/HOTSNET_LARGE_UPLOAD_JOB.md`

## Stop / Resume / Retry

| 动作 | API 概念 |
|------|----------|
| Stop | `runs/[id]/stop`、large-jobs stop |
| Resume | `resume`（默认跳过已 SUCCESS） |
| Retry failed | `retry-failed` / `retry-safe-failed` |
| Verify | `verify-existing` |

不确认成功时禁止盲目重做（F13）。

## 不会做的事

- 不创建 Formal Export
- 不保存 Hotsnet 登录资料
- 不直接调用未授权第三方内部保存接口（走浏览器自动化）

## 测试

```powershell
cd tools\hotsnet-image-uploader
npm test
```

JC 侧 e2e 使用 `tests/fixtures/fake-hotsnet-*.mjs`。
**禁止**测试连接真实 Hotsnet（除非用户明确授权）。
