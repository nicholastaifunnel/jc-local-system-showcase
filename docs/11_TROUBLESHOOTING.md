# 11 — 故障排查

## 先查清单

1. 主系统是否在 `http://localhost:3847/api/health`
2. `data\logs\server.log` 与 `data\logs\app-*.log`
3. Collector 是否在 `:3858`；管理页错误码
4. `data\1688-order-collector\logs\`、`failures\`
5. 磁盘空间；项目是否在云同步目录

## 主系统起不来

| 现象 | 处理 |
|------|------|
| 端口占用 | `stop-jc-local.bat`；或查占用 3847 的进程 |
| 陈旧 lock | 确认无 node 后删 `.jc-local.lock` / `.jc-local.pid`（管理员） |
| 依赖坏 | 重跑 `install.bat` |
| DB 损坏 | Settings 完整性检查；从 `data/backups/db/` 恢复（危险） |

## 导入失败

| 现象 | 处理 |
|------|------|
| parse_failed | 查 PDF 文本/结构；勿放宽门禁 |
| 图片未映射 | 检查 `1.ext` 序号与商品数 |
| 已导入跳过 | 正常；见完成态规则 |
| PARTIAL | 走 repair，勿二次普通导入 |
| 并发冲突 | 等待其他导入结束 |

## Collector

| 错误码/现象 | 处理 |
|-------------|------|
| LOGIN_EXPIRED | 人工重登 |
| CAPTCHA_REQUIRED | 人工处理验证码 |
| PDF_PRODUCT_COUNT_MISMATCH | Review → 允许的 PDF 重试 |
| IMAGE_* | 查网络/格式；勿关校验 |
| 旧 build 占端口 | 关旧进程再启 |
| 打不开文件夹 | 查系统订单/staging/failures 路径 |

## Google Sheets

| 现象 | 处理 |
|------|------|
| 未连接 | 检查 SA/OAuth 与 test-connection |
| permission_denied / viewer_only | 表权限改为可写 |
| 订单被 skip | Sheet 已有该订单号 |
| UPLOAD_ALREADY_RUNNING | 等当前任务结束 |
| post-verify failed | 勿盲目重放；先对账 |

## Hotsnet

| 现象 | 处理 |
|------|------|
| Preflight 失败 | 修图片命名/Export 产物 |
| 搜索 0/多/不精确 | 商品编号与站点数据 |
| 登录态丢 | Dry Run 重新人工登录 |
| 中途停止 | Stop 后 Resume；SUCCESS 默认跳过 |

## 恢复原则

1. 先停写操作
2. 备份当前 DB
3. 查完整性
4. 用最小修复（repair/单单重试），避免 Reset
5. Reset / 归零仅用户明确授权

更多操作步骤见 [`03_DAILY_OPERATIONS_RUNBOOK.md`](./03_DAILY_OPERATIONS_RUNBOOK.md)。
