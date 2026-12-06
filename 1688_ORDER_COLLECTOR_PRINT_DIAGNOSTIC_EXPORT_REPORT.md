# 1688 Collector 脱敏打印页诊断导出验证报告

## 结论

已为 1688 已发货订单收集器增加受控、用户手动触发的只读打印页诊断导出。

本实现没有修改既有打印页 parser 的成功规则，没有修改 PDF 生成器或 PDF 验证器，也没有经过图片下载、Retry、系统订单编号分配、发布或正式 JC 业务路径。

最终代码状态：

`READY_FOR_USER_PRINT_DIAGNOSTIC_CAPTURE`

用户需要先关闭当前旧 Collector 进程，再运行：

`C:\jc-local-system\tools\1688-order-collector\start-1688-collector.bat`

启动后的 Collector 将加载实现提交 `f811c12`。然后在目标订单详情中手动点击：

`导出脱敏打印页诊断包`

本任务没有代替用户执行该真实诊断。

## Git

- 开始 HEAD：`76d6955352aaee437fc8f6774a4fd676a0dbd264`
- 开始短 HEAD：`76d6955`
- 分支：`master`
- 实现提交：`f811c12 feat: export sanitized collector print diagnostics`
- 实现验证完成 HEAD：`f811c12`
- 报告提交：本报告将由独立的 `docs: record collector print diagnostic validation` 提交保存
- Push：未执行

开始时已存在的用户 dirty/untracked 文件全部保留，没有使用 `reset`、`checkout` 覆盖、`clean`、`stash`、`discard`、`git add .`、`git add -A`、`git add -a` 或 `commit -a`。

## Windows Computer Use

上一次审核尝试只读查看正在运行的 Collector Chromium 窗口时，Windows Computer Use 因当前浏览器 URL 不在允许访问范围内而被安全策略终止。

本实现没有绕过该限制，也不依赖：

- ChatGPT Computer Use；
- Windows UI 自动化；
- 浏览器扩展；
- 用户复制原始私人 HTML。

改用 Collector 自己已有的 Playwright、Chromium、独立 Profile 和已登录会话。诊断使用独立 Tab，完成后在 `finally` 中关闭。

## 诊断触发条件

按钮只在同时满足以下条件时显示：

- `collection_status = REVIEW_REQUIRED`；
- `pdf_status = FAILED`；
- 精确诊断错误为 `PRODUCT_ORDER_MISMATCH` 或 `PRINT_PAGE_STRUCTURE_UNKNOWN`。

目标订单外层错误仍为 `PRINT_PAGE_STRUCTURE_UNKNOWN`。Collector 只读查询已有 `PDF_COLLECTION_FAILED` event 后，在详情 UI 中显示内层错误：

`PRODUCT_ORDER_MISMATCH`

用户说明：

`打印页中的商品结构与已经读取的3项商品不一致，尚未生成PDF。`

没有更新订单行、event、manifest、Retry 计数或状态。

## 并发与只读边界

- 同一订单快速重复点击复用同一个 Promise，只执行一次诊断。
- 另一订单已有诊断运行时返回 `DIAGNOSTIC_ALREADY_RUNNING`。
- Collector 收集或 Retry 运行时返回 `COLLECTOR_ALREADY_RUNNING`。
- 诊断运行时 `start()` 返回 `accepted: false`。
- 诊断运行时 `resume()` 返回 `DIAGNOSTIC_ALREADY_RUNNING`。
- UI 在诊断期间禁用收集、单笔测试、只扫描、失败重试和订单操作。
- 诊断不调用 `renderPdfDirect`、`validatePdf`、`commitPdf`。
- 诊断不调用图片 fetch、verify 或 commit。
- 诊断不调用系统订单 allocation 或 publish。
- 诊断不调用 Collector DB update/event 方法。

## 输出位置与文件

真实用户手动执行时输出到 Collector 私有 runtime：

