# JC Local System 多 PDF 订单时间异常审计报告

## 1. 结论

本轮仅执行只读 PDF 审计、异常分类修正、完整 Dry Run 和自动测试，没有执行正式订单时间回填。

完整 Dry Run 的真实结果为：

- 正式订单总数（排除 1 笔手工订单）：453
- `RECOVERABLE_EXACT`：449
- `DUPLICATE_PDF_COPIES_SAME_ORDER_TIME`：4
- 其他可恢复分类：0
- 阻断异常：0
- 可恢复总数：453
- 最终状态：`READY_FOR_ORDER_TIME_BACKFILL_APPROVAL`

因此，全部 453 笔订单现在都具有唯一、可恢复到秒的真实下单时间。这个状态只表示可以请求用户批准正式回填；本轮没有写入数据库，也没有执行回填。

## 2. Git 与交付信息

- 开始 HEAD：`8444f7f`
- 代码完成 HEAD：`d450c4a`
- 测试稳定性修正完成 HEAD：`c215aee`
- 代码 Commit：`d450c4a fix: distinguish duplicate order PDFs from time conflicts`
- 测试 Commit：`c215aee test: stabilize product code select interaction`
- 报告 Commit message：`docs: record multiple PDF exception audit`
- Branch：`master`
- Push：未执行

说明：Git commit 会改变当前 HEAD，因此本报告内的“完成 HEAD”以代码与测试完成时的 `c215aee` 为准；包含本报告的最终文档 commit hash 记录在最终交付信息中。

## 3. 审计方法

针对每个候选 PDF，审计实际文件路径、真实路径、文件 identity、大小、创建/修改时间、SHA256、数据库登记 SHA256、页数、文本层可读性、当前 parser 结果、订单号、下单时间、PDF 内可见发货时间、商品行数量、parser 结果 hash、来源目录及纳入候选的原因。

另外将全部 8 个候选 PDF 渲染为图片并逐页进行视觉核对。没有删除、移动、重命名或修改任何 PDF。

候选文件先按以下层次处理：

1. 将 slash 和 Windows 路径大小写规范化。
2. 比较 absolute path 与 `realpath`。
3. 比较文件 identity，识别同一物理文件、symlink 或 junction 的重复登记。
4. 对不同物理文件计算 SHA256。
5. SHA256 相同的独立副本分类为 `DUPLICATE_PDF_COPIES_IDENTICAL`，但不把 PDF 页数当成候选文件数。
6. SHA256 不同但订单号、下单时间到秒、完整当前 parser 结果均一致，且所有文件完整可读时，分类为 `DUPLICATE_PDF_COPIES_SAME_ORDER_TIME`。
7. 一个有效 PDF 加损坏副本、且全部有效事实一致时，分类为 `RECOVERABLE_WITH_INVALID_DUPLICATE`。
8. 不同时间、不同订单号或其他内容冲突继续阻断。

当前 parser 结果 hash 覆盖完整解析结果，不只比较订单号和时间。PDF 内发货时间独立记录为审计证据，不参与替代下单时间。

## 4. 搜索范围

Dry Run 不做全盘 glob 或 filesystem crawl。

- 发现方式：`REGISTERED_SOURCE_DOCUMENTS_ONLY`
- 数据库来源：`source_documents`
- 已登记文档数量：458
- 受管理资料根目录：`C:\jc-local-system\data`
- 正式 PDF 资料库：`C:\jc-local-system\data\files\pdfs`
- 只读取数据库已登记的 `stored_path`
- `stored_path` 必须解析在受管理 data 根目录内
- 候选由当前订单 `document_id`、当前 parser 解析出的订单号，或已登记文件/来源的明确订单号关系纳入

直接扫描范围：

| 范围 | 是否直接扫描 |
|---|---:|
| 正式 PDF 资料库 | 是 |
| 系统订单输出目录 | 否 |
| 用户已搬走的导入目录 | 否 |
| backup | 否 |
| reports | 否 |
| fixtures | 否 |
| tests | 否 |
| temp | 否 |
| staging | 否 |
| failures | 否 |
| node_modules | 否 |
| `.git` | 否 |
| Collector 目录 | 否 |

