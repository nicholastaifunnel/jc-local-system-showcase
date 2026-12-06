# Muse Audience 定点离线验收

document_status: current
authority: 2026-10-09 Audience 兼容性修正与离线测试；不证明真实 JWT 根因，不授权公网启动

## 修正范围

基于 `743c17153f3f6c7be0a3307cff8570709a7fc80d`，仅修改 Audience 判断、原有 JWT 诊断投影及相关测试。没有修改 Start、Guardian、session、worker、Gateway 请求处理、快照算法、Cloudflare 或凭据。

[RFC 7519 §4.1.3](https://www.rfc-editor.org/rfc/rfc7519.html#section-4.1.3) 允许单一 Audience 使用字符串，比较区分大小写。

- 预期 Audience 必须是可信配置中的非空字符串；非字符串配置在验证器构造时拒绝。
- 字符串 claim 使用 `===`。
- 数组必须非空、全部成员为字符串，至少一个完整成员与预期 Audience `===`。
- 不做 String 强制转换、trim、大小写转换、子串匹配、缺失默认通过或从 JWT 反向配置预期值。
- Audience 通过后仍须满足原有有效期、nbf、签名要求；Issuer、Client ID、算法、kid、Key 及其他条件保留。
- 公开拒绝响应继续是通用 401。

## 三个安全诊断字段

在现有 `jwtDiagnostic` 中增加 `audClaimType`、`expectedAudienceType`、`exactAudienceMatch`，由现有 observer / worker IPC / probeRecord 投影传递。

类型字段只允许 STRING / ARRAY / OTHER / NOT_REACHED / UNKNOWN；匹配字段只允许布尔值或 NOT_REACHED / UNKNOWN。只有实际执行到 Audience 判断才记录 claim 类型及精确匹配结果。后续签名仍可能失败，因此 `exactAudienceMatch=true` 不能单独作为放行证据。

新记录继续使用既有 sessionId 和 `operation-link.json` 的 operationId/sessionId 关联及 ACL，不新建诊断框架。旧记录没有这些字段时投影为 UNKNOWN，既不从旧错误码推断，也不修改历史文件。历史 JWT、aud 值、payload、Header、凭据及凭据哈希均不保存。

## 当前配置传递审查

本轮只在受保护的本机进程内读取 DPAPI 配置，输出类型与一致性布尔值。结果：STRING，配置经 Guardian 的 PowerShell JSON 序列化往返保持精确一致；提取实际 session、worker、Gateway 源码中的传递表达式，在内存离线求值后仍一致。

session 显式发送 `audience: c.audience`；快照源仅投影 JWKS、Service Token 有效期和 Tunnel 连接状态，丢弃额外 Audience；worker 初始合并因此不覆盖 Audience。Gateway 更新时只从快照替换 JWKS 和有效期，验证器的 Audience 仍来自原配置。两种 worker 模式的合并表达式均核对；本轮不启动任何正式模式。

这证明的是当前配置、序列化与源码表达式，不是历史进程实际内存证明。本轮不调用 Cloudflare API，未重新验证云端 Application AUD；原有云端严格检查继续保留。

## 离线结果与预期判定差异

最终离线选择集 **52/52 PASS**，包括自行编写的25种 Audience 情况、签名篡改、过期、nbf、Issuer、Client ID、算法、kid、无效预期配置、诊断脱敏、历史字段UNKNOWN、JSON IPC、快照字段排除及请求处理函数的Key/JWT门控。新增请求处理测试直接派发内存事件，不监听端口、不请求上游。

原464组历史输入仍全部保留，判定一致；这些输入本身不包括正确单字符串及带正确成员的混合数组。额外逐项断言6个明确差异：正确单字符串从 false 变 true；包含正确字符串但同时带 number / null / object / array / boolean 的5组数组从 true 变 false。没有删减负向用例以维持旧判定。非字符串预期配置从构造阶段即拒绝，也明确属于本次 Audience 类型收紧。

首次测试选择使用负向 name pattern，但没有排除两个既有临时HTTP监听用例，得到52通过、2个 `SYNTHETIC_GATEWAY_REQUEST_FAILED`；初次结果原样保留，未宣称全部通过。最终使用显式 skip pattern 排除这两个网络运输用例；其通用401、Key门控、刷新不能替换Audience的行为由新增无监听测试覆盖。没有启动正式 Start / Guardian / 3851 / Tunnel，没有公网认证探测或3847访问。不能将此结果描述为完整HTTP运输或真实连接验收。

最终命令：

```powershell
node --test --test-concurrency=1 --test-skip-pattern=Gateway tools/muse-product-access/tests/audience.test.mjs tools/muse-product-access/tests/jwt-diagnostics.test.mjs tools/muse-product-access/tests/jwt-compatibility.test.mjs tools/muse-product-access/tests/auth-probe.test.mjs
```

修改的5个JS文件通过ESLint，定点diff检查通过。未在可访问附件或本轮本地目录中找到用户提到的新复现附件，因此本轮独立按用户明确规则实现；不声称复跑过该附件原件。

## 历史结论与保存

上一轮真实故障仍为 Audience 条件拒绝；其真实 `aud` 类型及精确值是否匹配均 UNKNOWN。不能将本轮合成单字符串复现写成该次真实根因。更早第三次历史 JWT 根因仍 UNKNOWN。全部原始历史证据不修改、不补写。

本轮私有结果目录：`C:\Users\HP\.codex\visualizations\2026\10\08\01a119ca-7050-7f82-a748-e1bc761131a2\audience-offline-20261009`。含原始及最终测试结果、当前配置类型/一致性报告、只读审查程序、源码哈希和保全核对结果；目录受当前用户/SYSTEM ACL保护。不包含明文配置或真实JWT。

不commit、不push；不修改Cloudflare、凭据、3847或正式商品资料。正式Gateway和Tunnel保持停止。本次没有真实外部启动，不延续或复用上轮启动授权。

## 后续独立 HTTP 用例确认（2026-10-09）

在原 Windows 环境、上述最终源码下，两个此前失败的本机合成 HTTP 用例已按以下命令单独执行一次：

```powershell
node --test --test-concurrency=1 --test-name-pattern="^JWT Gateway" tools/muse-product-access/tests/jwt-diagnostics.test.mjs
```

结果为 **2/2 PASS，0 跳过**，Node **v22.22.2**，没有使用 skip 规则。26份相关源码运行前后 SHA256 一致；测试仅使用合成数据与临时 loopback 端口，没有启动正式 Start、Guardian、Tunnel，也没有访问3847或公网商品域名。初次失败记录及原说明原样保留，本次通过不改写历史，也不据此认定先前失败原因。

本机私有 `audience-http-confirmation-20261009` 目录保存本次命令、TAP结果、Node版本及源码哈希。此处仅追加验收事实；后续提交、推送或公网诊断仍按用户另行明确授权执行。
