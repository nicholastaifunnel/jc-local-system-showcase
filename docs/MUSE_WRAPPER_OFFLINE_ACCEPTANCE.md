# Muse fixture 自动调用包装器：离线验收

document_status: current
authority: 本轮 Windows PowerShell 5.1 隔离验收；不构成真实公网启动授权

## 固定调用方式

以后另行获准启动时，复用已经落盘并通过测试的文件：

```powershell
powershell.exe -NoProfile -NonInteractive -File "C:\jc-local-system\tools\muse-product-access\Invoke-JC-Muse-Fixture.ps1"
```

本轮只保存调用方式，没有运行真实连接。包装器返回 READY 仅代表现有启动链完成安全检查，不代表五组商品路由或 Muse Connector 已验收。成功时保留原 Guardian 监督及会话，仍使用现有 Stop 手动停止；失败或超时只清理本操作所属进程，不自动重试。

包装器源码与路径字面量全部为 ASCII，无需依赖 Windows PowerShell 5.1 的默认编码；文件逐字节验证没有非ASCII内容。没有 cmd.exe 转发、ExecutionPolicy Bypass、全局编码/PATH/区域或执行策略变更。中文快捷入口原样保留。测试也从包含空格的目录及不同工作目录调用字节完全相同的包装器。

## 上轮故障证据

上轮实际 `run-once.ps1` 为6322字节、无UTF-8 BOM，包含中文CMD路径。PS5.1解析后的路径不存在，而实际中文快捷入口存在；该入口内容仅调用英文 Start 脚本并 pause。原脚本、原始报告及历史诊断均保留，没有修写旧结果。第三次历史JWT根因继续 UNKNOWN。

新包装器直接调用同目录 `Start-JC-Muse-Access.ps1`，使用独立参数、显式工作目录和隐藏窗口。DPAPI配置只在进程内检查 fixture 及既有批准记录；不重录、修改或输出凭据。正式 Start、Guardian、Cloudflare预检、JWT、Key、快照算法、Tunnel就绪等待和限流逻辑继续执行。

## 最小诊断关联修改

正式 Start 原先在 Guardian 退出后读取共享 `last-failure.json`，没有本轮会话证明。本轮只补充操作关联：

- 包装器在调用入口前生成 operationId 与私有操作记录；手动使用 Start 时由 Start 建立同样的操作记录。每个 operationId 只允许一次入口声明。
- Guardian 创建本轮会话后明确写入 operationId/sessionId 与自身PID/创建时间的绑定。操作诊断和会话证据必须同时匹配这两个标识。
- Start 与包装器不以共享 last-* 文件、目录新增、mtime或内容相同判定本轮根因。入口失败且没有新会话时，结果为 LOCAL_LAUNCH_WRAPPER、NOT_CREATED，JWT和签名为 NOT_REACHED。
- 原共享诊断在操作开始时保存到私有 history 副本，再由 Guardian 按既有流程更新兼容视图。保留旧证据，而非删除旧证据来制造关联。
- 操作取消标记传给正式链路；超时清理核对所属进程句柄/PID创建时间和会话目录。没有按进程名批量结束其他会话。

操作资料位于 `%LOCALAPPDATA%\JC Local System\muse-product-access\operations\<operationId>\`，仅当前用户及SYSTEM可访问。只投影固定状态、原因码、会话标识、退出码及包装器源码哈希；不保存原始stdout/stderr、JWT、payload、Header或凭据哈希。Guardian的允许源码清单增加包装器本身，现共23份源码。

## 验证与交付版本

实际测试包装器SHA256：

`b00e3d1e334c467c3d3c92eb1637884c921ef9ab7426c58acd86ba36bec932ed`

9个包装器场景在Windows PowerShell 5.1通过：入口不存在、历史失败存在而本轮入口退出17、入口挂起超时、production拒绝、Cloudflare预检拒绝、本轮JWT失败、原始异常/输出秘密canary脱敏、Tunnel未就绪时包装器超时并清理、模拟READY后手动停止。额外验证跨operationId/sessionId诊断拒绝、ACL、无关哨兵进程存活及脚本哈希一致。

原有58项Node回归全部通过（包含25个Windows隔离启动场景）；PowerShell诊断、运行证据和生命周期三组全部通过，新增测试的ESLint及定点diff检查通过。JWT、信任快照、Cloudflare、worker/session及现有Stop代码与已提交版本一致。

前三个入口边界场景使用字节相同的包装器副本及缺失/合成英文入口。其余场景直接执行仓库内真实包装器和正式Start/Guardian/worker，Cloudflare响应及Tunnel进程由现有隔离替身替换。真实3847完全不访问；cloudflared仅允许版本采集，实际Tunnel run被替换。

相关测试命令：

```powershell
node --test --test-concurrency=1 tools/muse-product-access/tests/wrapper.test.mjs
node --test --test-concurrency=1 tools/muse-product-access/tests/windows-startup.test.mjs
powershell.exe -NoProfile -File tools/muse-product-access/tests/diagnostics.ps1
powershell.exe -NoProfile -File tools/muse-product-access/tests/runtime-evidence.ps1
powershell.exe -NoProfile -File tools/muse-product-access/tests/windows-lifecycle.ps1
```

完整结果、历史原件保全及工作区校验保存于本机私有 `wrapper-closeout-20261009` 验收目录。本轮不commit/push，真实会话、真实Tunnel及真实HTTP探测均为0。原有dirty/untracked保留，正式资料不变；不会复用上轮授权重试。
