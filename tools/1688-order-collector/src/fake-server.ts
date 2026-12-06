import http from 'node:http';
import { URL } from 'node:url';
import sharp from 'sharp';
import { malaysiaTimestamp } from './core.js';

interface FakeState {
  dangerousClicks: Record<string, number>;
  printButtonClicks: number;
  orderListPages: number[];
  orderListLoads: Array<{ page: number; pageSize: number }>;
  imageRequests: Record<string, number>;
  detailRequests: Record<string, number>;
  scenarioOverride: string;
  pageSizeSelections: number[];
  pageSizesServed: number[];
}

const state: FakeState = {
  dangerousClicks: {},
  printButtonClicks: 0,
  orderListPages: [],
  orderListLoads: [],
  imageRequests: {},
  detailRequests: {},
  scenarioOverride: '',
  pageSizeSelections: [],
  pageSizesServed: []
};
const ORDER_READY = '50000000000000000001';
const ORDER_COMPLETE = '50000000000000000002';
const ORDER_WAIT_PAYMENT = '50000000000000000003';
const ORDER_WAIT_SHIPMENT = '50000000000000000004';
const ORDER_CLOSED = '50000000000000000005';
const ORDER_REFUND = '50000000000000000006';
const ORDER_UNKNOWN = '50000000000000000007';
const ORDER_OLD = '50000000000000000008';

function cookies(request: http.IncomingMessage): Record<string, string> {
  return Object.fromEntries((request.headers.cookie ?? '').split(';').map((part) => part.trim().split('=')).filter((pair) => pair.length === 2));
}

