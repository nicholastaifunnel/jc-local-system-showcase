/**
 * Desensitized fixtures derived from buyer-preview layouts that previously
 * returned missing_product_rows_from_pdf (lone row index / empty 元/ unit).
 * No real order numbers, tracking, addresses, or seller phones.
 */

/** Layout: row index alone on its own line; multi-line name/spec; normal unit. */
export const FIXTURE_BUYER_PREVIEW_LONE_ROW_INDEX = `交易订单号：5129000000000000023 下单时间：2026-06-01 22:07:20
发货时间：2026-06-04 09:49:32
订单信息
收货和物流信息
物流公司： 测试快递
运单编号： JT3000000000001
物流编号： LP00819000000001 已发货
序号 货号 货品名称 规格 数量 单价 优惠（元） 金额（元）
1
示例可擦笔
【蓝色】4支1
盒
小煤球按动可擦中性笔可
爱ins风高颜值0.5速干考试
学生考试刷题
笔芯颜色：示
例可擦笔
【蓝色】4支1
盒
笔头：0.5mm
15 2.90 元/盒 0.00 43.50
货品合计：43.50 元 运费：4.50 元
实付款： 48.00 元
货品总量：15 优惠： 0.00 元
买家留言
发海运 请加强包装`;

/** Layout: empty unit after 元/; item code with Chinese digits on same line. */
export const FIXTURE_BUYER_PREVIEW_EMPTY_YUAN_UNIT = `交易订单号：5129000000000000033 下单时间：2026-06-02 15:28:03
发货时间：2026-06-04 09:58:17
订单信息
收货和物流信息
物流公司： 测试快递B
运单编号： 435200000000001
物流编号： LP00819000000002 已发货
序号 货号 货品名称 规格 数量 单价 优惠（元） 金额（元）
1 30入HDW-556
新款30入打分牌对错手举
牌钥匙扣裁判牌评分学书
包网红抽象挂件
颜色：30入HD
W手举牌/拍30
个发一整盒
150 0.48 元/ 0.00 72.00
货品合计：72.00 元 运费：5.00 元
实付款： 77.00 元
货品总量：150 优惠： 0.00 元
买家留言`;

/** Layout: product name starts with digit+元 and placeholder 货号 "--". */
export const FIXTURE_BUYER_PREVIEW_DIGIT_YUAN_NAME = `交易订单号：5129000000000000031 下单时间：2026-06-02 14:04:10
订单信息
收货和物流信息
物流公司： 测试快递C
运单编号： 773400000000001
物流编号： LP00820000000001 已发货
序号 货号 货品名称 规格 数量 单价 优惠（元） 金额（元）
1 桌面小纸抽
1元儿童学生桌面小纸抽便
携一次性纸巾小卖部文具
店玩具积分礼品
-- 240 0.60 元/个 -0.68 143.32
2 2元宠物石头
2元DIY宠物石头学生流行
玩具学校小卖部文具店时
货奖励礼品批发
-- 120 1.25 元/个 -0.71 149.29
3 放大口袋掌中
宝
1元口袋掌中宝迷你放大镜
儿童解压玩具小卖部文具
店教培兑换奖励
-- 120 0.62 元/个 -0.35 74.05
4 40入立体叠叠
乐
3d立体浮雕贴纸叠叠乐卡
通萌物创意自制摆件装饰
儿童手工DIY贴画
-- 120 0.60 元/个 -0.34 71.66
5 --
零售1元店驱蚊贴纸夏季防
蚊儿童卡通防蚊贴虫叮咬
户外批发
-- 120 0.60 元/个 -0.32 71.68
货品合计：512.40 元 运费：0.00 元
实付款： 510.00 元
货品总量：720 优惠： -2.40 元
买家留言`;

/**
 * Layout: color/spec wraps a trailing digit onto its own line ("套" + "6"),
 * which must NOT start a new product row. Also covers qty=3 mid-list,
 * hyphenated item numbers, negative discounts, and thousand-separated amounts.
 * Desensitized from Copy (27) buyer-preview layout.
 */
