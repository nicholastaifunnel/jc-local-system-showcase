# 03 — 日常操作手册（中文）

操作分级：

- **普通用户操作**：日常业务
- **管理员操作**：备份、设置、凭证、迁移
- **危险操作**：需二次确认 / 可能改正式资料
- **禁止操作**：AI 与未授权人员不得执行

---

## A. 启动与确认

### A1. 启动 JC Local System（普通）

1. 确认项目在 `C:\jc-local-system`（勿放 OneDrive 同步目录）。
2. 首次安装：双击 `install.bat`，等待完成。
3. 日常：双击 `start-jc-local.bat`。
4. 等待提示「服务已就绪」。

### A2. 确认 localhost:3847（普通）

1. 浏览器打开 `http://localhost:3847`。
2. 或访问 `http://localhost:3847/api/health`，应返回 200。
3. 侧栏应能看到控制台、商品导入、短名、商品池、海运、点货、补货、导出、直播图片上传、PDF 资料库、设置。

### A3. 关闭主系统（普通）

1. 双击 `stop-jc-local.bat`。
2. 不要只关浏览器窗口（服务仍在跑）。

### A4. 启动 1688 Collector（普通）

1. 首次：`tools\1688-order-collector\install.bat`。
2. 双击 `tools\1688-order-collector\start-1688-collector.bat`。
3. 打开 `http://localhost:3858`。

### A5. 确认 localhost:3858（普通）

1. 管理页显示 Collector 版本、登录状态、就绪说明。
2. 端口被旧 build 占用时，启动脚本会阻断——先关闭旧进程再启。

---

## B. 1688 收集

### B1. 登录 1688（普通）

1. 在 Collector 点「开始收集」或扫描。
2. 在弹出的专用 Chromium 中**人工扫码登录**。
3. 登录完成后回 Collector 再点开始。
4. Profile：`C:\jc-local-system\data\1688-order-collector\profile`（禁止复制到 Git）。

### B2. 扫描最近 7 天（普通）

1. 点击扫描/收集。
2. 系统按 Malaysia 时间取最近 7 个日历日。
3. 页面从最新→最旧扫描；真正下载队列为最旧→最新。

### B3. 收集订单（普通）

1. 使用「开始收集」或「测试收集 1 单」。
2. 观察阶段：详情 → 快照 → 图片 → 打印 PDF → Manifest → 发布系统订单。
3. 已完成（如 `COLLECTED_COMPLETE` 等）会跳过，不重复占号。

### B4. 处理需检查（普通）

1. 主表黄色「需检查」→ 点「查看」。
2. 按错误摘要判断：打印结构、商品数、Manifest、发布失败等。
3. 使用详情中的阶段重试按钮（仅允许的 retry 类型）。

### B5. Retry（普通 / 受控）

1. 仅在详情允许时点击对应 Retry。
2. 登录失效 / 验证码：人工处理后继续，**禁止绕过验证码**。
3. 不确认成功的 save **不要盲目重做**。

### B6. 确认系统订单文件夹（普通）

