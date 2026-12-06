# JC Muse 商品安全连接 — 本机操作与云端准备

document_status: current
authority: 独立商品网关操作说明；不覆盖主项目冻结业务规则

## 交付边界

v2 更新现有 `tools/muse-product-access/` 网关，并在现有 `lib/bot-product-api.ts`、`lib/product-reader.ts` 增加内部受限读取模式；共享纯时间规则位于 `lib/muse-product-policy.mjs`。没有新建商品 API、迁移数据库或改域名。网关不建立 SQLite 连接，生产模式仅请求固定 `http://127.0.0.1:3847` 的五组商品 GET。

网关固定注入 `X-JC-Product-Policy: source-upload-180-v2`，外部请求不能覆盖它；每个成功响应必须确认同一策略，JSON逐商品验证来源上传时间，图片校验对应时间Header，并在响应完成时重查窗口。旧3847构建不支持此契约时，启动前检查失败，不运行Tunnel。本次未重启3847或替换正式构建；部署更新需按主项目发布流程另行安排。未带此内部Header的既有本机调用保持原行为，生产内部Token仍不离开本机。

本轮只交付配置与操作工具；没有创建/发布 Cloudflare 资源、存入生产凭据或建立 Muse 外部商品连接。必须以 [验收报告](MUSE_SECURE_ACCESS_ACCEPTANCE.md) 中的实际状态为准。

## 三个本机入口

项目根目录双击：

1. `启动 JC Muse 商品连接.cmd`
2. `停止 JC Muse 商品连接.cmd`
3. `查看 JC Muse 商品连接状态.cmd`

对应 `tools/muse-product-access/Start-JC-Muse-Access.ps1`、`Stop-JC-Muse-Access.ps1`、`Status-JC-Muse-Access.ps1`。没有凭据时 Start 显示 BLOCKED；停止与状态仍可安全使用。脚本不降低 PowerShell 执行策略；若组织策略拦截，先由管理员批准/签署这些指定脚本，不能全局关闭防护。

Start 先确认3851未被占用、无已运行/陈旧会话，然后隐藏启动独立 Guardian。Guardian 检查 DPAPI/ACL 并读取受保护的模式与凭据；Node 监督先验证配置，再使用只读 Cloudflare API 检查应用、策略、DNS、专用本地管理 Tunnel 与 Service Token 有效期，取得官方 JWKS。仅 production 模式调用固定3847商品接口：先要求未认证请求返回401，再用鉴权的limit=1检查v2策略确认和响应结构；任一失败都在启动 Gateway/Tunnel 前拒绝。fixture 模式跳过全部3847预检，仅使用独立内存合成服务，3847停机也可运行，不会回退到正式资料。请求参数不能选择模式。Gateway准备好后才运行 Tunnel。通过公开域名上一个**非商品且不在白名单中的测试路径**验证无凭据/错误凭据拒绝、有Access无Gateway密钥拒绝、两层正确才能到达网关拒绝路径后，状态才为 READY。

最多三次连接就绪尝试，失败后关闭；没有自动重启、恢复连接或开机任务。cloudflared 在用户启动的存活会话内可维护底层网络连接；用户停止、关机或监督进程退出后不会重新启动。会话无固定时长，Muse汇报任务完成后仍保持连接，直到用户手动停止。

## 生命周期和凭据设计