export const FIXTURE_BUYER_PREVIEW_WRAPPED_COLOR_DIGIT = `交易订单号：5129000000000000027 下单时间：2026-06-02 11:58:38
发货时间：2026-06-03 13:15:28
订单信息
收货和物流信息
物流公司： 测试快递Z
运单编号： 79000000000001
物流编号： LP00819000000027 已发货
序号 货号 货品名称 规格 数量 单价 优惠（元） 金额（元）
1 B83060-6100
示例国潮九尾奇缘盲盒创
意潮玩桌面摆件家居玄关
装饰品儿童小礼物
颜色：-268九
尾奇缘套6
尺寸：整套
5 86.10 元/个 -43.05 387.45
2 B83060-6700
示例星光喵语录入油茶杯
盲盒卡通猫咪流沙手办少
女心摆件潮玩货源
颜色：M470星
光喵语录套6
尺寸：端盒
3 73.50 元/个 -22.05 198.45
3 B83060-6500
示例国潮古风幻灵九尾狐
盲盒创意车载中控摆件桌
面装饰品节日礼物
颜色：HM223
幻灵九尾狐套
6
尺寸：整套
5 81.00 元/个 -40.50 364.50
4 B83060-5800
示例海洋雾屿流光水晶球
潮玩手办家居选玄关桌面
摆件装饰儿童礼物
颜色：-031闪
烁星星套8
尺寸：端盒
5 54.80 元/个 -27.40 246.60
5 B83015-26100
示例海洋雾屿流光水晶球
潮玩手办家居选玄关桌面
摆件装饰儿童礼物
颜色：8W072
灵瑞仙狐套6
尺寸：端盒
5 86.10 元/个 -43.05 387.45
货品合计：1,760.50 元 运费：0.00 元
实付款： 1,584.45 元
货品总量：23 优惠： -176.05 元
买家留言
6/22/26, 9:53 PM 订单详情预览
https://example.test/buyer-order-print.html?order_id=5129000000000000027 1/2

-- 1 of 2 --

订单详情预览
6/22/26, 9:53 PM 订单详情预览
https://example.test/buyer-order-print.html?order_id=5129000000000000027 2/2

-- 2 of 2 --
`;

/**
 * Desensitized from Copy (401) buyer-preview text layer.
 * Seller item codes are all "--" (missing). Spec soft-wraps a trailing model
 * digit onto the quantity/price line: "型号：4*5*2." + "5 100 0.72…".
 * Column truth: digit "5" belongs to 规格; "100" is quantity.
 */
export const FIXTURE_BUYER_PREVIEW_WRAPPED_MODEL_DIGIT_BEFORE_QTY = `交易订单号：5124488187142006438 下单时间：2026-07-17 16:17:04
发货时间：2026-07-17 18:23:50
订单详情单 -- 5124488187142006438
订单信息
收货和物流信息
物流公司： 测试快递ZTO
运单编号： 79019437665668
物流编号： LP00831975727537 已发货
序号 货号 货品名称 规格 数量 单价 优惠（元） 金额（元）
1 --
陶瓷转转乐网红葫芦底座
转转手工DIY10.5*18mm亚
克力底座
型号：12*18*
7mm-合金帽 300 0.50 元/个 0.00 150.00
2 --
塑料轴承发夹洞洞鞋冰箱
贴手工DIY网红风车转轴手
工饰品转转底座
型号：12*13*
7mm-透明 300 0.18 元/个 0.00 54.00
3 --
美甲轴承常规款4*5*2.5m
m DIY旋转轴承饰品转轴戒
托文具旋转轴承
型号：4*5*2.
5 100 0.72 元/个 0.00 72.00
货品合计：276.00 元 运费：10.00 元
实付款： 286.00 元
货品总量：700 优惠： 0.00 元
买家留言
`;