function html(response: http.ServerResponse, body: string, status = 200, title = 'Fake 1688'): void {
  response.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  response.end(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${title}</title>
    <style>body{font-family:Arial,sans-serif;padding:24px;color:#222}.order-item{border:1px solid #ddd;padding:14px;margin:10px 0}
    table{border-collapse:collapse;width:100%}td,th{border:1px solid #bbb;padding:8px}.actions{display:flex;gap:8px}
    @media print{[data-print-button]{display:none}}</style></head><body>${body}</body></html>`);
}

function accountHeader(account: string): string {
  return `<div data-collector-account="${account}" data-collector-account-id="fake-${account}">账号：${account}</div>`;
}

function paginationMarkup(pageNumber: number, pageSize: number, total: number, generation: string): string {
  return `<q-pagination current="${pageNumber}" pagesize="${pageSize}" total="${total}" data-list-generation="${generation}">
    <div class="page-size-changer">每页
      <q-select value="${pageSize}">
        <span class="q-select-selector" data-page-size-value>${pageSize}</span>
        <div data-page-size-options style="display:none">
          ${[10, 20, 30, 50, 100].map((value) =>
            `<q-select-option label="${value}" value="${value}" style="display:block">${value}</q-select-option>`
          ).join('')}
        </div>
      </q-select>条
    </div>
    <button class="ui-page-next" ${pageNumber >= 3 ? 'disabled' : ''}>下一页</button>
  </q-pagination>`;
}

function paginationScript(rootExpression: string, scenario: string): string {
  return `
    (() => {
      const root = ${rootExpression};
      const pagination = root.querySelector('q-pagination');
      const select = pagination.querySelector('q-select');
      const options = pagination.querySelector('[data-page-size-options]');
      select.addEventListener('click', () => { options.style.display = 'block'; });
      pagination.querySelectorAll('q-select-option').forEach((option) => option.addEventListener('click', (event) => {
        event.stopPropagation();
        const url = new URL(location.href);
        url.searchParams.set('page', '1');
        url.searchParams.set('pageSize', option.getAttribute('value'));
        url.searchParams.set('pageSizeAction', '1');
        ${scenario ? `url.searchParams.set('scenario', '${scenario}');` : ''}
        location.assign(url.toString());
      }));
      const next = pagination.querySelector('button.ui-page-next:not([disabled])');
      next?.addEventListener('click', () => {
        const retryKey = 'fake-next-attempt-${scenario || 'default'}';
        const nextAttempt = Number(sessionStorage.getItem(retryKey) || '0') + 1;
        sessionStorage.setItem(retryKey, String(nextAttempt));
        ${scenario === 'next-page-fails-once' ? 'if (nextAttempt === 1) return;' : ''}
        ${scenario === 'next-page-always-fails' ? 'return;' : ''}
        const url = new URL(location.href);
        url.searchParams.delete('pageSizeAction');
        url.searchParams.set('page', String(Number(pagination.getAttribute('current')) + 1));
        url.searchParams.set('pageSize', pagination.getAttribute('pagesize'));
        ${scenario ? `url.searchParams.set('scenario', '${scenario}');` : ''}
        location.assign(url.toString());
      });
    })();`;
}

function progressiveCardsScript(rootExpression: string, scenario: string, pageNumber: number, pageSize: number): string {
  if (!['progressive-100', 'slow-progressive-100', 'delayed-progressive-100', 'incomplete-100'].includes(scenario) || pageNumber !== 1 || pageSize !== 100) return '';
  if (scenario === 'incomplete-100') {
    return `
    (() => {
      const root = ${rootExpression};
      const container = root.querySelector('[data-order-list-container]');
      const allCards = Array.from(container.querySelectorAll('[data-order-card]'));
      container.replaceChildren(...allCards.slice(0, 20));
    })();`;
  }
  const delays = scenario === 'delayed-progressive-100'
    ? [3_100, 3_500, 3_900]
    : scenario === 'slow-progressive-100' ? [60, 140, 220] : [20, 40, 60];
  return `
    (() => {
      const root = ${rootExpression};
      const container = root.querySelector('[data-order-list-container]');
      const allCards = Array.from(container.querySelectorAll('[data-order-card]'));
      const show = (count) => container.replaceChildren(...allCards.slice(0, count));
      show(20);
      setTimeout(() => show(55), ${delays[0]});
      setTimeout(() => show(84), ${delays[1]});
      setTimeout(() => show(100), ${delays[2]});
    })();`;
}

function shadowOrderPage(
  port: number,
  account: string,
  includeAccount: boolean,
  pageNumber: number,
  pageSize: number,
  total: number,
  scenario: string,
  generation: string
): string {
  const accountMarkup = includeAccount
    ? `<div class="userInfo logged"><a class="userNick cbu-translate-disable">${account}</a><a>退出登录</a></div>`
    : '';
  const cards = orderCards(port, pageNumber, scenario, pageSize).replaceAll('`', '\\`');
  return `
    <ali-bar></ali-bar><app-root></app-root>
    <script>
      const bar = document.querySelector('ali-bar').attachShadow({ mode: 'open' });
      const app = document.querySelector('app-root').attachShadow({ mode: 'open' });
      const mountOrderShell = () => {
        bar.innerHTML = \`${accountMarkup}\`;
        app.innerHTML = \`<a class="menu-item active">已买到的货品</a><button data-decoy-page-size="100">商品数量100</button><div data-order-list-container>${cards}</div>${paginationMarkup(pageNumber, pageSize, total, generation)}\`;
        ${paginationScript('app', scenario)}
        ${progressiveCardsScript('app', scenario, pageNumber, pageSize)}
      };
      ${scenario === 'delayed-authenticated-shell'
        ? 'setTimeout(mountOrderShell, 150);'
        : 'mountOrderShell();'}
    </script>`;
}

function fakeTime(daysAgo: number, minutesOffset = 0): string {
  return malaysiaTimestamp(new Date(Date.now() - daysAgo * 86_400_000 - minutesOffset * 60_000));
}

const orderData = [
  { n: ORDER_COMPLETE, days: 0, minute: 10, status: '交易成功' },
  { n: ORDER_READY, days: 1, minute: 10, status: '待收货' },
  { n: ORDER_WAIT_PAYMENT, days: 2, minute: 10, status: '等待买家付款' },
  { n: ORDER_CLOSED, days: 3, minute: 10, status: '交易关闭' },
  { n: ORDER_REFUND, days: 4, minute: 10, status: '退款中' },
  { n: ORDER_UNKNOWN, days: 5, minute: 10, status: '平台新状态' },
  { n: ORDER_WAIT_SHIPMENT, days: 8, minute: 10, status: '待发货' },
  { n: ORDER_OLD, days: 9, minute: 10, status: '交易成功' },
  { n: '50000000000000000009', days: 10, minute: 10, status: '交易关闭' }
];

function orderCards(port: number, pageNumber: number, scenario: string, pageSize = 10): string {
  if (['hundred', 'progressive-100', 'slow-progressive-100', 'delayed-progressive-100', 'incomplete-100'].includes(scenario)) {
    const fullCount = pageNumber === 1 ? 100 : pageNumber === 2 ? 100 : pageNumber === 3 ? 37 : 0;
    const count = Math.min(pageSize, fullCount);
    return Array.from({ length: count }, (_, index) => {
      const globalIndex = (pageNumber - 1) * 100 + index;
      const orderNumber = (BigInt('60000000000000000000') + BigInt(globalIndex)).toString();
      const days = pageNumber === 1 ? Math.floor(index / 20) : 8 + pageNumber;
      const time = fakeTime(days, index);
      const status = scenario === 'no-eligible'
        ? '等待买家付款'
        : index === 0 && pageNumber === 1 ? '待收货' : '等待买家付款';
      return `<section class="order-item" data-order-card data-order-number="${orderNumber}"
        data-order-time="${time}" data-order-status="${status}">
        <div>交易订单号：${orderNumber}</div><time>${time}</time><strong data-order-status>${status}</strong>
        <a href="http://127.0.0.1:${port}/order/detail?order_id=${orderNumber}&scenario=${scenario}">订单详情</a>
      </section>`;
    }).join('');
  }
  const perPage = pageNumber === 1 ? orderData.slice(0, 6)
    : pageNumber === 2 ? orderData.slice(6, 8)
    : pageNumber === 3 ? orderData.slice(8)
    : [];
  // Keep each page consistent with pagination capacity. Fillers are real synthetic
  // non-collectible orders, ordered after the business cases; no readiness bypass.
  const fillers = perPage.length ? Array.from({ length: Math.max(0, pageSize - perPage.length) }, (_, index) => ({
    n: (BigInt('70000000000000000000') + BigInt(pageNumber * 1000 + index)).toString(),
    days: pageNumber === 1 ? 5 : pageNumber === 2 ? 9 : 10,
    minute: 11 + index,
    status: '等待买家付款'
  })) : [];
  const rows = [...(scenario === 'sort-unknown' && pageNumber === 1
    ? [perPage[1]!, perPage[0]!, ...perPage.slice(2)] : perPage), ...fillers];
  const equalTime = `${fakeTime(1, 15).slice(0, 16)}:00`;
  const boundaryTime = `${fakeTime(8, 10).slice(0, 16)}:00`;
  return rows.map((order) => `
    ${(() => {
      const scenarioOrderNumber = scenario === 'numbered-order-2' && order.n === ORDER_READY
        ? '50000000000000000011'
        : scenario === 'numbered-order-3' && order.n === ORDER_READY
          ? '50000000000000000012'
          : scenario === 'numbered-order-fail' && order.n === ORDER_READY
            ? '50000000000000000013'
            : scenario === 'numbered-order-4' && order.n === ORDER_READY
              ? '50000000000000000014'
              : order.n;
      const index = rows.indexOf(order);
      const time = scenario === 'equal-times' && pageNumber === 1 && (index === 2 || index === 3) ? equalTime
        : scenario === 'cross-page-equal' && ((pageNumber === 1 && index === rows.length - 1) || (pageNumber === 2 && index === 0)) ? boundaryTime
        : scenario === 'invalid-time' && pageNumber === 1 && index === 2 ? '无法识别'
        : fakeTime(order.days, order.minute);
      const status = scenario === 'no-eligible'
        ? '等待买家付款'
        : scenario.startsWith('oldest-first-three') && [ORDER_READY, ORDER_COMPLETE, ORDER_WAIT_PAYMENT].includes(order.n)
          ? '待收货'
          : order.status;
      return `<section class="order-item" data-order-card data-order-number="${scenarioOrderNumber}" data-order-time="${time}" data-order-status="${status}">
      <div>交易订单号：${scenarioOrderNumber}</div><time>${time}</time>`;
    })()}
      <strong data-order-status>${scenario === 'no-eligible'
        ? '等待买家付款'
        : scenario.startsWith('oldest-first-three') && [ORDER_READY, ORDER_COMPLETE, ORDER_WAIT_PAYMENT].includes(order.n)
          ? '待收货'
          : order.status}</strong>
      <div class="actions">
        <a href="http://127.0.0.1:${port}/order/detail?order_id=${scenario === 'numbered-order-2' && order.n === ORDER_READY
          ? '50000000000000000011'
          : scenario === 'numbered-order-3' && order.n === ORDER_READY
            ? '50000000000000000012'
            : scenario === 'numbered-order-fail' && order.n === ORDER_READY
              ? '50000000000000000013'
              : scenario === 'numbered-order-4' && order.n === ORDER_READY
                ? '50000000000000000014'
                : order.n}${scenario ? `&scenario=${scenario === 'numbered-order-fail' ? 'image-html' : scenario}` : ''}">订单详情</a>
        ${['付款','关闭订单','确认收货','退款','再次购买'].map((label) => `<button data-dangerous="${label}">${label}</button>`).join('')}
      </div>
    </section>`).join('');
}

function productsFor(
  orderNumber: string,
  scenario = ''
): Array<{ title: string; spec: string; quantity: string; price: string }> {
  const count = scenario.startsWith('split-print') ? 8 : orderNumber === ORDER_READY ? 4 : 2;
  return Array.from({ length: count }, (_, index) => ({
    title: `测试商品${index + 1}`,
    spec: `规格${index + 1}`,
    quantity: String(index + 1),
    price: `${10 + index}.00`
  }));
}

function detailPage(port: number, account: string, orderNumber: string, scenario: string): string {
  const original = orderData.find((order) => order.n === orderNumber);
  const status = scenario === 'historical-shipped' && orderNumber === ORDER_WAIT_SHIPMENT
    ? '待收货'
    : scenario.startsWith('oldest-first-three') &&
        [ORDER_READY, ORDER_COMPLETE, ORDER_WAIT_PAYMENT].includes(orderNumber)
      ? '待收货'
      : original?.status ?? '待收货';
  const products = productsFor(orderNumber, scenario);
  if (scenario === 'real-detail-no-account') {
    const realRows = products.map((product, index) => `
      <tr class="table-row"><td><div class="order-table-goods"><a class="goods-img"
        href="http://127.0.0.1:${port}/offer/snapshot?order_id=${orderNumber}&line=${index + 1}&scenario=${scenario}"></a>
        <div class="goods-info"><a href="http://127.0.0.1:${port}/offer/snapshot?order_id=${orderNumber}&line=${index + 1}&scenario=${scenario}">${product.title}</a>
        <div class="sku">${product.spec}</div></div></div></td>
        <td><div class="order-table-number"><span class="product-number">${product.quantity}</span></div></td>
        <td><div class="order-table-pay"><span class="pay">${product.price}</span></div></td>
        <td><div class="order-table-status"><span class="order-table-status-label">${status}</span></div></td><td></td></tr>`).join('');
    return `<h1>订单详情</h1><table><tbody>${realRows}</tbody></table>
      <a class="button lang-button button-stress button-large"
        href="http://127.0.0.1:${port}/app/ctf-page/vm-seller-print/buyer-order-print.html?order_id=${orderNumber}&scenario=${scenario}">打印订单详情</a>`;
  }
  const rows = products.map((product, index) => `
    <tr data-product-line data-product-title="${product.title}" data-specification="${product.spec}"
      data-quantity="${product.quantity}" data-unit-price="${product.price}" data-product-status="${status}">
      <td><a data-snapshot-url="http://127.0.0.1:${port}/offer/snapshot?order_id=${orderNumber}&line=${index + 1}${scenario ? `&scenario=${scenario}` : ''}"
        href="http://127.0.0.1:${port}/offer/snapshot?order_id=${orderNumber}&line=${index + 1}${scenario ? `&scenario=${scenario}` : ''}">${product.title}</a></td>
      <td data-specification>${product.spec}</td><td data-quantity>${product.quantity}</td>
      <td data-unit-price>${product.price}</td><td data-product-status>${status}</td>
    </tr>`).join('');
  return `${scenario === 'inner-pages-no-account' ? '' : accountHeader(account)}
    <h1>订单详情</h1><div data-detail-order-number="${orderNumber}">交易订单号：${orderNumber}</div>
    <div data-detail-status="${status}">${status}</div><div data-seller-name="Fake Seller">卖家：Fake Seller</div>
    <table><thead><tr><th>货品</th><th>规格</th><th>数量</th><th>单价</th><th>状态</th></tr></thead>
      <tbody>${rows}<tr><td>运费</td><td colspan="4" data-freight>5.00</td></tr>
      <tr><td>优惠</td><td colspan="4">-2.00</td></tr></tbody></table>
    <div data-amount-payable>应付金额：88.00</div>
    <a href="http://127.0.0.1:${port}/app/ctf-page/vm-seller-print/buyer-order-print.html?order_id=${orderNumber}${scenario ? `&scenario=${scenario}` : ''}">打印订单详情</a>`;
}

function printPage(account: string, orderNumber: string, scenario: string): string {
  if (scenario === 'login') return '<h1>请登录</h1>';
  if (scenario === 'captcha') return '<h1>安全验证码</h1>';
  const shownOrder = scenario === 'wrong-order' ? '59999999999999999999' : orderNumber;
  const products = ['missing-products', 'split-print-missing'].includes(scenario)
    ? []
    : productsFor(orderNumber, scenario);
  const orderedProducts = scenario.startsWith('split-print') && products.length > 0
    ? [products.at(-1)!, ...products.slice(0, -1)]
    : products;
  const table = (
    rows: typeof orderedProducts,
    startOrdinal: number,
    attributes = ''
  ) => `<table ${attributes}><thead><tr><th>序号</th><th>货品名称</th><th>规格</th><th>数量</th><th>单价</th><th>金额</th></tr></thead>
    <tbody>${rows.map((product, index) => `
      <tr data-print-product-line data-product class="${scenario === 'pdf-product-count-mismatch' &&
        startOrdinal + index === orderedProducts.length ? 'pdf-product-count-mismatch' : ''}"><td>${startOrdinal + index}</td><td>${product.title}</td><td>${product.spec}</td>
        <td>${product.quantity}</td><td>${product.price}</td><td>${Number(product.quantity) * Number(product.price)}</td></tr>`).join('')}</tbody></table>`;
  const productTables = scenario.startsWith('split-print')
    ? `${scenario === 'split-print-hidden' ? table(orderedProducts, 1, 'style="display:none"') : ''}
      ${table(orderedProducts.slice(0, 3), 1)}
      ${table(orderedProducts.slice(3, 6), 4)}
      ${table(orderedProducts.slice(6), 7)}`
    : table(orderedProducts, 1);
  return `${scenario === 'pdf-product-count-mismatch'
    ? '<style>@media print{tr.pdf-product-count-mismatch{display:none!important}}</style>'
    : ''}${scenario === 'inner-pages-no-account' ? '' : accountHeader(account)}<h1>订单详情单</h1><p>交易订单号：${shownOrder}</p><p>下单时间：${fakeTime(0)}</p>
    <table class="cell-info-box buyer"><tbody><tr><td>买家资料</td><td>(fixture)</td></tr></tbody></table>
    ${productTables}<p>合计：88.00</p>
    <table class="total-order-info"><tbody><tr><td>运费</td><td>5.00</td></tr></tbody></table>
    <button data-print-button onclick="fetch('/dangerous?name=打印')">打印</button>`;
}

export async function startFake1688(port: number): Promise<http.Server> {
  state.dangerousClicks = {};
  state.printButtonClicks = 0;
  state.orderListPages = [];
  state.orderListLoads = [];
  state.imageRequests = {};
  state.detailRequests = {};
  state.scenarioOverride = '';
  state.pageSizeSelections = [];
  state.pageSizesServed = [];
  const image = await sharp({
    create: { width: 640, height: 640, channels: 3, background: { r: 240, g: 120, b: 40 } }
  }).jpeg({ quality: 85 }).toBuffer();
  const pngImage = await sharp(image).png().toBuffer();
  const webpImage = await sharp(image).webp().toBuffer();
  return await new Promise<http.Server>((resolve, reject) => {
    let actualPort = port;
    const server = http.createServer((request, response) => {
      const url = new URL(request.url ?? '/', `http://127.0.0.1:${actualPort}`);
      const jar = cookies(request);
      const loggedIn = jar.fake_session === '1';
      const account = jar.fake_account || 'ACCOUNT_A';
      const scenario = url.searchParams.get('scenario') ?? state.scenarioOverride;
      if (url.pathname === '/fake/login') {
        const nextAccount = url.searchParams.get('account') ?? 'ACCOUNT_A';
        response.writeHead(302, {
          location: '/order/buyer_order_list.htm',
          'set-cookie': [
            `fake_session=1; Max-Age=2592000; Path=/; SameSite=Lax`,
            `fake_account=${nextAccount}; Max-Age=2592000; Path=/; SameSite=Lax`
          ]
        });
        response.end();
        return;
      }
      if (url.pathname === '/fake/logout') {
        response.writeHead(302, { location: '/order/buyer_order_list.htm', 'set-cookie': 'fake_session=; Max-Age=0; Path=/' });
        response.end();
        return;
      }
      if (url.pathname === '/api/state') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify(state));
        return;
      }
      if (url.pathname === '/api/scenario' && request.method === 'POST') {
        state.scenarioOverride = url.searchParams.get('value') ?? '';
        response.writeHead(204);
        response.end();
        return;
      }
      if (url.pathname === '/dangerous') {
        const name = url.searchParams.get('name') ?? 'unknown';
        state.dangerousClicks[name] = (state.dangerousClicks[name] ?? 0) + 1;
        if (name === '打印') state.printButtonClicks += 1;
        response.writeHead(204);
        response.end();
        return;
      }
      if (url.pathname === '/images/main.jpg') {
        const key = `${url.searchParams.get('order_id') ?? ''}:${url.searchParams.get('line') ?? ''}`;
        state.imageRequests[key] = (state.imageRequests[key] ?? 0) + 1;
        if (scenario === 'image-require-cookie' && jar.fake_session !== '1') {
          response.writeHead(403, { 'content-type': 'text/html' });
          response.end('<html>login required</html>');
          return;
        }
        if (scenario === 'image-require-referer' && !String(request.headers.referer ?? '').includes('/offer/snapshot')) {
          response.writeHead(403, { 'content-type': 'text/html' });
          response.end('<html>referer required</html>');
          return;
        }
        if (scenario === 'image-redirect-login') {
          response.writeHead(302, { location: '/images/login.html' });
          response.end();
          return;
        }
        if (scenario === 'image-json') {
          response.writeHead(200, { 'content-type': 'application/json' });
          response.end('{"error":"not an image"}');
          return;
        }
        if (
          scenario === 'image-html' ||
          (scenario === 'oldest-first-three-middle-fails' &&
            url.searchParams.get('order_id') === ORDER_READY)
        ) {
          response.writeHead(200, { 'content-type': 'text/html' });
          response.end('<html>not an image</html>');
          return;
        }
        if (scenario === 'error' || (scenario === 'image-2-fails-once' && url.searchParams.get('line') === '2' && state.imageRequests[key] <= 2)) {
          response.writeHead(500, { 'content-type': 'text/html' });
          response.end('<html>error</html>');
        } else if (scenario === 'image-octet') {
          response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': image.length });
          response.end(image);
        } else if (scenario === 'image-no-type') {
          response.writeHead(200, { 'content-length': pngImage.length });
          response.end(pngImage);
        } else if (scenario === 'image-webp') {
          response.writeHead(200, { 'content-type': 'image/webp', 'content-length': webpImage.length });
          response.end(webpImage);
        } else {
          response.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': image.length });
          response.end(image);
        }
        return;
      }
      if (url.pathname === '/images/login.html') {
        response.writeHead(200, { 'content-type': 'text/html' });
        response.end('<html>请登录</html>');
        return;
      }
      if (!loggedIn) {
        html(response, `<h1>请登录</h1><p>请在1688专用窗口完成扫码登录</p>
          <a href="/fake/login?account=ACCOUNT_A">模拟扫码登录</a>`);
        return;
      }
      if (url.pathname === '/order/buyer_order_list.htm') {
        const page = Number(url.searchParams.get('page') ?? '1');
        const requestedPageSize = Number(url.searchParams.get('pageSize') ?? '10');
        if (url.searchParams.has('pageSizeAction')) state.pageSizeSelections.push(requestedPageSize);
      const pageSize = (scenario === 'page-size-100-fail' && requestedPageSize === 100) ||
          (scenario === 'page-size-all-fail' && [50, 100].includes(requestedPageSize))
          ? 10 : requestedPageSize;
        const total = ['hundred', 'progressive-100', 'slow-progressive-100', 'delayed-progressive-100', 'incomplete-100'].includes(scenario) ? 237 : pageSize * 3;
        const generation = url.searchParams.has('pageSizeAction')
          ? `page-size-${requestedPageSize}`
          : `page-${page}-size-${pageSize}`;
        const readinessScenario = ['delayed-progressive-100', 'incomplete-100'].includes(scenario);
        state.pageSizesServed.push(pageSize);
        state.orderListPages.push(page);
        state.orderListLoads.push({ page, pageSize });
        html(response, `${accountHeader(account)}${readinessScenario ? '<a class="menu-item active">已买到的货品</a>' : ''}<h1>已买到的货品 - 我的订单 - 全部</h1>
          <button data-decoy-page-size="100">商品数量100</button>
          <div data-order-list-container>${orderCards(actualPort, page, scenario, pageSize)}</div>
          ${paginationMarkup(page, pageSize, total, generation)}
          <script>${paginationScript('document', scenario)}${progressiveCardsScript('document', scenario, page, pageSize)}</script>`,
        200, readinessScenario ? '已买到的货品' : 'Fake 1688');
        return;
      }
      if (url.pathname === '/app/ctf-page/trade-order-list/buyer-order-list.html') {
        const page = Number(url.searchParams.get('page') ?? '1');
        const requestedPageSize = Number(url.searchParams.get('pageSize') ?? '10');
        if (url.searchParams.has('pageSizeAction')) state.pageSizeSelections.push(requestedPageSize);
        const pageSize = (scenario === 'page-size-100-fail' && requestedPageSize === 100) ||
          (scenario === 'page-size-all-fail' && [50, 100].includes(requestedPageSize))
          ? 10 : requestedPageSize;
        const total = ['hundred', 'progressive-100', 'slow-progressive-100', 'delayed-progressive-100', 'incomplete-100'].includes(scenario) ? 237 : pageSize * 3;
        const generation = url.searchParams.has('pageSizeAction')
          ? `page-size-${requestedPageSize}`
          : `page-${page}-size-${pageSize}`;
        const readinessScenario = ['delayed-progressive-100', 'incomplete-100'].includes(scenario);
        state.pageSizesServed.push(pageSize);
        state.orderListPages.push(page);
        state.orderListLoads.push({ page, pageSize });
        html(response, shadowOrderPage(
          actualPort,
          account,
          scenario !== 'missing-account',
          page,
          pageSize,
          total,
          scenario,
          generation
        ), 200, readinessScenario ? '已买到的货品' : 'Fake 1688');
        return;
      }
      if (url.pathname === '/order/detail') {
        const orderNumber = url.searchParams.get('order_id') ?? '';
        state.detailRequests[orderNumber] = (state.detailRequests[orderNumber] ?? 0) + 1;
        html(response, detailPage(actualPort, account, orderNumber, scenario));
        return;
      }
      if (url.pathname === '/offer/snapshot') {
        if (scenario === 'normal-product') {
          html(response, `${accountHeader(account)}<h1>普通商品详情</h1><img data-main-image src="/images/main.jpg">`);
        } else if (scenario === 'captcha') {
          html(response, '<h1>滑块验证</h1>');
        } else {
          const query = `order_id=${url.searchParams.get('order_id') ?? ''}&line=${url.searchParams.get('line') ?? ''}${scenario ? `&scenario=${scenario}` : ''}`;
          const source = scenario === 'protocol-relative-image'
            ? `//127.0.0.1:${actualPort}/images/main.jpg?${query}`
            : `http://127.0.0.1:${actualPort}/images/main.jpg?${query}`;
          html(response, `${scenario === 'inner-pages-no-account' ? '' : accountHeader(account)}<p data-snapshot-confirmed="true">您现在查看的是货品快照页面</p>
            ${scenario === 'logo-before-main' ? '<div class="main-logo-v4"><a href="/"><img alt="阿里巴巴" src="data:image/png;base64,iVBORw0KGgo="></a></div>' : ''}
            <div class="main-image"><img data-main-image data-original="${source}"
              srcset="${source} 640w" src="${source}"></div>`);
        }
        return;
      }
      if (url.pathname === '/app/ctf-page/vm-seller-print/buyer-order-print.html') {
        html(response, printPage(account, url.searchParams.get('order_id') ?? '', scenario));
        return;
      }
      html(response, '<h1>Not Found</h1>', 404);
    });
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      actualPort = (server.address() as { port: number }).port;
      resolve(server);
    });
  });
}