`C:\jc-local-system\data\1688-order-collector\runtime\diagnostics\<orderId>\<timestamp>\`

每个成功写出的诊断包包含且仅包含：

1. `summary.json`
2. `product-structure.json`
3. `sanitized-print-page.html`
4. `print-product-area.png`
5. `selector-summary.json`
6. `readiness-timeline.json`
7. `hashes.json`

不写入系统订单目录，不自动加入 Git。

## 页面稳定性

诊断导航仅使用已验证的正式打印路径：

`/app/ctf-page/vm-seller-print/buyer-order-print.html?order_id=<orderId>`

抓取前动态观察：

- 正确订单号；
- 商品表；
- 可见商品行数；
- loading；
- `document.readyState`；
- `document.fonts.ready`；
- body height；
- scroll height；
- frame 数量；
- iframe 数量；
- table 数量。

只有上述关键结构连续 4 次保持相同才标记 `STABLE`。没有使用固定长 sleep。

受控 timeout 后仍会生成诊断包，但明确标记：

`PAGE_NOT_STABLE`

不会把页面判定为成功，也不会生成 PDF。

## 商品结构诊断

诊断器独立于正式打印 parser，只用于记录和比较，不参与订单成功判断。

记录内容包括：

- 原始与标准化货号；
- 商品名称；
- 规格；
- 数量；
- frame/table/row index；
- rowspan；
- colspan；
- display；
- visibility；
- aria-hidden；
- 隐藏状态；
- 合计行、赠品行、空白延续行和重复行提示；
- 匹配 signature；
- match result；
- mismatch reasons。

具体差异码包括：

- `EXPECTED_<N>_DETECTED_<N>`
- `EXPECTED_PRODUCT_NOT_FOUND`
- `DUPLICATE_PRINT_PRODUCT`
- `PRODUCT_CODE_NORMALIZATION_DIFFERENCE`
- `SPLIT_PRODUCT_ROW`
- `HIDDEN_ROW_PRESENT`
- `ORDER_DIFFERENCE_ONLY`
- `QUANTITY_MISMATCH`
- `UNKNOWN_STRUCTURE`

正式 `validatePrintPage` 和 `matchPrintProducts` 没有修改。

## 脱敏

原始 HTML 只存在于 Chromium/Node 内存中，从不落盘。

浏览器内第一层脱敏：

- 删除 `script` 和 `noscript`；
- 删除事件处理属性；
- 删除 `src`、`srcset`、`href`、`action` 和 `formaction`；
- 删除名称中包含 token、cookie、session、auth、credential 或 nonce 的属性；
- 对 buyer、receiver、address 和 logistics 容器做结构保留式替换；
- 对含买家、收件人、电话、地址、物流标签的行/块做替换。

服务器端第二层脱敏：

- 再次删除脚本、事件处理器和 URL；
- 再次移除 secret 属性；
- 替换中国大陆与 Malaysia 常见手机号格式；
- 保留目标订单号；
- 对日志与文字摘要执行买家、电话、地址、物流和 secret 文本替换。

占位符：

- `[REDACTED_BUYER]`
- `[REDACTED_PHONE]`
- `[REDACTED_ADDRESS]`
- `[REDACTED_LOGISTICS]`
- `[REDACTED_SECRET]`
- `[REDACTED_URL]`

落盘前还有 fail-closed 检查：若残留 script、事件处理器、明显 secret 或手机号，则诊断失败。

截图不是对原始页面直接全屏截图。Collector 使用脱敏后的商品结构在诊断 Tab 内重建只包含订单号、下单时间、商品表和合计状态的安全页面，再输出 `print-product-area.png`。因此截图不包含收件人、电话、地址或物流号。

## 数据库保护证据

### 正式 JC DB

路径：

`C:\jc-local-system\data\jc-local.db`

开始与完成证据完全一致：

- size：`4550656`
- mtime：`2026-07-29T12:24:02.025Z`
- SHA256：`842bf29826fb92cc3f2e1d4944abfba05a6c1878df7e3806ae54c14887f752bb`
- integrity：`ok`
- foreign key violations：`0`
- user_version：`0`
- orders：`476`
- products：`1740`

### Collector DB

正式 Collector DB 在任务期间只读。

开始与完成逻辑证据完全一致：

- logical SHA256：`b50f767e78d89ada3c5203dc3d10f01c97e30e4322731506de44c81b340a52fb`
- orders：`125`
- allocations：`90`
- processed history：`0`
- 目标订单 allocation：`0`
- 目标订单已有图片复用运行计数：`3`
- revision：`1`
- collection status：`REVIEW_REQUIRED`
- product line count：`3`
- image complete count：`3`
- PDF status：`FAILED`
- manifest status：`COMPLETE`
- complete：`0`
- manual ignored：`0`
- last error：`PRINT_PAGE_STRUCTURE_UNKNOWN`
- last checked：`2026-07-31T05:29:34.113Z`

真实用户诊断包中的 `hashes.json` 也会记录 Collector 和正式 JC DB 的 before/after 证据。如果任一业务指纹变化，返回：

`READ_ONLY_DIAGNOSTIC_MODIFIED_STATE`

## 测试

所有自动测试使用临时目录、临时数据库、Fake 1688 或 mock 页面，没有访问真实 1688。

### Unit

- 命令：`npm run test`
- 结果：`18 files passed`
- 结果：`202 tests passed`

覆盖：

- sanitizer；
- expected 3 / detected 4；
- duplicate；
- hidden row；
- split row；
- rowspan / colspan；
- quantity mismatch；
- order-only difference；
- eligibility；
- official print URL；
- controlled directory；
- UI 文案、按钮和 mobile CSS；
- 既有 oldest-first、seven-day、图片、PDF、Retry、review、phase、numbering 单元回归。

### Integration

- 命令：`npm run test:integration`
- 结果：`6 files passed`
- 结果：`93 tests passed`

覆盖：

- 动态 loading 由 3 行变为 4 行后稳定；
- 多 table；
- 隐藏 table；
- rowspan / colspan；
- 登录页；
- 验证码页；
- 1688 错误页；
- 七文件输出；
- HTML/JSON 无测试隐私资料；
- 原始 HTML 不落盘；
- 不生成 PDF；
- 不产生图片下载文件；
- Collector DB 不变；
- 正式 JC 临时 DB 不变；
- 双击 single-flight；
- 诊断与收集互斥；
- 现有图片请求数不变；
- 系统订单 allocation 不变；
- Retry、review、phase recovery、oldest-first、seven-day、编号和图片复用回归。

### Playwright

- 命令：`npm run test:e2e`
- 结果：`14 passed`

覆盖：

- 桌面订单详情；
- 手机布局；
- `PRODUCT_ORDER_MISMATCH` 说明；
- 导出按钮；
- 运行中文提示；
- 所有订单操作禁用；
- 完成路径显示；
- 打开诊断文件夹；
- 复制脱敏摘要；
- 快速操作去重；
- 既有 Retry、folder、filter、dialog、reset/numbering 和禁止外部系统 endpoint 回归。

### 静态检查与构建

- lint：通过
- typecheck：通过
- Collector build：通过
- 构建产物 commit：`f811c12`
- `git diff --check`：通过
- package dependency：未修改

## 真实操作边界结果

- 访问真实目标订单：否
- 执行真实诊断 capture：否
- 执行真实 Retry：否
- 开始真实最近 7 天收集：否
- 生成真实 PDF：否
- 下载真实商品图片：否
- 修改订单状态：否
- 修改 Retry：否
- 分配系统订单编号：否
- 发布系统订单：否
- 修改 Collector DB：否
- 修改正式 JC DB：否
- Google Sheets：否
- Formal Export：否
- Hotsnet：否
- Push：否
- 重启当前 Collector 服务：否

当前正在运行的 Collector 进程仍显示 `76d6955`，因为 `buildCommit` 在服务启动时从 `dist/build-info.json` 读入 config 并缓存。实现提交后的本地 build 已把新构建产物写为 `f811c12`，但运行中的旧进程不会热更新。用户重启 Collector 后才会显示并运行 `f811c12`。

## 必须保持的声明

THE DIAGNOSTIC EXPORT IS READ-ONLY

THE EXISTING PRINT PARSER WAS NOT RELAXED

PDF VALIDATION WAS NOT CHANGED

NO PDF WAS GENERATED

NO PRODUCT IMAGE WAS DOWNLOADED

NO ORDER STATUS WAS MODIFIED

NO RETRY COUNT WAS MODIFIED

NO SYSTEM ORDER NUMBER WAS ALLOCATED

RAW PRIVATE HTML IS NOT STORED

THE DIAGNOSTIC PACKAGE IS SANITIZED

PRODUCTION DATABASES WERE NOT MODIFIED

NO REAL RETRY

NOT PUSHED

READY_FOR_USER_PRINT_DIAGNOSTIC_CAPTURE
