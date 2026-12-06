# JC Local System — DeepSeek 短名生成失败报告

## 测试时间

2026-07-09 16:24–17:12 (UTC+8)

## 正式环境

| 项目 | 值 |
|------|-----|
| URL | `http://localhost:3847/short-names` |
| 数据库 | `C:\JC-Local-System\data\jc-local.db` |
| 数据目录 | `C:\JC-Local-System\data`（无 `JC_LOCAL_DATA_ROOT` 覆盖） |
| 备份 | `data-backup-before-deepseek-fix-20260709-162439` |

## 用户看到的现象

- 待处理商品：9 条
- 点击「一键生成全部」
- 成功：0 条，失败：9 条
- 商品全部留在待处理列表
- 页面未显示具体失败原因

## 正式设置检查（遮罩）

| 设置项 | 状态 |
|--------|------|
| API Key | **已配置** |
| API Key masked | `sk-****c1a5` |
| Key 长度 | 35 |
| 前后空格 | 无 |
| 模型 | `deepseek-v4-flash` |
| Endpoint | `https://api.deepseek.com`（服务端固定） |
| Prompt | 已配置（307 字符） |

## 后端真正错误

对真实商品（ID 1）调用 DeepSeek 时：

| 字段 | 值 |
|------|-----|
| HTTP 状态 | 200 |
| `finish_reason` | `length` |
| `message.content` | **空字符串** |
| `message.reasoning_content` | 243 字符（推理占满 token） |
| 保存到 DB 的错误 | `返回内容为空` |

简单测试商品（透明收纳袋）可成功；**长名称真实商品**因 `max_tokens: 180` 不足，`deepseek-v4-flash` 推理模型把 token 耗在 `reasoning_content`，最终 `content` 为空。

## 根本原因

1. 用户配置 **推理型模型** `deepseek-v4-flash`
2. 旧代码 `max_tokens: 180` 对推理模型过小
3. 旧代码 **只读 `content`**，忽略 `reasoning_content` 中的 JSON
4. 解析为空 → 全部记为「返回内容为空」
5. 前端未展示 API 返回的共同失败原因

**不是** API Key 缺失、不是正式库读错、不是隔离测试 data 污染。

## 为什么自动化测试之前没发现

- 单元测试使用短商品名和 mock 响应
- Mock 直接返回 `content` 字段，未模拟 `deepseek-v4-flash` 的 `reasoning_content` + `finish_reason: length` 组合
- 未用正式 9 件长名称商品做真实 API 回归

## 修复内容

1. **`maxTokensForModel()`** — 推理模型使用 1024 tokens
2. **`extractAssistantText()`** — `content` 为空时从 `reasoning_content` 提取 JSON
3. **中文 HTTP/网络错误映射**（401/429/404/超时）
4. **API Key trim**；模型空时默认 `deepseek-chat`
5. **批量 API 每批 5 件**，返回 `remaining` + `commonFailureReason`
6. **无 API Key 时不发请求**，返回 `skipped: true`
7. **短名页**显示共同失败原因与批次进度

## 设置连接测试（正式 3847）

```
POST /api/settings/test-deepseek
商品：透明收纳袋家用衣物整理袋 / 蓝色 / 大号
结果：成功 → 收纳袋 | 蓝色 | 大号
```

## 9 件真实商品重测结果

| 指标 | 结果 |
|------|------|
| 第 1 批（5 件） | 成功 4，失败 1（截断，后重试成功） |
| 第 2 批（4 件） | 成功 5，失败 0 |
| **最终待处理** | **0** |
| **最终已完成** | **9** |
| 商品池短名 | 9/9 已显示 |

## Regression Tests

| 测试文件 | 覆盖 |
|----------|------|
| `tests/unit/deepseek.test.ts` | Key 缺失、trim、401/429、超时、reasoning 回退、空内容 |
| `tests/integration/short-names-generate.test.ts` | 无 Key 跳过、每批 5 件、已完成不重复处理 |

## 验证命令

| 命令 | 结果 |
|------|------|
| npm run lint | PASS |
| npm run typecheck | PASS |
| npm run test | PASS（82） |
| npm run test:integration | PASS（19） |
| npm run test:e2e | PASS（10） |
| npm run build | PASS |
| npm run verify | PASS |

## Git

- **Commit：** `待提交`
- **Push：** 未 push（无 remote）

## 最终结论

**PRODUCTION DEEPSEEK PASS**