- Gateway监听 `127.0.0.1:3851`；本地未知占用不会被结束。用户 Header、Cookie、Host、代理地址不会转交3847。
- 原始请求解析，无URL归一化放宽、无重定向跟随。固定字段投影；当前售价原样返回。
- Gateway、Node、Guardian 全部取消累计会话时长限制。保持健康的连接不会因经过15分钟、30分钟、3小时或一天而停止。
- 每20秒Node只读复核Cloudflare应用/策略/DNS/Tunnel、Service Token有效性及JWKS，并用非商品测试路径验证两层鉴权仍有效；失败即关闭本次进程树。启动时必须没有其他Tunnel连接，运行复核允许本次Tunnel的已建立连接。
- Gateway保留60秒可续期的安全监督新鲜度检查（墙钟及单调时钟）；这不是连接寿命。真实Service Token有效期独立检查，每次请求和完成响应都验证JWT和有效期；监督卡住、时钟异常或睡眠造成检查中断时拒绝请求。Guardian每100ms检查手动停止/Node退出，并独立检查最近安全复核的心跳；超过60秒无复核安全关闭。重新启动必须由用户操作。
- Guardian持有 Windows Job Object 的唯一非继承句柄，`KILL_ON_JOB_CLOSE`；Node在加入Job前只等候stdin，不执行工作，随后Gateway和cloudflared继承Job。关闭启动窗口不影响Guardian；Guardian崩溃/被结束会由Windows终止所有该Job后代，不按进程名扫描或结束其他Tunnel。
- Stop写入私有会话停止标记，Guardian最多100ms发现后关闭Job；2秒内不响应则根据已验证创建时间的进程句柄强制关闭Guardian。Gateway已发到客户端的数据无法撤回；停止后禁止继续读取。
- Status输出 READY / STOPPED / ERROR。只有Guardian、子进程和新鲜安全检查均存在才显示READY；启动未完成、陈旧状态、异常退出显示ERROR。正常停止显示STOPPED。私有目录 `last-result.txt` 仅保留终态枚举，不记录凭据、商品内容或HTTP原始异常。
- 正常结束删除本次临时Tunnel凭据、配置和状态。若Guardian被强杀，Windows仍清理进程，磁盘上可能留下受ACL保护的临时文件；下次Start会阻止启动并要求先执行Stop。Stop只清理该GUID目录的四个固定文件，绝不递归删除用户文件。
- 本机配置存于 `%LOCALAPPDATA%\JC Local System\muse-product-access\credentials.xml`，使用当前Windows用户DPAPI和仅当前用户/SYSTEM的ACL。Tunnel运行时临时凭据同样位于私有GUID目录。凭据通过stdin/IPC进入子进程，不在命令行、环境变量或日志中传播。
- 不抵抗已控制同一Windows用户或管理员权限的恶意程序；这些身份本就能读取本机JC资料。生产密钥绝不进入Muse。

## Cloudflare：用户批准后才执行

以下是待执行准备步骤，不是本轮已完成的云端变更。保留Free Plan；不可更改根域、www、MX、既有DNS/Rules/Workers/Tunnel、SSL全局设置或Namecheap Nameserver。

