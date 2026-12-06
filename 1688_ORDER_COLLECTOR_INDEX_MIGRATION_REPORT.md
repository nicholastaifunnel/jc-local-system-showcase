# 1688 Order Collector 系统订单索引迁移报告

## 1. 版本与交付

1. 开始 HEAD：`f8eab84`
2. 实现完成 HEAD：`8661070`
3. 实现 Commit：`8661070 refactor: move system order index to collector data`
4. 报告 Commit：由 `docs: record system order index migration` 单独提交
5. Branch：`master`
6. Push：未执行

## 2. 原实现审计与 Source of Truth

7. 实际旧索引文件名：`.jc-system-order-index.json`
8. 实际旧索引路径：`C:\Users\HP\Desktop\JC SYSTEM 订单\系统订单\.jc-system-order-index.json`
9. 实际新索引路径：`C:\jc-local-system\data\1688-order-collector\.jc-system-order-index.json`
10. 格式：UTF-8 JSON；`schemaVersion = 1`
11. 迁移前索引大小：15,048 bytes
12. 迁移前及迁移后 SHA256：`319C3109B96A94D46603B17062109BEB09CFA6706FA2C0BF6EACE21B1B449D3B`
13. 迁移备份：
    `C:\jc-local-system\data\1688-order-collector\backups\system-order-index-migration-2026-07-26T15-48-09-680Z-319C3109B96A.json`
14. 备份 SHA256 与旧索引、新索引完全相同。
15. 永久编号状态的主要 Source of Truth 是 Collector 私有索引；Collector DB 的
    `system_order_allocations` 保存订单号、系统订单编号、文件夹名称、完成状态和
    fingerprint 的长期映射，并在启动时与索引交叉验证。
16. `processed_order_history` 独立负责永久去重，不代替编号索引。本次真实资料中为 0 行。
17. 系统订单目录扫描只用于核对已存在/已移动文件夹和 pending 恢复，不再以目录最大编号决定
    永久 sequence。

## 3. 实现与安全规则

18. 新增共享索引模块，集中负责路径约束、schema 解析、数据库一致性检查、原子写入、迁移、
    冲突阻断和数据库恢复。
19. 索引路径只允许为配置根目录的固定直接子文件；拒绝相对路径、UNC 路径、根目录和跨目录路径。
20. 原子写入流程：同目录唯一 `.tmp` → 写入 → `fsync` 文件 → 关闭 → 大小检查 →
    原子 rename → 尽力 `fsync` 目录。
21. 正式迁移流程：验证旧索引与 DB → 原子写备份 → 验证备份 bytes → 原子写新索引 →
    重新读取并验证 bytes/SHA/schema/allocation → 最后才删除旧索引。
22. 新旧索引同时存在且 bytes 完全一致：验证、备份后移除冗余旧索引。
23. 新旧索引内容不同：抛出 `SYSTEM_ORDER_INDEX_CONFLICT`，不合并、不选较大编号、不发布订单。
24. 索引损坏或与 DB allocation 不一致：阻断启动/发布，不自动重置为 1。
25. 两个索引都不存在但 DB 有 allocation：从 DB 安全重建私有索引。
26. 两个索引和 DB allocation 都为空：保持真正从零状态，下一笔为 `系统订单 1`。
27. 存在 pending 发布目录或编号锁时，不执行旧索引迁移。
28. 输出目录稳定空闲时只允许 `系统订单 N` 文件夹；索引、备份、DB、metadata 和日志不写入该目录。
29. 编号发布期间原有短暂 pending 和 sequence lock 规则保持；成功或失败后按原有恢复逻辑处理。
30. 普通 `reset:data` 保留私有索引、allocation、processed history 和 sequence。
31. `reset:zero` dry run 显示内部索引存储类型并校验索引/DB；明确确认后删除新旧索引、
    allocation、processed history 和 sequence，并验证无残留。
32. 首页“打开系统订单文件夹”仍打开原输出根目录；订单详情中已移动文件夹仍回退打开原根目录。
33. UI 高级诊断只显示“索引存储：Collector内部资料”，不显示私有索引完整路径。

## 4. 正式迁移证据

