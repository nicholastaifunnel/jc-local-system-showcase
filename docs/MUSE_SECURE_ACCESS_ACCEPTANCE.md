# JC Muse Product Gateway v2 — 本机验收

document_status: current
authority: 2026-10-08 v2 本机开发与隔离测试证据；取代此前 v1 验收结论，不代表 Cloudflare/Muse 端到端已通过

## 两项定点修复验收（2026-10-08）

本节记录后续定点修复。只调整 Service Auth 401 契约与生产服务预检位置，不更换网关、域名或商品 API。

- `service_auth_401_redirect` 必须严格等于布尔值 true。false、字段缺失、null、字符串和数字均拒绝；唯一 Service Auth、指定 Token、JWT/AUD/Issuer 与 Protect with Access 保持原检查。
- Start 不再无条件探测3847。Guardian 从 DPAPI/ACL 保护的配置读取 mode，Node 监督验证配置和 Cloudflare 状态后，仅在 production 路径执行固定地址的匿名401检查，再验证鉴权响应的 `source-upload-180-v2` 确认与商品结构。任一检查失败都早于 Gateway/Tunnel 创建。
- fixture 仍只连接独立内存合成服务，不读取正式商品或回退到3847；未知模式拒绝，HTTP参数不能切换模式。

| 验收 | 结果 |
|---|---|
| 401 true / false / 缺失 | PASS；同时拒绝 null、字符串和数字 |
| 真实3847停机时fixture启动和读取 | PASS；实际 Start → Guardian → Node → worker，5件合成商品、三页列表、详情、学习样本、5张当前图和4张源图；商品1源图404 |
| 真实3847停机时production | BLOCKED（预期）；匿名连接失败，不发送内部凭据，不创建Gateway/Tunnel |
| 旧API缺少v2策略确认 | 拒绝；合成旧API先返回匿名401、鉴权JSON不带策略确认，Start失败且清理会话 |
| 写入与模式伪造 | POST/PUT/PATCH/DELETE拒绝；`?mode=production`拒绝；错误Gateway密钥拒绝 |
| Windows生命周期 | PASS；实际DPAPI/ACL、手动Stop、Job Object后代退出、Guardian崩溃、监督故障及陈旧心跳清理；无自动恢复。未重启电脑 |
| 原有安全与180分钟窗口 | PASS；JWT身份/签名/AUD/Issuer、Service Token过期、限流、超时、直接ID/图片及来源关系回归通过 |
| 正式资料与服务 | 正式DB/storage完整性保护检查通过；3847始终停机，未启动/重启、未部署正式构建；无正式商品、售价、图片或凭据修改 |

本轮测试命令与结果：

- `node --test tools/muse-product-access/tests/gateway.test.mjs tools/muse-product-access/tests/fixture.test.mjs tools/muse-product-access/tests/product-preflight.test.mjs`：21/21。
- `node --test tools/muse-product-access/tests/windows-startup.test.mjs`：1/1，覆盖fixture、production停机、production旧API三种完整Windows启动情景。使用独立TEMP合成DPAPI配置；测试专用preload拦截所有Cloudflare请求，以合成Node进程替代Tunnel；实际cloudflared从未运行连接。测试子进程显式使用Windows PowerShell原生模块目录，避免继承PowerShell 7模块导致安全模块加载冲突。
- `powershell.exe -NoProfile -File tools/muse-product-access/tests/windows-lifecycle.ps1`：手动停止、Node故障、心跳陈旧、Guardian崩溃、无自动恢复、DPAPI/ACL全部通过。
- `node node_modules/vitest/vitest.mjs run --config vitest.integration.config.ts tests/integration/bot-product-api.test.ts`：10/10；仅TEMP测试数据库，正式DB/storage保护检查通过。
- 本次修改的JavaScript与测试文件定向ESLint通过，diff空白检查通过。

