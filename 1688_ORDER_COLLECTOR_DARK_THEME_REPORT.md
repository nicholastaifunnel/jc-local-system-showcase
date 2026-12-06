# 1688 Order Collector 深色主题与桌面快捷方式验收报告

## 1. 交付结论

本轮已完成独立 1688 Order Collector 的最终视觉收尾：

- Collector 已改为与 JC Local System 一致的单一深色主题。
- 页面结构、三块总览、按钮位置、订单表、移动端卡片、详情抽屉和高级诊断布局保持不变。
- 只执行了用户批准的四项文字精简。
- 已建立并真实验证 Windows 桌面快捷方式。
- 未执行真实扫描、收集、重试、忽略、归零或订单下载。
- 未修改正式 JC 功能、正式数据库、Google Sheets、Formal Export 或 Hotsnet。

真实开始 HEAD：

`5abde2f` - `docs: record standalone collector rollback`

视觉实现提交：

`187aa52` - `style: match collector with JC dark theme`

## 2. JC 主题事实来源

主题颜色来自现有 JC Local System 的：

`app/globals.css`

Collector 复用的主要颜色如下：

| 用途 | JC 颜色 |
|---|---|
| 页面背景 | `#07101f` |
| 顶部深色背景 | `#060d19` |
| 卡片背景 | `#101b2e` |
| 提升层背景 | `#142238` |
| 输入及内层背景 | `#0b1628` |
| Hover | `#172842` |
| Selected | `#102b4d` |
| 细边框 | `#1a2b43` |
| 默认边框 | `#263a55` |
| 强边框 | `#3a5576` |
| 主文字 | `#e7edf5` |
| 次文字 | `#a9b8ca` |
| 弱文字 | `#75869d` |
| Disabled | `#516177` |
| 主操作蓝 | `#2f7ddf` |
| Success | `#4ea77a` |
| Warning | `#d29b45` |
| Danger | `#c6535b` |

未引入新 UI framework、主题依赖、主题切换或新的布局系统。

## 3. 指定文字精简

只修改了以下内容：

1. 删除标题下方：
   `独立工具 · 用户主动启动 · 不会自动写入 JC 正式系统`
2. 普通 `COMPLETED` 且下方内容精确等于：
   `最近 7 天收集已经结束。`
   时隐藏重复的下方提示。
3. 订单数量改为：
   `59 笔｜表格：最新优先｜收集：最旧优先`
4. `高级资料与诊断` 改为：
   `高级诊断`

以下提示仍保持可见：

- `COMPLETED_WITH_REVIEW`
- `COMPLETED_WITH_EXCEPTIONS`
- `PAUSED`
- `LOGIN_REQUIRED`
- `LOGIN_EXPIRED`
- 验证码、失败、排序异常、分页异常和系统订单编号警告

## 4. 结构与行为冻结

本轮没有修改：

- Collector API 路由
- 1688 登录、扫描、收集或状态机
- 7 日范围、分页 100 条、安全缓冲页
- 最新到最旧扫描与最旧到最新收集
- 候选订单筛选
- 图片下载、图片序号及图片格式
- PDF 打印页、PDF 生成和 PDF 验证
- 系统订单编号、永久已处理记录
- 暂停、恢复、重试、人工忽略
- reset:data 或彻底归零
- Collector 数据库 schema
- 正式 JC importer

## 5. 桌面快捷方式

已创建：

`C:\Users\HP\Desktop\1688 已发货订单收集器.lnk`

验证结果：

| 字段 | 实际值 |
|---|---|
| Target | `C:\jc-local-system\tools\1688-order-collector\start-1688-collector.bat` |
| Working directory | `C:\jc-local-system\tools\1688-order-collector` |
| Description | `1688 已发货订单收集器` |

实现说明：

- 快捷方式只指向现有启动 bat。
- 没有建立第二套启动逻辑。
- 安装脚本不接受外部路径参数。
- 使用 Windows Unicode Shell Link 接口，确保中文名称和描述正确保存。
- `.lnk` 位于桌面，没有加入 Git。

真实启动验证：

- 已使用该桌面快捷方式启动 Collector。
- `http://127.0.0.1:3858/api/health` 返回成功。
- 管理页面可正常打开。
- 验收后 Collector 和浏览器已关闭。
- 端口 `3858` 已释放。
- 无活动 Collector 或 Chromium profile 锁。退出进程留下的旧 PID marker 会由现有 stale-lock guard 在下次启动时安全识别，不代表活动锁。

## 6. 自动化验证