系统订单或历史导入来源只有在已经正式导入、复制到受管理 PDF 资料库，并登记在 `source_documents` 后才会参与恢复。这样既保留合法历史 PDF 寻找能力，也不会扫描用户搬走的副本、备份或临时文件。

## 5. 订单 5120964396789015620

- 数据库当前值：`2026-06-21`
- 唯一恢复时间：`2026-06-21 22:19:20`
- PDF 内发货时间：`2026-06-23 13:42:30`
- 候选文件数：2
- 最终分类：`DUPLICATE_PDF_COPIES_SAME_ORDER_TIME`
- 不同下单时间：不存在
- 相同 bytes：否
- 结论：两个不同 bytes 的正式受管理 PDF 副本，当前 parser 的完整结果一致。

### 候选 A

- document ID：228
- absolute path：`C:\jc-local-system\data\files\pdfs\5e7dc717f86ed765_订单详情预览.pdf`
- relative path：`data/files/pdfs/5e7dc717f86ed765_订单详情预览.pdf`
- filename：`5e7dc717f86ed765_订单详情预览.pdf`
- 原始 filename：`订单详情预览.pdf`
- 文件大小：228,769 bytes
- created：`2026-07-13T05:58:01.900Z`
- modified：`2026-07-13T05:58:01.901Z`
- SHA256：`5e7dc717f86ed7653af6101ae80c276cd87e94e1552abb73b618797f2e9dc6e5`
- 页数：1
- PDF 内订单号：`5120964396789015620`
- PDF 内下单时间：`2026-06-21 22:19:20`
- PDF 内发货时间：`2026-06-23 13:42:30`
- parser：`deterministic-parser-v11`，success
- parser 商品数：2
- parser 结果 hash：`77d1ab100f546de09f274ee44463638d7fb2e0a618de54eabac2a7c4db5a59a3`
- 完整读取：是
- 正式资料库：是
- 来源：`订单 - Copy (183)`，历史导入
- 纳入原因：订单当前 `document_id` 绑定；当前 parser 从已登记受管理 PDF 解析到该订单号

### 候选 B

- document ID：333
- absolute path：`C:\jc-local-system\data\files\pdfs\65f7ad1cf0fc5e74_订单详情预览.pdf`
- relative path：`data/files/pdfs/65f7ad1cf0fc5e74_订单详情预览.pdf`
- filename：`65f7ad1cf0fc5e74_订单详情预览.pdf`
- 原始 filename：`订单详情预览.pdf`
- 文件大小：228,768 bytes
- created / modified：`2026-07-16T05:36:19.269Z`
- SHA256：`65f7ad1cf0fc5e74b60dddf320ef3aad48580d1e5a18534642d1df4790cae054`
- 页数：1
- PDF 内订单号：`5120964396789015620`
- PDF 内下单时间：`2026-06-21 22:19:20`
- PDF 内发货时间：`2026-06-23 13:42:30`
- parser：`deterministic-parser-v11`，success
- parser 商品数：2
- parser 结果 hash：`77d1ab100f546de09f274ee44463638d7fb2e0a618de54eabac2a7c4db5a59a3`
- 完整读取：是
- 正式资料库：是
- 来源：`补充5`，已登记导入
- 纳入原因：当前 parser 从已登记受管理 PDF 解析到该订单号

## 6. 订单 5124770678055133649

- 数据库当前值：`2026-07-18`
- 唯一恢复时间：`2026-07-18 23:13:54`
- PDF 内发货时间：`2026-07-21 14:00:06`
- 候选文件数：2
- 每个候选 PDF 页数：2
- 最终分类：`DUPLICATE_PDF_COPIES_SAME_ORDER_TIME`
- 不同下单时间：不存在
- 相同 bytes：否
- 结论：存在两个独立物理 PDF；每个 PDF 本身都是正常的 2 页文件。两页从未被当成两个候选。两个文件的当前 parser 完整结果一致。

