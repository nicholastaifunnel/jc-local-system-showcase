# JC Local System V1

本地单机运行的 JC 商品管理系统。无需 Supabase、无需 Vercel、无需登录。

## 系统要求

- Windows 10/11
- Node.js LTS（v20 或 v22）
- 现代浏览器（Chrome / Edge）

## 安装

1. 双击运行 `install.bat`
2. 等待依赖安装和数据库初始化完成

## 启动

1. 双击运行 `start-jc-local.bat`
2. 系统会自动启动本地服务并打开浏览器
3. 默认地址：http://localhost:3847

## 停止

双击运行 `stop-jc-local.bat`

## 数据保存位置

所有业务数据保存在项目目录下的 `data/` 文件夹：

| 内容 | 路径 |
|------|------|
| 数据库 | `data/jc-local.db` |
| PDF 原件 | `data/files/pdfs/` |
| 商品图片 | `data/files/images/` |
| 海运 Excel | `data/files/shipments/` |
| 导出文件 | `data/exports/` |
| 数据库备份 | `data/backups/db/` |
| 完整备份 | `data/backups/full/` |
| 日志 | `data/logs/` |

**重要：请勿将 `data/` 目录放入 OneDrive 或其他云同步文件夹。** SQLite 数据库在同步目录中可能损坏。

## 页面导航

1. **控制台** — 统计概览与快捷入口
2. **商品导入** — 选择父文件夹，按子文件夹导入 PDF + 图片
3. **短名优化** — DeepSeek 一键生成直播短名
4. **商品池** — 查看和编辑商品
5. **海运** — 导入海运 Excel、匹配 Tracking
6. **点货** — 填写商品编号、确认收货数量
7. **导出** — 生成 Live_Import Excel + 图片 ZIP
8. **PDF 资料库** — 管理原始 PDF
9. **设置** — 汇率、DeepSeek、备份等

## DeepSeek 配置

在「设置」页面填写 API Key。仅短名优化需要网络，其余功能可离线使用。

## 备份

- 每天首次启动自动备份数据库
- 可在设置页面手动「立即备份数据库」或「建立完整备份」
- 商品图片默认保留 3 个自然月后自动清理（PDF 永久保留）

## 开发命令

```bash
npm run dev          # 开发模式 (端口 3847)
npm run build        # 生产构建
npm run test         # 单元测试
npm run test:integration  # 集成测试
npm run verify       # 完整验证
```

## 版本

JC Local System V1.0.0