Collector 完整 verify：

- lint：PASS
- typecheck：PASS
- unit：15 个测试文件，167 项 PASS
- integration：4 个测试文件，79 项 PASS
- Playwright：12 项 PASS
- build：PASS
- `git diff --check`：PASS

新增或加强的验证覆盖：

- JC 深色 token
- 深色页面、面板、按钮、表格、Dialog、诊断区
- 主按钮、Disabled、Hover 和 Focus
- 三块主面板数量不变
- 响应式断点不变
- 普通完成只保留一处完成信息
- 需检查、暂停、登录等待和登录失效提示继续显示
- 订单数量简化文字
- 桌面快捷方式固定 Target、Working directory 和 Description
- 任意快捷方式路径参数被拒绝

主系统相关 smoke：

- Unit：4 个测试文件，23 项 PASS
- Integration：2 个测试文件，8 项 PASS
- 正式手动 subfolder import、PDF parser、数字图片映射及独立 Collector rollback 边界通过

## 7. 真实只读视觉验收

真实 Collector 管理页使用现有 59 笔资料，只执行页面读取和本地 UI 展开：

- `1920x1080`：PASS
- `1366x768`：PASS
- `1024x768`：PASS
- `390x844`：PASS

检查项目：

- 页面无整体横向溢出
- 可见按钮未超出视口
- 桌面表头保持单行
- 1024 宽度维持原有两列加整行系统订单结构
- 390 宽度维持移动端卡片结构
- 高级诊断默认折叠且深色显示正常
- 详情 Dialog 居中、背景和遮罩正常
- 完整订单号与诊断文字可读
- 普通完成的下方重复提示已隐藏
- 订单数量显示为：
  `59 笔｜表格：最新优先｜收集：最旧优先`

视觉截图保存在忽略的：

`output/playwright/`

截图没有加入 Git。

## 8. 正式数据库保护

正式数据库：

`C:\jc-local-system\data\jc-local.db`

开始与结束完全一致：

| 项目 | 开始 | 结束 |
|---|---:|---:|
| Size | `4,239,360` | `4,239,360` |
| mtime UTC | `2026-07-25T13:52:29.6729859Z` | `2026-07-25T13:52:29.6729859Z` |
| SHA256 | `7691836C6FB7D0EFEB41B491ED94C4C77FA570EAB88E24D97D4B2BFB58409028` | 相同 |
| Migration max | `17` | `17` |
| integrity_check | `ok` | `ok` |
| foreign_key_check | `0` | `0` |

## 9. Git 范围

视觉实现提交只包含 6 个本任务文件：

- `tools/1688-order-collector/src/ui.ts`
- `tools/1688-order-collector/install.bat`
- `tools/1688-order-collector/install-desktop-shortcut.ps1`
- `tools/1688-order-collector/tests/unit/ui.test.ts`
- `tools/1688-order-collector/tests/unit/desktop-shortcut.test.ts`
- `tools/1688-order-collector/tests/e2e/collector.spec.ts`

所有既有 dirty、untracked、数据库、截图、输出资料和桌面 `.lnk` 均未进入该提交。

## 10. 最终状态

- COLLECTOR DARK THEME APPLIED
- JC DARK COLOR SYSTEM REUSED
- COLLECTOR STRUCTURE UNCHANGED
- COLLECTOR BUTTON LAYOUT UNCHANGED
- ORDER TABLE LAYOUT UNCHANGED
- MOBILE LAYOUT UNCHANGED
- HEADER SUBTITLE REMOVED
- COMPLETED DUPLICATE MESSAGE REMOVED
- ERROR AND PAUSE MESSAGES PRESERVED
- ORDER COUNT TEXT SIMPLIFIED
- ADVANCED DIAGNOSTICS RENAMED
- DESKTOP SHORTCUT CREATED
- SHORTCUT TARGETS EXISTING START BAT
- NO SECOND STARTUP LOGIC ADDED
- SHORTCUT NOT COMMITTED
- REAL COLLECTOR UI READ-ONLY VISUAL CHECK PASSED
- NO REAL 1688 COLLECTION EXECUTED
- NO REAL 1688 DOWNLOAD EXECUTED
- PRODUCTION JC DB UNCHANGED
- JC IMPORTER UNCHANGED
- GOOGLE SHEETS UNCHANGED
- FORMAL EXPORT UNCHANGED
- HOTSNET UNCHANGED
- NO MIGRATION
- NOT PUSHED
- READY_FOR_USER_DARK_COLLECTOR_DESKTOP_LAUNCHER
