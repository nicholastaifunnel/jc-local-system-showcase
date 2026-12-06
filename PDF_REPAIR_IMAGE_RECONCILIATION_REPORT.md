# PDF 重新读取／修复图片自动重扫与安全补绑报告

日期：2026-07-13
结论：功能实现 PASS；正式图片补绑未执行；正式数据最终逻辑状态 PASS。

## 1. 问题

历史订单的商品可能已由 PDF 重新读取建立，但当时没有把同目录图片重新扫描并关联，因而出现“商品存在、图片缺失”。旧 Repair 只关注解析结果和商品缺失，不会在 `missingProductCount = 0` 时单独修图。

## 2. 为什么正常导入有图片，而旧 Repair 没有

正常导入收到 PDF 与图片文件后，会在导入上下文中完成映射和写入；旧 Repair 只重新解析 PDF 并修复商品，没有持久化、定位和复用原始图片资产的公共能力。因此图片能力只存在于导入分支，Repair 无法调用。

## 3. 新的统一处理链

正常导入与 Repair 现在共同调用 `lib/source-image-reconciliation.ts`：发现／暂存源图片 → SHA-256 → 安全映射计划 → dry-run 或原子写入 → 建立 `product_images` 关系。两条流程不再维护两套图片映射逻辑。

## 4. 旧 Repair 链

旧链为：重新解析 PDF → 比较解析商品与 DB 商品 → 仅修复缺失商品。商品已存在时直接没有可执行项，也不会扫描图片。

## 5. 共享 helper

共享模块提供文件名清理、内容哈希、映射计划、源资产暂存／定位、dry-run、正式 reconciliation、存储引用计数和失败清理。`lib/import-service.ts` 与 `lib/import-repair.ts` 均使用该模块。

## 6. 源图片持久化

新导入会把源图片按文档保存到 `data/files/source-images/{documentId}/`，并写入 `manifest.json`。清单记录原文件名、相对路径、SHA-256 与来源 PDF 信息；Repair 优先使用清单，历史订单则可从经 PDF 哈希验证的原始目录安全重扫。

## 7. Migration

不需要 Migration。现有 `source_documents` 已提供文档 ID、来源子目录和 PDF 哈希；现有 `product_images` 已提供 `stored_path`、`original_filename`、`sha256`、状态与主图字段。新增清单属于文件资产，不要求改变数据库结构。

## 8. source of truth

映射以“当前文档的有效商品 + 已验证的源资产清单”为准。历史目录只有在目录名匹配且 PDF 内容哈希与 `source_documents.file_hash` 一致时才被接受，避免从相似目录误绑图片。

## 9. 数字文件名映射

`1.jpg`、`2.png` 等纯数字基名只按精确 `pdf_item_index` 映射；不存在对应序号、重复商品序号或重复图片序号时不猜测。

## 10. 单商品非数字文件名

仅当文档恰有一个可绑定商品且只有一个未映射图片时，允许唯一的一对一补绑，原因标记为 `single_product_unique_image`。

## 11. 多商品歧义

多商品目录中的非数字文件名、重复数字序号或其他非唯一情况全部标记 ambiguous 并阻止写入，不采用排序猜测。

## 12. 序号缺口

商品序号或图片序号有缺口时只绑定仍能精确对应的序号；缺失项保留为 skipped／ambiguous，不进行位置平移。

## 13. 已有图片保护

商品已有活动图片关系时不覆盖、不追加猜测关系；关系记录存在但存储文件损坏时也不会静默重绑为其他图片。

## 14. 主图保护

新关系只在商品没有活动图片时成为主图。已有主图不会被降级或替换；同一商品不会生成第二个主图。

## 15. 哈希去重

存储文件使用 SHA-256 内容地址。相同内容复用既有存储对象；数据库关系也按商品和哈希检查，重复执行不会产生重复图片。

## 16. 原子性

新文件先写临时文件并重新校验哈希，再原子重命名；随后在数据库事务中建立关系。关系写入失败时只清理由本次创建且无其他引用的文件，不会删除预先存在或被其他商品引用的对象。

## 17. image-only 状态

Recheck 新增 `image_repairable`、`image_ambiguous` 等图片修复信息，并返回可补、已有、跳过、歧义等计数。UI 会显示“可补图片”，并允许只修图片的文档进入修复确认。

## 18. `missingProductCount = 0` 的修复

Repair 的可执行条件不再只看缺失商品。只要 `safeBindingCount > 0`，即使所有商品已存在，也会生成 image-only 修复计划；执行时服务端重新定位和重新计算映射，不信任客户端提交的旧计划。

## 19. Copy (145) 正式 dry-run

订单 `5119961979664051630`：DB 商品 1、现有图片 0、验证后的源图片 1、精确安全映射 1、歧义 0，状态 `image_repairable`。`1.jpg` 精确映射到商品 483／序号 1。未执行正式绑定。

## 20. Copy (161) 正式 dry-run

订单 `5120229927754006438`：DB 商品 4、现有图片 0、验证后的源图片 4、安全映射 4、歧义 0，状态 `image_repairable`。`1.jpg` 至 `4.jpg` 分别精确映射到商品 484 至 487。未执行正式绑定。

