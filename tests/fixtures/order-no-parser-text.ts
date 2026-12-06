/** Desensitized 1688 buyer-order-preview text fixture for order-number parser regression. */
export const ORDER_NO_FIXTURE_BASE = `交易订单号：5118348925404006438 下单时间：2026-05-28 17:41:01
发货时间：2026-06-03 14:33:18
订单详情单 -- 5118348925404006438
物流公司：申通快递(STO)
运单编号：773424738857046
物流编号：LP00822431952759
序号 货号 货品名称 规格 数量 单价 优惠（元） 金额（元）
1 TEST-001 测试收纳包 颜色：款式A 20 3.10 元/件 -3.10 58.90
2 TEST-002 测试收纳包 颜色：款式B 20 3.10 元/件 -3.10 58.90
货品合计：124.00 元
运费：13.00 元
实付款：130.80 元
货品总量：40
优惠：-6.20 元`;

export const ORDER_NO_FIXTURE_NEWLINE_LABEL = `交易订单号：
5118348925404006438
下单时间：2026-05-28 17:41:01
运单编号：773424738857046
物流编号：LP00822431952759`;

export const ORDER_NO_FIXTURE_SPACED_LABEL = `交易订单号 ： 5118348925404006438
下单时间：2026-05-28 17:41:01`;

export const ORDER_NO_FIXTURE_TITLE_ONLY = `订单详情单 -- 5118348925404006438
运单编号：773424738857046
物流编号：LP00822431952759`;

export const ORDER_NO_FIXTURE_URL_ONLY = `https://air.1688.com/app/ctf-page/vm-seller-print/buyer-order-print.html?order_id=5118348925404006438
运单编号：773424738857046
物流编号：LP00822431952759`;

export const EXPECTED_ORDER_NO = '5118348925404006438';
