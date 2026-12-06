# 06 — 1688 Order Collector 指南

独立工具路径：`tools/1688-order-collector/`。
更细的中文说明：`tools/1688-order-collector/README.zh-CN.md`。

## 角色

- 扫描 1688 买家订单列表（近 7 天 + 历史待追踪例外）
- 下载详情快照、商品图、打印页 PDF
- 校验后发布 `系统订单 N` 文件夹
- **不**自动导入 JC；**不**下单/付款；**不**绕过验证码

## 端口与启动

| 项 | 值 |
|----|-----|
| 端口 | `3858`（`1688_COLLECTOR_PORT`） |
| URL | `http://localhost:3858` |
| 启动 | `start-1688-collector.bat` |
| 安装 | `install.bat` |
| 时区 | `Asia/Kuala_Lumpur` |
| scanDays | 7 |

## 数据位置

| 项 | 默认路径 |
|----|----------|
| 数据根 | `C:\jc-local-system\data\1688-order-collector\` |
| DB | `...\collector.db` |
| Profile | `...\profile\` |
| 编号索引 | `...\1688-order-collector\.jc-system-order-index.json` |
| 系统订单根 | `C:\Users\HP\Desktop\JC SYSTEM 订单\系统订单\` |
| JC DB 引用 | `C:\jc-local-system\data\jc-local.db`（配置项，非自动导入） |

## 扫描与处理顺序（冻结）

1. **扫描**：网站视觉顺序最新 → 最旧；每页优先 100 条。
2. **队列**：冻结候选后，按下单时间 **最旧 → 最新** 处理。
3. **主表显示**：可为最新优先，**不等于**处理顺序。

## 可收集状态

自动收集侧关注已发货/待收货、交易成功、待评价等（代码：`READY_TO_COLLECT`、`COMPLETED`、`WAITING_REVIEW` 等归一化状态）。
待付款等只记录，不逐笔打开（见 README）。

## 跳过 / 已处理

排除原因包括：`COLLECTED_COMPLETE`、`LEGACY_IMPORTED`、`SYSTEM_ORDER_ALLOCATED`、`SUCCESSFUL_MANIFEST`、`VERIFIED_STAGING`、`MANUALLY_IGNORED`、`STATUS_NOT_ELIGIBLE` 等。
（代码中未必有字面量 `SUCCESS`；成功完成用上述状态表达。）

## 系统订单编号

- 文件夹名：`系统订单 {N}`，N≥1，无补零。
- 永久递增；失败不占号；同订单复用；普通 reset 不归零。
- 内容：`{订单号}.pdf` + `1.ext`…`N.ext`（JPG/PNG/WebP）。

## 打印 PDF 与严格比较

- 仅白名单打印 URL；危险点击拦截。
- 打印商品与详情做唯一匹配；无法唯一对应则阻断。
- 可导出脱敏 print diagnostics（只读诊断）。

## Review / Retry

全局「只重试失败」只选择 `FAILED`，并排除结构未知等需要人工检查的错误；它不包含全部 `REVIEW_REQUIRED`，空队列运行完成不代表这些订单已恢复。

对于人工已确认真实主图的 `SNAPSHOT_PAGE_STRUCTURE_UNKNOWN` 订单，若图片未齐、PDF/Manifest 已有、未完成/忽略/处理且未分配编号，可在该订单「查看」中点击「仅恢复此订单的缺失图片」，确认后进行单笔恢复。已有图片和 PDF 会校验复用；再次失败后停止，由操作员保留证据，不连续重试。此入口不改变全局自动重试筛选或图片有效性检查。

仅 `REVIEW_REQUIRED` 且图片完整等条件满足时，按错误码暴露：

| 场景 | 动作类型（概念） |
|------|------------------|
| 打印结构未知 / PDF 商品数不匹配 | PDF_AND_PUBLISH |
| Manifest 失败 | MANIFEST_AND_PUBLISH |
| 发布失败 | PUBLISH_ONLY |

## Watchdog / 超时

各阶段 `withPhaseTimeout`（列表/详情/快照约 30s，图片下载约 45s，可 env 覆盖）。超时记阶段错误码，单笔失败可继续下一笔；登录/验证码则安全暂停。

## 状态颜色（UI）

- 收集完成：绿；需检查：黄；失败：红；扫描/收集中：蓝；暂停：橙等。
- 1688 原始状态另有色调映射（收货绿、物流琥珀、关闭红等）。

## IMPORT_COMPLETED 与主系统关系

Collector 发布文件夹后，用户在 JC `/import` 导入。
主系统用订单级 `IMPORT_COMPLETED` 防止二次导入——与 Collector 的 `COLLECTED_COMPLETE` 是不同层概念，不要混淆。

## 重启恢复

- 中断后可「继续」读取原 queue，不因网页变化重排。
- 当前 run 建立后新订单不插队。
- Profile 复用登录；Session 失效需人工重登。

## Reset（危险 / 禁止 AI 自行执行）

- `reset-collector-data.bat`：清运营数据，保留编号与 profile（以脚本为准）。
- `reset-collector-to-zero.bat`：归零，需确认短语。

## 测试

```powershell
cd tools\1688-order-collector
npm run typecheck
npm test
npm run test:integration
# e2e 按 package scripts；勿对正式 profile 乱测
```

## 错误码（节选）

`PRINT_PAGE_STRUCTURE_UNKNOWN`、`PDF_PRODUCT_COUNT_MISMATCH`、`IMAGE_*`、`LOGIN_EXPIRED`、`CAPTCHA_REQUIRED`、`ACCOUNT_SWITCH_BLOCKED`、`SYSTEM_ORDER_ALLOCATION_CONFLICT`、`ORDER_RETRY_NOT_ALLOWED`、`INTERRUPTED_BY_SHUTDOWN` 等（见 `src/ui.ts` ERROR_LABELS）。