## 21. 预测修复数量

正式 dry-run 预测：Copy (145) 可新增 1 条图片关系；Copy (161) 可新增 4 条图片关系；总计 5。实际新增 0，因为本任务明确只允许 dry-run。

## 22. 正式 dry-run 的写入边界

dry-run 使用只读数据库连接，只读取正式订单、商品、图片关系与源目录；未调用图片写入分支，未创建正式存储对象。

## 23. 隔离 E2E

完整浏览器测试在正式库的独立备份和独立图片目录中运行；曾取得 `44/44` 全通过。最终重复运行取得 `43/44`，唯一失败为既有的 shipment 下拉选项时序波动；同一隔离副本立即单独复跑该规格为 `2/2` 通过。功能相关浏览器检查均通过。

## 24. 幂等性

单元与集成测试覆盖重复执行：相同商品与 SHA-256 不会新增第二条关系；已有存储对象会复用；已有图片与主图保持不变。

## 25. 正常导入回归

正常导入、重复导入补图以及解析失败文档的源资产暂存均接入共享 reconciliation。既有导入服务测试全部通过，没有保留旧的私有映射／写入分支。

## 26. Parser 回归

解析器相关单元和集成测试包含在完整 `npm run verify` 中，均通过。本变更没有修改 PDF parser 规则。

## 27. 商品池回归

商品池页面与图片预览浏览器用例通过；桌面宽度下图片保持 94×94。用户原有的 `tests/e2e/products-pool.spec.ts` 改动未纳入本提交。

## 28. 导出 `code.jpg`

导出相关集成测试通过。图片存储路径仍由 `product_images.stored_path` 提供，内容地址化不改变导出层读取和生成 `code.jpg` 的接口。

## 29. 视觉检查

使用隔离数据检查 1920、1600、1440、1366 四种桌面宽度：Import/Repair 的两条 image-only 修复卡、计数与修复按钮可见且无横向溢出；商品图片均为 94×94。为 1366 宽度补充 `AppShell` 的 `min-w-0`，复测无溢出。

## 30. 测试汇总

- `npm run lint`：PASS（仅 10 条既有 warning，无新增）
- `npm run typecheck`：PASS
- `npm run test`：PASS，28 files／187 tests
- `npm run test:integration`：PASS，19 files／94 tests
- `npm run build`：PASS
- `npm run verify`：PASS
- `git diff --check`：PASS
- E2E：完整隔离运行曾 44/44 PASS；最终重复运行 43/44，波动规格单独复跑 2/2 PASS

构建有既有／非阻断的 Turbopack 动态文件追踪提示，退出码为 0。

## 31. 本次提交文件

- `lib/source-image-reconciliation.ts`
- `lib/import-service.ts`
- `lib/import-repair.ts`
- `lib/product-image-service.ts`
- `lib/image-cleanup.ts`
- `lib/paths.ts`
- `app/api/import/recheck/route.ts`
- `app/api/import/repair/route.ts`
- `app/import/page.tsx`
- `components/AppShell.tsx`
- `tests/unit/source-image-reconciliation.test.ts`
- `tests/integration/pdf-repair-image-reconciliation.test.ts`
- `PDF_REPAIR_IMAGE_RECONCILIATION_REPORT.md`

## 32. Commit hash

本报告随目标提交一起提交，因此提交对象不能在自身内容中包含自己的最终 SHA。提交为 `HEAD`，提交信息固定为 `feat: reconcile images during PDF repair`；最终不可变 commit hash 在交付消息中列出。

## 33. Push 状态

未 push；只创建本地 commit。

## 34. 正式数据库核验

正式主库文件为 `data/jc-local.db`。dry-run 前后主文件记录的 SHA-256 均为 `62B337B9678275C6AB6F5427B94E3D1554BC42DD9BF8D7DBADA28BB56A30BF42`，主文件修改时间均为 `2026-07-13T03:16:01.9398592Z`。最终逻辑计数为：`product_images=429`、`shipments=4`、`receiving_records=352`、`export_runs=6`、`export_items=47`。

浏览器测试过程中曾有一次隔离环境配置错误，使测试短暂更新正式库的商品 487 和设置时间戳；发现后使用带旧值条件的 guarded transaction 精确恢复。商品 487 最终为 `short_name=''`、`short_name_status='pending'`、`short_name_revision=0`、`created_at=updated_at='2026-07-13 03:15:15'`；设置值与原时间戳也恢复到基线。未隐瞒该异常。

## 35. 未执行正式图片绑定

本任务没有对 Copy (145)、Copy (161) 或任何其他正式商品执行图片 reconciliation 写入，没有正式创建、替换或删除图片关系，也没有正式创建内容地址存储文件。

## 36. `product_images` 最终状态

最终 `product_images` 总数仍为 429；商品 483、484、485、486、487 的图片关系数仍全部为 0。与 dry-run 前一致。最终验收：安全映射 PASS、image-only Repair PASS、正式图片零写入 PASS、正式逻辑状态恢复 PASS。
