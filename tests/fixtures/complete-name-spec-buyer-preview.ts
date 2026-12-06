/**
 * Regression fixture: multi-line CJK product names + complete 规格 cells.
 * Order 5124367226936015620 — five sticker SKUs with soft-wrapped PDF text.
 */
export const FIXTURE_COMPLETE_NAME_SPEC_BUYER_PREVIEW = `交易订单号：5124367226936015620 下单时间：2026-07-01 10:00:00
发货时间：2026-07-02 11:00:00
订单信息
收货和物流信息
物流公司： 测试快递
运单编号： JT512436722693601
物流编号： LP00843672269360 已发货
序号 货号 货品名称 规格 数量 单价 优惠（元） 金额（元）
1 SZ-833TZ02
新款卡通3D立体浮雕叠叠
乐贴纸创意儿童手工装饰
粘贴解压桌面摆件
颜色：机甲勇士
2 12.00 元/个 0.00 24.00
2 SZ-833TZ03
新款卡通3D立体浮雕叠叠
乐贴纸创意儿童手工装饰
粘贴解压桌面摆件
颜色：甜心入梦
2 12.00 元/个 0.00 24.00
3 SZ-833TZ01
新款卡通3D立体浮雕叠叠
乐贴纸创意儿童手工装饰
粘贴解压桌面摆件
颜色：小熊的伙伴们
2 12.00 元/个 0.00 24.00
4 SZ-833TZ04
新款卡通3D立体浮雕叠叠
乐贴纸创意儿童手工装饰
粘贴解压桌面摆件
颜色：星空漫游家
2 12.00 元/个 0.00 24.00
5 SZ-830TZ02
艺蓝169.0造景贴纸草原农
场3d立体微缩场景贴纸diy
解压手账贴画
颜色：丰收农
场（169.0）高
透亮膜
1 15.00 元/个 0.00 15.00
货品合计：111.00 元 运费：0.00 元
实付款： 111.00 元
货品总量：9 优惠： 0.00 元
`;

export const EXPECTED_COMPLETE_NAME_STICKER =
  '新款卡通3D立体浮雕叠叠乐贴纸创意儿童手工装饰粘贴解压桌面摆件';

export const EXPECTED_COMPLETE_NAME_LANDSCAPE =
  '艺蓝169.0造景贴纸草原农场3d立体微缩场景贴纸diy解压手账贴画';

/** Specs after buyer-preview punctuation normalization (：→:, （）→()). */
export const EXPECTED_COMPLETE_SPECS = [
  '颜色:机甲勇士',
  '颜色:甜心入梦',
  '颜色:小熊的伙伴们',
  '颜色:星空漫游家',
  '颜色:丰收农场(169.0)高透亮膜',
] as const;