34. 迁移前 next number：`54`（`lastAllocatedNumber = 53`）
35. 迁移后 next number：`54`（`lastAllocatedNumber = 53`）
36. allocation：迁移前 53；迁移后 53
37. processed history：迁移前 0；迁移后 0
38. orders：迁移前 62；迁移后 62
39. runs：迁移前 2；迁移后 2
40. run queue：迁移前 53；迁移后 53
41. 输出根目录中的 `系统订单 N` 数量：迁移前 0；迁移后 0
42. 输出根目录迁移前只有旧索引；迁移后为空。
43. 旧索引已删除；新索引存在、可读、健康；备份存在且字节一致。
44. 系统订单 PDF、图片和文件夹：未修改、未移动、未删除。
45. 真实只读启动验收：Collector 状态 `COMPLETED`、`runActive = false`、next 54、
    allocated 53、订单列表 62 笔、索引健康、旧索引不存在。
46. 页面确认全部已搬走的系统订单仍显示“文件夹已移动”；首页按钮和详情 fallback 均打开原输出根目录。
47. 验收期间未点击开始收集、测试收集、只扫描、Retry、忽略或 reset。
48. 验收结束后 Collector 已关闭，端口 3858 已释放。

## 5. 自动测试与回归

- Collector lint：PASS
- Collector typecheck：PASS
- Collector build：PASS
- Collector Unit：17 files / 196 tests PASS
- Collector Integration：5 files / 88 tests PASS
- Collector Playwright：14 tests PASS
- 主系统导入 smoke：3 files / 17 tests PASS
- `git diff --check`：PASS

覆盖的关键场景包括：

- 旧索引原子迁移、bytes/SHA 保持、备份；
- 写入、fsync、rename、验证失败时保留旧索引；
- 新旧一致清理、冲突阻断；
- 私有索引单独启动；
- 输出根目录为空或全部订单文件夹搬走后继续递增；
- 不以裸目录最大编号重定 sequence；
- 普通 reset 保留索引；
- zero reset 删除新旧索引并回到 `系统订单 1`；
- allocation、moved folder、失败订单、重复订单、pending/crash recovery；
- 首页文件夹按钮、详情 moved fallback、桌面与手机布局。

## 6. 数据库证据

### JC 正式数据库

- 路径：`C:\jc-local-system\data\jc-local.db`
- 前后 size：4,239,360 bytes
- 前后 mtime UTC：`2026-07-25T13:52:29.6729859Z`
- 前后 SHA256：`7691836C6FB7D0EFEB41B491ED94C4C77FA570EAB88E24D97D4B2BFB58409028`
- Migration max：17
- `integrity_check`：`ok`
- foreign key errors：0

### Collector DB

- 路径：`C:\jc-local-system\data\1688-order-collector\collector.db`
- 前后 size：1,163,264 bytes
- 前后 mtime UTC：`2026-07-25T09:22:38.7240770Z`
- 前后 SHA256：`65E3E452D1A52433D53D0B6B7536BD075342AD76943B7E0B780E71D11A52F112`
- `integrity_check`：`ok`
- foreign key errors：0
- 业务记录、allocation、processed history 均未改变。

## 7. 明确边界与最终状态

- SYSTEM ORDER INDEX IS STORED IN COLLECTOR PRIVATE DATA
- SYSTEM ORDER OUTPUT ROOT CONTAINS ORDER FOLDERS ONLY
- USERS MAY MOVE ALL SYSTEM ORDER FOLDERS FOR MANUAL IMPORT
- MOVING ALL ORDER FOLDERS DOES NOT RESET THE SEQUENCE
- AN EMPTY OUTPUT ROOT DOES NOT RESET THE SEQUENCE
- NORMAL RESET PRESERVES THE SEQUENCE
- ZERO RESET RETURNS TO 系统订单 1
- EXISTING ALLOCATIONS WERE PRESERVED
- PROCESSED HISTORY WAS PRESERVED
- SYSTEM ORDER FILES WERE NOT MODIFIED
- HOME FOLDER ACTION IS UNCHANGED
- ORDER DETAIL FOLDER FALLBACK IS UNCHANGED
- OLDEST-FIRST IS UNCHANGED
- SEVEN-DAY FILTER IS UNCHANGED
- IMAGE RULES ARE UNCHANGED
- PDF RULES ARE UNCHANGED
- REVIEW AND RETRY ARE UNCHANGED
- JC LOCAL SYSTEM IS UNCHANGED
- PRODUCTION JC DATABASE WAS NOT MODIFIED
- NO REAL COLLECTION
- NO RESET
- NO REAL JC IMPORT
- GOOGLE SHEETS UNCHANGED
- FORMAL EXPORT UNCHANGED
- HOTSNET UNCHANGED
- NO MIGRATION
- NOT PUSHED

最终状态：`READY_FOR_USER_MOVABLE_SYSTEM_ORDER_FOLDERS`