### 候选 A

- document ID：404
- absolute path：`C:\jc-local-system\data\files\pdfs\5f0802ea93576cda_订单详情预览.pdf`
- relative path：`data/files/pdfs/5f0802ea93576cda_订单详情预览.pdf`
- filename：`5f0802ea93576cda_订单详情预览.pdf`
- 原始 filename：`订单详情预览.pdf`
- 文件大小：271,463 bytes
- created / modified：`2026-07-21T07:57:11.622Z`
- SHA256：`5f0802ea93576cda0538c6064ef109efc33d1d4b6d9ca8c8a25b38a3d8af3155`
- 页数：2
- PDF 内订单号：`5124770678055133649`
- PDF 内下单时间：`2026-07-18 23:13:54`
- PDF 内发货时间：`2026-07-21 14:00:06`
- parser：`deterministic-parser-v11`，success
- parser 商品数：7
- parser warning：`logistics_lineage_incomplete:6,7`
- parser 结果 hash：`ab9e24cdf84e21534786ec15abbc8cf76cee8affed8fa42a486fd1b97926b542`
- 完整读取：是
- 正式资料库：是
- 来源：`订单 - Copy (400)`，历史导入
- 纳入原因：订单当前 `document_id` 绑定；当前 parser 从已登记受管理 PDF 解析到该订单号

### 候选 B

- document ID：467
- absolute path：`C:\jc-local-system\data\files\pdfs\55ed2df96fce59ea_5124770678055133649.pdf`
- relative path：`data/files/pdfs/55ed2df96fce59ea_5124770678055133649.pdf`
- filename / 原始 filename：`55ed2df96fce59ea_5124770678055133649.pdf` / `5124770678055133649.pdf`
- 文件大小：194,382 bytes
- created：`2026-07-25T09:35:24.682Z`
- modified：`2026-07-25T09:35:24.683Z`
- SHA256：`55ed2df96fce59ea31bb5dd2c64778984ea33b2d0a0e309a09944fa24e69b655`
- 页数：2
- PDF 内订单号：`5124770678055133649`
- PDF 内下单时间：`2026-07-18 23:13:54`
- PDF 内发货时间：`2026-07-21 14:00:06`
- parser：`deterministic-parser-v11`，success
- parser 商品数：7
- parser warning：`logistics_lineage_incomplete:6,7`
- parser 结果 hash：`ab9e24cdf84e21534786ec15abbc8cf76cee8affed8fa42a486fd1b97926b542`
- 完整读取：是
- 正式资料库：是
- 来源：`系统订单 2`
- 纳入原因：当前 parser 从已登记受管理 PDF 解析到该订单号

## 7. 订单 5125021200766006438

- 数据库当前值：`2026-07-18`
- 唯一恢复时间：`2026-07-18 21:28:20`
- PDF 内发货时间：`2026-07-20 11:04:22`
- 候选文件数：2
- 最终分类：`DUPLICATE_PDF_COPIES_SAME_ORDER_TIME`
- 不同下单时间：不存在
- 相同 bytes：否
- 结论：两个不同 bytes 的正式受管理 PDF 副本，当前 parser 的完整结果一致。

### 候选 A

- document ID：405
- absolute path：`C:\jc-local-system\data\files\pdfs\43048743b6ae67b0_订单详情预览.pdf`
- relative path：`data/files/pdfs/43048743b6ae67b0_订单详情预览.pdf`
- filename / 原始 filename：`43048743b6ae67b0_订单详情预览.pdf` / `订单详情预览.pdf`
- 文件大小：240,341 bytes
- created：`2026-07-21T07:57:11.946Z`
- modified：`2026-07-21T07:57:11.948Z`
- SHA256：`43048743b6ae67b00daec663a647d016f2a768af9b87b568607eab5c744a37ce`
- 页数：1
- PDF 内订单号：`5125021200766006438`
- PDF 内下单时间：`2026-07-18 21:28:20`
- PDF 内发货时间：`2026-07-20 11:04:22`
- parser：`deterministic-parser-v11`，success
- parser 商品数：2
- parser 结果 hash：`a7d1e5994dc408d84fe47ef3a29e96fb0cbfa83ca1f66c7453d2e754cf758f58`
- 完整读取：是
- 正式资料库：是
- 来源：`订单 - Copy (399)`，历史导入
- 纳入原因：订单当前 `document_id` 绑定；当前 parser 从已登记受管理 PDF 解析到该订单号