没有真实Cloudflare/Muse连接或云端资源变更。离线替身验收不代表真实Cloudflare配置或Muse Connector已通过；下一步仍为用户批准后的Cloudflare + Muse合成商品连接验收。本次不重新执行下方初始交付记录中的全项目构建或全量测试。

## v2 初始交付记录

```text
STATE: PASS
PRODUCT_ACCESS_WINDOW: 180 MINUTES
CONNECTION_TIME_LIMIT: NONE
CONNECTION_STOP: MANUAL
MUSE_COMPLETION_REPORT: READY
MUSE_PUSH_NOTIFICATION: NOT_TESTED
READ_ONLY: YES
PRODUCTION_DATA_CHANGED: NO
TESTS: 16 gateway/fixture; Windows lifecycle; 563 unit; 486 integration; targeted lint; isolated typecheck and Next webpack build — PASS
COMMIT: bead21f feat(muse): keep manual sessions and restrict reads to recent source uploads
PUSHED: YES (bead21f -> official private origin/main; this report is a subsequent documentation commit)
NEXT_STEP: Cloudflare + Muse 模拟连接验收
```

STATE 的 PASS 仅指本机开发与隔离验收。MUSE_COMPLETION_REPORT 的 READY 表示固定任务说明已准备；真实 Muse 对话任务完成汇报仍未实测。手机通知没有启用/实收证据，保持 NOT_TESTED。没有创建通知回调或网关写入/控制接口。

## 行为与来源依据

- 现有 Gateway、Node 监督与 Windows Guardian 全部取消累计会话到期，健康连接在用户停止之前持续可用。单次 HTTP 的连接2秒、读取空闲3秒、总响应10秒和8 MiB上限保留。
- Windows Job Object、KILL_ON_JOB_CLOSE、进程身份核验、独立端口、DPAPI/ACL、临时凭据清理继续保留。Node每20秒只读复核Cloudflare安全状态和JWKS；真实Service Token/JWT有效期仍被检查。60秒监督心跳失联属于故障关闭，不是固定连接寿命。
- 来源上传时间采用 `source_documents.imported_at`。首次导入建来源文档，补修复更新解析结果而保留该时间；`products.created_at` 只是商品行创建时间，修复/拆分可能晚于上传；`updated_at` 与售价编辑不刷新资格。SQLite默认时间按UTC解释。
- 只有来源文档成功、商品/订单/文档关系一致且可证明单一原始导入来源的商品可读。已验证拆分链继承原来源时间；手工商品、套装、无可靠来源、未来/无效时间均拒绝。
- 每次请求重新计算闭区间 `[服务器now-180分钟, now]`。列表/样本先过滤再计数和分页；详情、当前图、源图也逐次检查。网关固定注入策略Header，验证API确认及逐商品/图片的上传时间，并在释放完整响应前重查时间。客户端提供ID、图片路径或Header不能放宽规则。
- 正常任务无固定商品总量限制；分页limit仍为1–100，限流120请求/分钟、最多4并发。滚动分页可能变化，Muse指令要求去重、报告实际数量与覆盖不确定性。
- [固定任务说明](../MUSE_TASK_INSTRUCTIONS.md)规定 COMPLETED / PARTIAL / BLOCKED，读取/分析数量、命名/定价发现、异常、缺失和用户确认事项；任务汇报不关闭连接。

## 验收证据与限制

