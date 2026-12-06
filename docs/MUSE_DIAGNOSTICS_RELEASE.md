# Muse 安全诊断与信任快照修复

document_status: current
authority: 当前 Gateway 源码及隔离回归；不代表 Muse Connector 或真实公网认证已经通过

## 完整修复范围

- Node、Guardian 与 Start 共用固定阶段/错误码白名单。只保留首个允许的安全失败码，继续关闭所属进程；外部认证失败仍返回通用401。原始异常、cloudflared stderr、JWT、payload、Header、密钥及商品内容不进入诊断。
- 指定 Tunnel 的健康连接等待有20秒硬上限，同时检查 Gateway 监听与子进程存活。所有 Cloudflare 安全预检保留；超时或子进程退出不能跳过认证探测。
- JWT 检查保留原有顺序和全部接受条件。内部原因码区分缺失、格式、解析、算法、kid、公钥导入、Issuer、Client ID、AUD、有效期与签名；未执行为 NOT_REACHED，缺少历史证据为 UNKNOWN。Client ID 严格比较，不做字符串修正。
- 每轮只获取一份完整安全快照，包含 JWKS、Service Token 有效期和 Tunnel 健康状态。worker 实际应用后必须返回相同序号的 ACK，随后才发起对应探测。定时复核不再重复读取、反向应用旧快照。
- supervisor 和 worker 拒绝旧、重复、迟到或过期快照。快照新鲜度从读取开始计算，应用时扣除耗时，不能通过重放延长原60秒安全监督期限。
- Cloudflare 预检失败、快照应用失败、公网认证探测失败使用各自阶段；不能把未到达 JWT 的失败标记成 JWT 拒绝。

## 运行证据与成功判定

Guardian 在 Node 会话启动前记录会话UUID、UTC、Git提交、固定允许的22份源码SHA256及Node/cloudflared版本。结束清理时再次核对源码；崩溃或断电缺失的结束状态保持 UNKNOWN。源码哈希不含配置或凭据，也不是不可变执行环境的证明。

私有证据目录为 `%LOCALAPPDATA%\JC Local System\muse-product-access\evidence\<sessionId>\`，仅当前用户与SYSTEM可访问。每次探测记录开始/完成UTC、单调耗时、快照序号及应用确认、HTTP状态、Gateway到达、Key/JWT结果、固定JWT子条件与签名执行状态。开始事件先落盘，未完成记录保持空结束时间。`last-probe.json`保留最近32条，`probe-events.jsonl`按会话保留完整脱敏事件。

正向探测必须同时满足HTTP400、对应请求已到达Gateway、监听READY、Key PASS及JWT PASS；JWT PASS要求签名实际验证通过。无凭据、错误Service Token和缺Key检查仍必须拒绝。通过本机客户端的公网验证不等于 Muse Connector 已验收。

`last-result.txt` 继续使用原有 ERROR / STOPPED 语义。新会话取得锁后清除旧失败状态。Guardian、Job Object、手动停止、故障关闭、无自动恢复、180分钟商品窗口、请求超时与限流均保留。fixture仅使用独立内存合成服务，不调用3847，也不回退到正式商品。

## 离线验证

相关命令：

```powershell
node --test --test-concurrency=1 tools/muse-product-access/tests/*.test.mjs
powershell.exe -NoProfile -File tools/muse-product-access/tests/diagnostics.ps1
powershell.exe -NoProfile -File tools/muse-product-access/tests/runtime-evidence.ps1
powershell.exe -NoProfile -File tools/muse-product-access/tests/windows-lifecycle.ps1
```

覆盖固定安全码与泄露canary、JWT子条件、464组旧/新接受判定对照、实际Gateway合成密钥轮换、B不被旧A覆盖、快照延迟/失败/过期/乱序/丢ACK、25个Windows隔离场景、手动停止与所属进程清理、无关进程保留和证据ACL。缺陷复现用例已改为断言修复后不会回退。

测试仅使用临时合成资料、模拟Cloudflare响应和模拟Tunnel进程。真实运行日志、凭据、商品资料、审核ZIP和历史调查材料只保留在本机，不随本次修复提交。此前第三次真实JWT失败原因仍为 UNKNOWN；新增合成结果和后续运行结果不能补写历史证据。