### 候选 B

- document ID：478
- absolute path：`C:\jc-local-system\data\files\pdfs\69d0164c7af3dce9_5125021200766006438.pdf`
- relative path：`data/files/pdfs/69d0164c7af3dce9_5125021200766006438.pdf`
- filename / 原始 filename：`69d0164c7af3dce9_5125021200766006438.pdf` / `5125021200766006438.pdf`
- 文件大小：179,806 bytes
- created：`2026-07-25T09:35:26.213Z`
- modified：`2026-07-25T09:35:26.214Z`
- SHA256：`69d0164c7af3dce9b2a69f9e76a5233294a867e3f91a67863d9fdba9fa92e932`
- 页数：1
- PDF 内订单号：`5125021200766006438`
- PDF 内下单时间：`2026-07-18 21:28:20`
- PDF 内发货时间：`2026-07-20 11:04:22`
- parser：`deterministic-parser-v11`，success
- parser 商品数：2
- parser 结果 hash：`a7d1e5994dc408d84fe47ef3a29e96fb0cbfa83ca1f66c7453d2e754cf758f58`
- 完整读取：是
- 正式资料库：是
- 来源：`系统订单 1`
- 纳入原因：当前 parser 从已登记受管理 PDF 解析到该订单号

## 8. 订单 5125612033710006438

- 数据库当前值：`2026-07-22`
- 唯一恢复时间：`2026-07-22 08:52:59`
- PDF 内发货时间：`2026-07-23 10:49:56`
- 候选文件数：2
- 最终分类：`DUPLICATE_PDF_COPIES_SAME_ORDER_TIME`
- 不同下单时间：不存在
- 相同 bytes：否
- 结论：两个大小相同但 SHA256 不同的正式受管理 PDF 副本，当前 parser 的完整结果一致。

### 候选 A

- document ID：427
- absolute path：`C:\jc-local-system\data\files\pdfs\40e2c4f6a71452c9_5125612033710006438.pdf`
- relative path：`data/files/pdfs/40e2c4f6a71452c9_5125612033710006438.pdf`
- filename / 原始 filename：`40e2c4f6a71452c9_5125612033710006438.pdf` / `5125612033710006438.pdf`
- 文件大小：175,596 bytes
- created / modified：`2026-07-23T15:47:42.663Z`
- SHA256：`40e2c4f6a71452c90b0dc3f1cb4eba8fe4844511f9fc9e8412f61ab6977ea72e`
- 页数：1
- PDF 内订单号：`5125612033710006438`
- PDF 内下单时间：`2026-07-22 08:52:59`
- PDF 内发货时间：`2026-07-23 10:49:56`
- parser：`deterministic-parser-v11`，success
- parser 商品数：1
- parser 结果 hash：`42059b23f499f5dc8e8fda8712ad4441e68450bd6a78fd8b3a8331ffca5673c5`
- 完整读取：是
- 正式资料库：是
- 来源：`5125612033710006438`，已登记导入
- 纳入原因：订单当前 `document_id` 绑定；当前 parser 从已登记受管理 PDF 解析到该订单号

### 候选 B