1. Collector「打开系统订单文件夹」。
2. 路径默认：`C:\Users\HP\Desktop\JC SYSTEM 订单\系统订单\`。
3. 成功单形如：`系统订单 N\{订单号}.pdf` + `1.ext`…`N.ext`。

---

## C. 导入与商品

### C1. 导入系统订单（普通）

1. 主系统打开 `/import`。
2. 页面会自动、只读扫描已绑定的 `C:\Users\HP\Desktop\JC SYSTEM 订单\系统订单`，并列出可导入与异常文件夹数。
3. 确认数量后点击「开始导入 (N)」；页面打开或「重新扫描」都不会自动写入数据库。
4. 等待解析与图片匹配；严格门禁不通过则不会正式写入。
5. **已完成订单第二次普通导入会被跳过**（0 写入）。

如绑定目录被移动或需导入旧备份，展开「手动选择其它文件夹（备用）」，仍可使用原 Choose Files 流程。

### C2. 重复订单（普通）

1. 若提示已导入 / `ORDER_ALREADY_IMPORTED*`：不要强行再导。
2. 套装后 inactive 商品仍算已导入证据。

### C3. 不完整历史订单（管理员 / 危险）

1. 状态为部分导入时，走 `/api/import/repair` 受控修复，需 `confirmWrite=true`。
2. **禁止**用普通导入「再导一次」冒充修复。
3. AI 不得擅自对正式库执行 repair。

### C4. 修改商品（普通）

1. `/products` 打开商品。
2. 可改：短名、备注、当前数量、参考成本等（以 UI 字段为准）。
3. 原始 PDF 事实字段只读。

### C5. 填写售价（普通）

1. 商品详情/售价编辑器填写 `selling_price_myr`。
2. 空 = 未填写；`0` 合法。
3. Formal Export 可能允许缺售价（计入预览统计）。

### C6. 修改直播短名 / 后缀（普通）

1. 短名：商品池或短名优化页。
2. 直播后缀：`live-name-suffix`（≤24 字符、单行）。
3. 直播显示名 = `composeLiveDisplayName(short||original, suffix)`。

### C7. 整合套装（普通 / 影响库存）

1. 商品池选择组件 → 套装。
2. 组件数量扣至 0 后 `active=0`。
3. **不会**清除订单导入完成态；不能借此重新导入原订单。

取消拆分/套装前，系统会在同一写事务中重新核对快照与依赖。转换结果已经点货确认、取得编号、修改数量/名称/成本、进入后续转换或历史 Export，或所属海运已完成时会拒绝取消并显示原因；失败不会留下半恢复状态。

### C8. Receiving 点货（普通）

1. `/shipments` 导入海运表并匹配。
2. `/receiving` 确认数量、填商品编号、需要时隐藏行。
3. 手工商品删除仅限符合条件的 `manual_receiving`。

修改实收数量后直接保存或确认；实收数量变化不会改变单位本钱。需要改单位本钱时，必须由用户明确手工编辑，并保留审计记录。

### C9. 取消已完成点货（普通）

1. `/receiving` →「已点货」→ 找到商品 →「查看详情」。
2. 在商品详情顶部点击「取消点货」。
3. 阅读说明后点击「确认取消点货」。
4. 页面会关闭详情、自动回到「待点货」并刷新统计。
5. 检查或修改资料后，可以再次点「确认」。

取消点货不会删除商品，也不会清空商品编号、已收数量、图片、售价或其他资料。已完成海运必须先重新开启，才能取消点货。

---

## D. 导出与同步

### D1. Formal Export（普通 / 写导出目录）

1. `/export` → 预览 → 执行。
2. 产出在 `data\exports\<shipment>\<timestamp>\`（Excel + 图片 ZIP）。
3. 仅已确认点货、有编码、未手动隐藏、restock 状态合适的行。

### D2. 上传 Google Sheets（管理员）

1. Settings / Export 区配置 Service Account（优先）或 OAuth。
2. 凭证在 `%LOCALAPPDATA%\JC Local System\`，不进 Git。
3. 近 7 天上传：预览 → 开始；按 Malaysia 日期；Sheet 已有订单号整单跳过。
4. 同日期显示一次；不同日期组之间一个空白行。
5. 新单会按真实下单日期插入对应日期组；不会重排或整张重写已有历史。结构异常或写后验证失败时会停止，禁止盲目重试。
6. 可见历史 cutover 固定为 2026-08-15（含当天）；更早订单不会由自动上传或 sync log reconciliation 恢复。该规则不是每日删除任务，来源 DB、PDF、Collector 与系统订单资料均保留不动。

### D3. Hotsnet 图片审核并上传（普通 / 危险确认）

1. `/hotsnet-upload` 选已完成 Formal Export。
2. Prepare → Preflight；系统默认选择安全 READY 商品（单个父任务最多 200 件），可取消部分商品。
3. 确认已导入同一 `Live_Import.xlsx`，勾选确认后点击一次“开始审核并上传（N 件）”。如需登录，在同一任务浏览器中人工登录 Hotsnet。
4. 系统逐件精确匹配商品编号并核对主图入口；核对通过后立即上传、只保存一次、验证后继续下一件。商品编号必须与图片文件名一致。
5. Stop / Resume / Retry Failed 按页面按钮；每个子批次最多 10 件并严格串行。旧 Dry Run 保留在高级诊断/历史入口。

### D4. 停止任务（普通）

- Hotsnet：页面 Stop。
- Collector：停止当前 run / 安全暂停后关窗。
- 主系统：`stop-jc-local.bat`。

---

## E. 备份与异常

### E1. 备份（管理员）

1. Settings → 立即备份数据库 / 建立完整备份。完整备份包括主库、PDF、海运文件、商品图、源图和历史导出；不包括 Collector、Hotsnet 会话、仓库外凭证与外部平台内容，并须按可能含秘密的敏感本地资产保管。
2. 或依赖每日首次启动的 DB backup（保留约 30 份）。
3. 路径：`data\backups\db\`、`data\backups\full\`。

### E2. 异常时安全关闭与重启（普通）

1. 停止正在进行的 Collector / Hotsnet 任务。
2. `stop-jc-local.bat`。
3. 必要时查看 `data\logs\`。
4. 再 `start-jc-local.bat`；Collector 同理重启。
5. 怀疑 DB 损坏：Settings 完整性检查；**恢复前先复制备份**（危险）。

---

## F. 禁止操作（全体）

| 禁止 | 原因 |
|------|------|
| 把 `data/`、Profile、secrets 上传 GitHub | 含顾客与登录资料 |
| AI 自行 Reset Collector / 正式库 | 不可逆 |
| 对已完成订单强行二次普通导入 | 破坏幂等 |
| 放宽 PDF/图片严格规则 | 错货风险 |
| force push / 覆盖用户 dirty 文件 | 丢工作 |
| 项目放云盘同步目录 | SQLite 损坏 |

---

## 快速对照

| 目标 | 动作 |
|------|------|
| 开主系统 | `start-jc-local.bat` → :3847 |
| 开 Collector | `start-1688-collector.bat` → :3858 |
| 导入 | `/import` 自动扫描绑定目录 → 确认后点「开始导入」 |
| 点货 | 海运匹配 → `/receiving` |
| 导出 | `/export` |
| 近 7 天 Sheets | Export/Sheets → recent-seven-days |
| 直播图 | `/hotsnet-upload` |
| 停主系统 | `stop-jc-local.bat` |