1. 用户登录现有Cloudflare账户。在DNS、Tunnel路由和Access应用中查找精确 `jc-bot.ntfunneldesign.com` 及覆盖它的通配符/子路径应用。**有其他用途或冲突立即停止，不覆盖。** 公开DNS查询不能代替账户内检查。
2. 复用或按批准流程创建专用 Muse Service Token，记录其UUID、Client ID、Client Secret到安全存储。复用精确域名的Self-hosted Access应用，启用 **401 Response for Service Auth**；[Cloudflare API](https://developers.cloudflare.com/api/resources/zero_trust/subresources/access/subresources/applications/methods/list/) 必须明确返回布尔值 `service_auth_401_redirect: true`。false、缺失或无法确认均拒绝启动。唯一策略为 **Service Auth**，Include仅指定这一个Service Token，无Everyone/Allow/Bypass、无通配符应用、无CORS预检绕过。记录Application UUID、AUD、teamName。Service Token必须尚未过期；其真实期限不因取消会话时长限制而延长，失效后拒绝请求。
3. 创建名称 `jc-muse-products` 的**独立、locally managed Named Tunnel**。可由用户在可信终端完成 `cloudflared tunnel login` 和 `cloudflared tunnel create jc-muse-products`；这一步只创建专用Tunnel和凭据，不安装服务、不启动Tunnel、不修改既有Tunnel。已有同名Tunnel不明来源时停止。
4. 准备该Tunnel唯一hostname指向 `http://127.0.0.1:3851`，Protect with Access必开，teamName与唯一AUD正确，末尾catch-all `http_status:404`。本实现由本机生成这一固定配置，不使用可被远程改成3847的remotely managed ingress。不要把3847写入Tunnel配置。
5. 用户批准发布模拟测试入口后，才为上述精确子域建立一条代理CNAME，指向 `<专用Tunnel UUID>.cfargotunnel.com`。Access必须先于DNS/Tunnel生效，根域与其他记录不变。未认证和错误Service Token必须被拒绝。
6. 保留仅用于启动前及运行期间安全审计的Cloudflare API Token：限定本账户/区域的 Access Apps & Policies Read、Access Service Tokens Read、Cloudflare Tunnel Read、DNS Read（以当前控制台对应权限名称为准），不授予写权限。它只留本机，不交Muse。超过100条应用/策略导致分页时本工具会拒绝，需审查分页实现后再扩展，不能跳过检查。运行检查失败或读API不可用也会关闭连接；不得为了维持连接而忽略失败。

本机生成的专用Tunnel配置形状：

```yaml
tunnel: <专用Tunnel UUID>
credentials-file: <用户权限保护的本次临时凭据路径>
no-autoupdate: true
ingress:
  - hostname: jc-bot.ntfunneldesign.com
    service: http://127.0.0.1:3851
    originRequest:
      connectTimeout: 2s
      access:
        required: true
        teamName: <teamName>
        audTag: [<专用Application AUD>]
  - service: http_status:404
```

不要运行永久服务安装、开机启动、后台任务计划或任何带生产Token的命令行。生产JC token不会放进该配置。若账户/计划无法提供此鉴权组合，标为BLOCKED，不升级付费或减弱认证。

## 本机设置（尚未配置）

先取得**仅模拟外部连接**授权。将 `tools/muse-product-access/settings.example.json` 复制到仓库外私有位置，填入非秘密ID，保留 `mode: fixture` 和 `serviceTokenHeader: ""`。标准认证模式优先；单Header备用模式见 [Muse说明](../MUSE_CONNECTOR_SETUP.md)。

运行：

```powershell
& C:\jc-local-system\tools\muse-product-access\Setup-JC-Muse-Credentials.ps1 -SettingsFile '<私有settings.json绝对路径>'
```

脚本会要求明确的对应模式确认短语，然后逐项隐藏输入 Gateway随机密钥、Cloudflare只读API token、Service Token Client ID/Secret和专用Tunnel凭据JSON。fixture模式自动生成本机模拟内部token，不询问生产token。用可信密码管理器产生至少32字符独立随机Gateway密钥，安全输入Muse凭据库及本机隐藏提示，不能粘贴到聊天。

之后双击Start，等READY，再按Muse说明完成5件模拟商品验收；Muse汇报后检查仍READY，再由用户手动Stop。**模拟成功并获得首次真实连接批准后**，才设置 `mode: production`，再次运行Setup并隐藏输入现有 `JC_BOT_PRODUCT_READER_TOKEN`。不要改 `.env.local`。生产模式还要求3847已按独立发布流程部署v2受限读取代码；本次开发不自动部署或重启正式服务。

## 开发验证与故障处理

```powershell
node --test tools/muse-product-access/tests/gateway.test.mjs tools/muse-product-access/tests/fixture.test.mjs
powershell.exe -NoProfile -File tools/muse-product-access/tests/windows-lifecycle.ps1
node node_modules/vitest/vitest.mjs run --config vitest.integration.config.ts tests/integration/bot-product-api.test.ts
# 仅已授权的本机正式只读核验：只输出计数和验收结果，不输出商品或秘密
node node_modules/tsx/dist/cli.mjs tools/muse-product-access/verify-local-read.ts
```

Windows生命周期测试在独立TEMP配置目录运行，仅启动模拟Node子进程；不启动实际Tunnel。使用真实Job Object和与生产Guardian共享的监督循环，验证超过3小时的模拟会话状态、手动Stop、Node故障、陈旧心跳、Guardian强杀均正确清理后代，且无关进程存活。网关使用可控时钟证明15分钟、30分钟、3小时及一天后仍可用；无需长时间占用正式服务。只做无开机注册检查及新进程不恢复连接验证，未真正重启电脑或测试硬件睡眠。

本机正式只读核验脚本限5件当前三小时内合格商品，通过API与Gateway比对，前后核对DB/WAL、图片及`.env.local`内容/大小/mtime指纹；旧API缺少v2策略确认会立即拒绝。此脚本本轮未针对正式3847运行，不是Muse验收。隔离API测试已验证时间边界、修复/售价修改不续期、拆分来源、不可信关系和全部五GET路径。

Start失败时不重启JC、不删除占用进程、不降低认证。检查凭据/ACL、3851占用、Service Auth唯一策略、AUD/teamName、专用Tunnel是否已连接、DNS冲突以及JS运行时可用性。日志不能复制真实凭据或产品数据。同一问题/方向失败三次即停止，报告首个失败点、三次证据、阻碍与最小修复步骤。临时目录保留敏感残留时运行Stop清理；不能使用递归清理整个工作区。

启动诊断使用 `tools/muse-product-access/diagnostic-codes.json` 的固定阶段/错误码白名单。Node 仅发送允许的安全码；Guardian 限量接收并再次校验，保存到受当前用户/SYSTEM ACL 保护的 `%LOCALAPPDATA%\JC Local System\muse-product-access\last-failure.json`。Start 显示 `BLOCKED: 阶段:错误码`。任意大写字符串、原始异常、HTTP响应体和 cloudflared stderr 都不会写入该文件。`last-result.txt` 仍只使用原有 `ERROR` / `STOPPED` 语义；取得新会话锁后清除旧结果，成功 READY 不遗留上次失败。Stop 保留最后安全失败码供调查，下一次启动清除。

诊断离线回归：`node --test --test-concurrency=1 tools/muse-product-access/tests/*.test.mjs`，以及 `powershell.exe -NoProfile -File tools/muse-product-access/tests/diagnostics.ps1`。真实 Start/Guardian 测试使用独立 TEMP DPAPI 配置、模拟 Cloudflare 与模拟 Tunnel 子进程，覆盖初始化、预检、启动、异常退出、认证探测、凭据泄露防护和进程清理。不得把测试通过视为真实公网连接已通过。

AUTH_PROBE 启动顺序：cloudflared 进程创建成功后，最多等待20秒，通过只读 Cloudflare 预检确认指定本机管理 Tunnel 为 healthy 且有有效连接记录，同时通过私有 IPC 核对 Gateway 仍监听。等待超时返回 `TUNNEL_READINESS:TUNNEL_READY_TIMEOUT` 并关闭本次进程。每次公网探测前再次核对云端状态，只有原认证探测全部通过才 READY；530/401/403 等均不能代替正向400。正向400还必须有对应 Gateway 请求已到达、JWT PASS、Key PASS 的本机证据。

逐次结果写入同一受 ACL 保护目录的 `last-probe.json`（最多32条），以及 `evidence/<sessionId>/probe-events.jsonl`。记录固定状态、HTTP码、UTC与单调耗时、JWT子条件及签名执行状态、快照序号与worker应用ACK。一次性关联标记仅在内存和探测 Header 中使用，不参与认证、不落盘、不转发到商品上游。没有增加公网接口或改变任何 GET 路径。旧版没有记录的状态不能从停止后的请求结果推算。

每轮复核只获取一份完整安全快照，确认worker已应用对应序号后才探测。旧、重复、迟到和过期快照不能覆盖新快照或重置新鲜度。Guardian在会话启动前记录允许源码的版本/哈希和运行工具版本，结束时再次核对；不记录凭据哈希。完整实现、证据边界和离线验证见 [安全诊断与信任快照修复](MUSE_DIAGNOSTICS_RELEASE.md)。

技术依据：[Cloudflare本地配置](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/local-management/configuration-file/)、[Protect with Access](https://developers.cloudflare.com/tunnel/reference/origin-parameters/)、[Service Token API](https://developers.cloudflare.com/api/resources/zero_trust/subresources/access/subresources/service_tokens/methods/get/)。