- document ID：451
- absolute path：`C:\jc-local-system\data\files\pdfs\f167a1f5e3381c7c_5125612033710006438.pdf`
- relative path：`data/files/pdfs/f167a1f5e3381c7c_5125612033710006438.pdf`
- filename / 原始 filename：`f167a1f5e3381c7c_5125612033710006438.pdf` / `5125612033710006438.pdf`
- 文件大小：175,596 bytes
- created：`2026-07-25T09:35:22.374Z`
- modified：`2026-07-25T09:35:22.375Z`
- SHA256：`f167a1f5e3381c7c656db730639c555278c822edef5f62c4db262c47173031c5`
- 页数：1
- PDF 内订单号：`5125612033710006438`
- PDF 内下单时间：`2026-07-22 08:52:59`
- PDF 内发货时间：`2026-07-23 10:49:56`
- parser：`deterministic-parser-v11`，success
- parser 商品数：1
- parser 结果 hash：`42059b23f499f5dc8e8fda8712ad4441e68450bd6a78fd8b3a8331ffca5673c5`
- 完整读取：是
- 正式资料库：是
- 来源：`系统订单 34`
- 纳入原因：当前 parser 从已登记受管理 PDF 解析到该订单号

## 9. 四笔异常的共同结论

- 8 个候选都是不同物理文件，不是同一路径重复、大小写路径重复、symlink 或 junction。
- 每一对的 SHA256 都不同，不是 byte-identical copy。
- 文件名不同没有被视为内容冲突。
- 8 个文件均可完整读取，数据库 SHA256 与实际文件 SHA256 一致。
- 4 笔订单的每一对候选都具有完全相同的订单号、下单时间到秒和当前 parser 结果 hash。
- 没有候选出现不同下单时间或不同订单号。
- 没有扫描 backup、report、fixture、test、temp、staging、failures、Collector 或用户搬走后的目录。
- 这些是不同导入来源产生的受管理 PDF 版本，不是订单时间冲突。
- `5124770678055133649` 的两份候选各自都是正常 2 页 PDF；页数没有增加候选文件数量。

## 10. 完整 453 笔 Dry Run

| 分类 | 数量 |
|---|---:|
| `RECOVERABLE_EXACT` | 449 |
| `DUPLICATE_PDF_COPIES_IDENTICAL` | 0 |
| `DUPLICATE_PDF_COPIES_SAME_ORDER_TIME` | 4 |
| `RECOVERABLE_WITH_INVALID_DUPLICATE` | 0 |
| `MULTIPLE_PDFS_CONFLICTING_ORDER_TIME` | 0 |
| `MULTIPLE_PDFS_ORDER_ID_CONFLICT` | 0 |
| `MULTIPLE_PDFS_REQUIRES_REVIEW` | 0 |
| 其他错误/阻断分类 | 0 |
| 可恢复总数 | 453 |
| 阻断总数 | 0 |

验证保持：

- 原 449 笔 `RECOVERABLE_EXACT` 没有退化。
- 4 笔异常都有唯一到秒的下单时间。
- date-only / datetime 兼容排序规则不变。
- 同日按早到晚排序不变。
- 缺时间排最后不变。
- checkbox 选择顺序不影响输出顺序。
- Google Sheets 已有历史行没有被重排。
- 没有正式回填。

机器可读证据：`reports/order-time-recovery-dry-run.json`

## 11. 测试与 Gates

| Gate | 结果 |
|---|---|
| 目标 order-time recovery Unit | 13 PASS |
| 全部 Unit | 49 files / 355 PASS |
| 全部 Integration | 37 files / 216 PASS |
| Playwright | 81 PASS / 4 条件性 SKIP |
| parser / PDF discovery / sorting / Google Sheets batch sorting | 包含在上述 Unit、Integration 与 Playwright 回归中，PASS |
| lint | PASS，0 error；321 个既有 warning，来自既有代码及未跟踪 trace |
| typecheck | PASS |
| build | PASS；仅有 12 个既有 Turbopack broad-file-pattern warning |
| `git diff --check` | PASS |