| 要求 | 本机结果与证据 |
|---|---|
| 超过原15分钟仍可用 | PASS；模拟时钟分别推进至900001、1800001、10800001、86400001ms，续期的是安全复核，连接保持200；没有真实等待15分钟 |
| 手动停止全部本次进程 | PASS；实际Windows Job中的模拟Node父子进程退出，独立模拟业务进程存活，活动HTTP请求终止 |
| 重启不自动开放 | PASS（隔离/静态）；未注册开机服务、Run或任务计划；实际Muse计划任务计数0；新状态进程不恢复连接。未真正重启电脑 |
| Guardian/监督故障关闭 | PASS；真实Job句柄关闭、Guardian强杀、Node故障、心跳陈旧均清理本次后代；READY/STOPPED/ERROR及Stop清理通过 |
| Cloudflare凭据失效拒绝 | PASS（模拟）；过期/失效Service Token、错误JWT签名/身份/AUD/Issuer、过期JWT和失联安全复核均拒绝。真实云端撤销/过期仍待验收 |
| 三小时范围边界 | PASS；now和now-180分钟包含，早1ms/未来1ms/无效时间拒绝；每次请求重新判断 |
| 旧商品与衍生来源 | PASS；旧PDF今天改价、今天创建商品行或拆分不续期；缺失拆分证据、订单/文档不一致拒绝 |
| 直接详情及两类图片 | PASS；真实Gateway → 真实API处理器 → 临时DB链路验证全部五GET；时间推进后详情/当前图/源图返回404，列表计数为0 |
| Muse完成汇报 | 模板 READY；真实账户对话完成报告 NOT_TESTED |
| 手机推送 | NOT_TESTED；不能把对话回复或模板当作手机推送 |
| 正式资料 | NO CHANGE；单元/集成套件正式DB/storage保护检查通过；隔离构建前后7087个DB/WAL/.env.local/资料文件SHA256、大小、mtime及文件数量一致 |

测试执行：

- `node --test tools/muse-product-access/tests/gateway.test.mjs tools/muse-product-access/tests/fixture.test.mjs`：16/16。
- `powershell.exe -NoProfile -File tools/muse-product-access/tests/windows-lifecycle.ps1`：手动停止、Node故障、心跳失联、Guardian崩溃、无自动恢复、DPAPI/ACL通过。测试仅使用独立TEMP与合成进程，没有实际Tunnel。
- `node node_modules/vitest/vitest.mjs run`：69文件、563测试通过。
- `node node_modules/vitest/vitest.mjs run --config vitest.integration.config.ts`：53文件、486测试通过，包括10项Bot API测试。仅临时数据库/fixture。
- 本任务源码/测试单独eslint无error或warning；隔离源码 `tsc --noEmit --incremental false` 通过。
- 已提交 `bead21f` 经 `git archive` 提取至独立目录，使用独立 `.next`、DB/storage及 `next build --webpack` 成功完成83页生成和类型检查。依赖通过junction引用；没有覆盖正式构建。默认Turbopack路径未验收。
- 沙盒loopback EACCES由针对合成测试的具体命令权限解决；没有减弱认证。链路测试客户端改用支持显式Host的Node HTTP客户端；未放宽网关Host白名单。类型检查发现的可选Header推导已修正。
- 高信号密钥扫描0命中，禁止资料路径0入轨。官方仓库Private/default main已只读核实，feature已普通fast-forward推送。所有原有dirty/untracked及既有 `JC_MUSE_REVIEW.zip` 保留。

## 尚未执行的外部验收与部署

1. 本轮未开启正式Cloudflare公网连接、未修改DNS/Access/Tunnel资源、未配置真实Muse凭据。终态为STOPPED。
2. 本轮没有替换正式 `.next`、重启或启动3847。正式构建仍不是v2；生产模式启动前要求API确认 `source-upload-180-v2`，旧版会被拒绝，不能静默放行旧商品。生产连接前需按主项目发布流程单独部署更新。
3. 下一步按 [Cloudflare操作说明](MUSE_SECURE_ACCESS_OPERATIONS.md) 与 [Connector说明](../MUSE_CONNECTOR_SETUP.md) 在批准后使用 mode=fixture 做5件合成商品端到端验收。验证三层认证、分页、两类图片、真实失败汇报、完成后连接仍READY及手动Stop。
4. 在实际Muse账户检查原生设备通知能力；若支持则启用并确认设备收到模拟任务完成通知，再标PASS；明确不支持才标UNSUPPORTED；未测维持NOT_TESTED。只有模拟通过并取得首次真实外部连接授权后才使用production模式。
