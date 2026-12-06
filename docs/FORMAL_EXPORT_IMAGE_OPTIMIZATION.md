# Formal Export 图片优化（Policy v1 + 原图回退）

日期：2026-07-19
项目：`C:\jc-local-system`
Policy：`EXPORT_IMAGE_POLICY_VERSION = "v1"`

## 1. 结论

图片优化发生在**新建 Formal Export 创建阶段**，写入独立 Export artifact 副本。下载 API 只返回已经固定生成的文件，不会重新压缩。Hotsnet 上传器原样上传 ZIP 内固定图，保存后视觉验证与 Export 固定图比较，不与系统原图比较。

本功能：

- 不修改商品原图或 storage object
- 不修改历史 Export artifact / ZIP / manifest / summary / 哈希（含 Export #16）
- 不自动修复历史上传任务
- 不在 Hotsnet 上传阶段压缩图片
- **图片大小不再阻断 READY**；压缩失败时在原图可解码前提下回退固定原图副本

## 2. 为什么在 Export 创建时优化

1. 同一 `exportRunId` 的 artifact 必须永久固定，保证重复下载字节一致。
2. Hotsnet prepare / Dry Run / 上传 / CDN 验证必须共用同一份本地图片。
3. 若在下载或上传时再压缩，会导致哈希漂移、验证基线漂移，并可能重复编码。

## 3. 政策参数（v1）

| 参数 | 值 |
|---|---|
| 最大长边 | 1920px（禁止放大） |
| JPEG 初始 quality | 88 → 84 → 80 |
| JPEG chroma | 4:4:4 |
| JPEG progressive | true |
| mozjpeg | true（Sharp 支持时） |
| 建议目标大小 | 约 1,000,000 bytes（优化目标，非硬门槛） |
| 大图提醒 | > 1,500,000 bytes → `EXPORT_IMAGE_LARGE` 警告 |
| 色彩 | 自动 EXIF 方向 → sRGB；剥离 GPS/相机等非必要 metadata |
| 并发 | 2–4（默认 3） |

支持输入：`jpg` / `jpeg` / `png` / `webp`。输入必须先解码验证。

**明确不做的事：**

- 不以 1.5MB / 3MB / 未达压缩比 将图片标为 deferred
- 不因优化输出仍大于 1.5MB 而拒绝 READY
- 不把损坏原图放入 ZIP

## 4. 图片状态

| 状态 | 含义 | ZIP | Hotsnet |
|---|---|---|---|
| `READY_OPTIMIZED` | 优化成功且输出可解码 | 使用优化图 | 可 Dry Run / 上传 |
| `READY_ORIGINAL_FALLBACK` | 原图有效，优化失败；已复制固定原图副本 | 使用原图固定副本 | 可 Dry Run / 上传 |
| `DEFERRED_MISSING_IMAGE` | 无来源图 | 不含图 | 不进入 |
| `DEFERRED_INVALID_IMAGE` | 原图无法解码 / 损坏 / 非有效图片 | 不含图 | 不进入 |
| `BLOCKED` | 结构性错误（重复编号、多候选、映射错误、SHA/ZIP/manifest 损坏、path traversal 等） | — | 阻断 |

历史兼容（只读旧 manifest）：

- `READY`：按可上传 READY 处理
- `DEFERRED_IMAGE_OPTIMIZATION`：仍按排除项处理（如 Export #16 的 8 件），**不改写旧 artifact**

## 5. 优化与回退流程

1. 验证原图可解码。
2. 按 Policy v1 尝试优化。
3. 优化成功且输出可再解码 → `READY_OPTIMIZED`。
4. 优化异常、输出校验失败或编码器无法产生合格输出：
   - 删除无效临时输出
   - 将原图复制为当前 Export artifact 固定文件
   - 计算 SHA-256 并再验证可读
   - `READY_ORIGINAL_FALLBACK`
5. 原图本身无法解码 → `DEFERRED_INVALID_IMAGE`，继续其他商品。

回退副本必须：

- 固定在当前 Export artifact
- 以后下载直接复用
- 上传时不重新处理
- manifest 指向该固定副本（不指向可变 storage 原文件）

## 6. Summary 字段

- `totalItems` / `readyOptimizedItems` / `readyOriginalFallbackItems` / `readyItems`
- `missingImageItems` / `invalidImageItems` / `blockedItems` / `largeImageWarnings`
- 体积：READY 原始总大小、READY Export 总大小、实际压缩节省、fallback 原图总大小、deferred 原图大小

压缩节省**只**比较实际进入 ZIP 的 READY 输入与输出；缺图、无效图、被排除图不计入节省。

UI 示例文案：

> 17 张图片未能进一步压缩，已安全使用原图，不影响导出或上传。

## 7. Artifact 流程

1. 创建 `export_runs` / 固定 `export_items` snapshot
2. 在 `*.building` 临时目录生成 Excel、图片、`export-image-manifest.json`、`export-summary.json`、ZIP
3. 校验 ZIP READY entries 与 SHA
4. atomic rename 到最终 Export 目录后才允许下载
5. 下载 API 只读固定 artifact

缺图或无效图：Export 仍可完成；Excel 保留商品；ZIP 不含这些图片；Hotsnet prepare 排除它们。

## 8. 历史保护

- Export #16 等已完成 Export 保持 immutable（含 READY 91 / 缺图 1 / 优化待处理 8 的旧解释）
- 新政策只作用于**下一份新 Formal Export**
- 读取旧 manifest 时保持兼容，不自动改写状态或文件