Playwright 完整运行发现一个既有 custom select 测试依赖强制鼠标点击，无法触发组件实际使用的键盘/指针打开路径。测试改为聚焦后按 Enter、确认选项可见、再正常点击；没有修改应用行为、没有删除测试、没有降低断言。最终完整 Playwright 结果为 81 PASS / 4 条件性 SKIP。

新增/覆盖的关键情境包括：

- 2 页 PDF 仍只算一个候选文件。
- 相同 absolute/real path、Windows 大小写差异及同一 file identity 去重。
- 相同 SHA256 的独立副本分类。
- SHA 不同但订单号、时间和 parser 结果相同的分类。
- 一个有效 PDF 加一个损坏副本。
- 有效 PDF 出现不同时间或不同订单号时阻断。
- 文件名不同不构成时间冲突。
- 搜索范围排除非正式目录。
- 正式 PDF 资料库仍可扫描。
- 453 笔 Dry Run 不写数据库。
- 排序及 Google Sheets 历史行回归。

## 12. 正式数据库五阶段保护证据

正式数据库：`C:\jc-local-system\data\jc-local.db`

| 阶段 | Size | mtime UTC | SHA256 | Migration | integrity | FK errors | Orders | 真实订单 | date-only | datetime | missing |
|---|---:|---|---|---:|---|---:|---:|---:|---:|---:|---:|
| 开始前 | 4,239,360 | `2026-07-25T13:52:29.6729859Z` | `7691836C6FB7D0EFEB41B491ED94C4C77FA570EAB88E24D97D4B2BFB58409028` | 17 | ok | 0 | 454 | 453 | 453 | 0 | 0 |
| 修复后 | 4,239,360 | `2026-07-25T13:52:29.6729859Z` | `7691836C6FB7D0EFEB41B491ED94C4C77FA570EAB88E24D97D4B2BFB58409028` | 17 | ok | 0 | 454 | 453 | 453 | 0 | 0 |
| Dry Run 后 | 4,239,360 | `2026-07-25T13:52:29.6729859Z` | `7691836C6FB7D0EFEB41B491ED94C4C77FA570EAB88E24D97D4B2BFB58409028` | 17 | ok | 0 | 454 | 453 | 453 | 0 | 0 |
| 测试后 | 4,239,360 | `2026-07-25T13:52:29.6729859Z` | `7691836C6FB7D0EFEB41B491ED94C4C77FA570EAB88E24D97D4B2BFB58409028` | 17 | ok | 0 | 454 | 453 | 453 | 0 | 0 |
| 报告提交后复核 | 4,239,360 | `2026-07-25T13:52:29.6729859Z` | `7691836C6FB7D0EFEB41B491ED94C4C77FA570EAB88E24D97D4B2BFB58409028` | 17 | ok | 0 | 454 | 453 | 453 | 0 | 0 |

五阶段完全一致。报告提交后的最后一行在文档 commit 完成后再次以只读方式验证。

## 13. 操作边界

- Migration：未执行
- 正式 order time Backfill：未执行
- PDF 重新下载/导出：未执行
- Excel 导出：未执行
- Google Sheets 写入：未执行
- Google Sheets 历史重排：未执行
- JC Import：未执行
- Formal Export：未执行
- Hotsnet：未执行
- Collector：未执行
- Reset / checkout / clean / stash：未执行
- PDF 删除、移动、重命名：未执行
- 正式数据库写入：未执行
- Push：未执行

## 14. 最终状态

`READY_FOR_ORDER_TIME_BACKFILL_APPROVAL`

- `ALL 453 ORDERS HAVE A UNIQUE RECOVERABLE ORDER TIME`
- `THE FOUR MULTIPLE-PDF CASES WERE DUPLICATE OR MULTI-PAGE CASES, NOT TIME CONFLICTS`
- `NO PRODUCTION BACKFILL WAS EXECUTED`
- `PRODUCTION DATABASE WAS NOT MODIFIED`
- `GOOGLE SHEETS HISTORY WAS NOT REORDERED`
- `NO MIGRATION`
- `NOT PUSHED`

正式回填仍必须等待用户另行明确批准。
