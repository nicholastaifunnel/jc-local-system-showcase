import type { Page } from 'playwright';
import { highestSrcsetUrl, normalizeStatus } from './core.js';
import type { OrderDetail, OrderSummary, ProductLine } from './types.js';
import {
  matchPrintProducts,
  type PrintProductMatch,
  type PrintProductRow
} from './print-products.js';

export interface SessionState {
  loggedIn: boolean;
  captcha: boolean;
  accountName: string;
  accountId: string;
}

export type PageAccessState = 'READY' | 'LOGIN_REQUIRED' | 'CAPTCHA_REQUIRED' | 'PAGE_NOT_READY' | 'STRUCTURE_UNKNOWN';

export async function explicitPageAccessState(page: Page): Promise<PageAccessState> {
  const url = page.url();
  const body = await page.locator('body').innerText().catch(() => '');
  const readyState = await page.evaluate(() => document.readyState).catch(() => 'loading');
  const loginPrompt = await page.getByText(/扫码登录|请先登录|登录后(?:查看|继续)|立即登录|^\s*请登录\s*$/).count().catch(() => 0) > 0;
  const captchaPrompt = await page.getByText(/验证码|滑块验证|安全验证|访问过于频繁/).count().catch(() => 0) > 0;
  if (captchaPrompt || /验证码|滑块验证|安全验证|访问过于频繁/.test(body)) return 'CAPTCHA_REQUIRED';
  if (/login|signin|member\/login/i.test(new URL(url, 'https://www.1688.com').pathname) ||
      loginPrompt || /扫码登录|请先登录|登录后(?:查看|继续)|立即登录|^\s*请登录\s*$/m.test(body)) {
    return 'LOGIN_REQUIRED';
  }
  const shadowHosts = await page.locator('*').evaluateAll((nodes) =>
    nodes.some((node) => Boolean(node.shadowRoot))
  ).catch(() => false);
  if (readyState !== 'complete' || (body.trim().length === 0 && !shadowHosts)) return 'PAGE_NOT_READY';
  if (/Not Found|页面不存在|系统繁忙|加载失败/.test(body)) return 'STRUCTURE_UNKNOWN';
  return 'READY';
}

export function is1688BuyerOrderListUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.hostname === 'air.1688.com' &&
      url.pathname === '/app/ctf-page/trade-order-list/buyer-order-list.html';
  } catch {
    return false;
  }
}

async function firstText(page: Page, selector: string): Promise<string> {
  const target = page.locator(selector).first();
  if (await target.count() === 0) return '';
  return (await target.textContent() ?? '').replace(/\s+/g, ' ').trim();
}

export async function sessionState(page: Page): Promise<SessionState> {
  const body = await page.locator('body').innerText().catch(() => '');
  const title = await page.title().catch(() => '');
  const captcha = await page.getByText(/验证码|滑块验证|安全验证/).count().catch(() => 0) > 0 ||
    /验证码|滑块验证|安全验证/.test(body);
  const loginPrompt = await page.getByText(/扫码登录|请登录|立即登录/).count().catch(() => 0) > 0 ||
    /扫码登录|请登录|立即登录/.test(body);

  // Playwright locators pierce open Shadow DOM. The current 1688 order page renders
  // ali-bar and app-root entirely inside shadow roots, so document.querySelector()
  // and document.body.innerText alone cannot detect a completed login.
  const fakeAccount = page.locator('[data-collector-account]').first();
  const fakeAccountName = await fakeAccount.count() > 0
    ? (await fakeAccount.getAttribute('data-collector-account') ?? await firstText(page, '[data-collector-account]'))
    : '';
  const fakeAccountId = await fakeAccount.count() > 0
    ? await fakeAccount.getAttribute('data-collector-account-id') ?? fakeAccountName
    : '';
  const realAccountName = await firstText(page, '.userInfo.logged .userNick.cbu-translate-disable') ||
    await firstText(page, '.loginPop .userNick');
  const firstOrderHeader = await firstText(page, '.order-item-header');
  const orderAccountName = firstOrderHeader.match(/下单账号\s+(.+?)\s+\d{4}[-/.]\d{1,2}[-/.]\d{1,2}/)?.[1]?.trim() ?? '';
  const accountName = fakeAccountName || realAccountName || orderAccountName;
  const accountId = fakeAccountId || realAccountName || orderAccountName;

  const fakeOrderCards = await page.locator('[data-order-card]').count() > 0;
  const realOrderCards = await page.locator('.order-item-header, .order-id').count() > 0;
  const loggedUserMenu = await page.locator('.userInfo.logged').count() > 0 &&
    await page.getByText('退出登录', { exact: true }).count().catch(() => 0) > 0;
  const activeOrderPage = await page.getByText('已买到的货品', { exact: true }).count().catch(() => 0) > 0;
  const trustedOrderRoute = is1688BuyerOrderListUrl(page.url()) &&
    title.includes('已买到的货品') &&
    await page.locator('app-root').count() > 0;
  const loggedIn = !captcha && !loginPrompt && (
    Boolean(accountName) ||
    fakeOrderCards ||
    realOrderCards ||
    loggedUserMenu ||
    (trustedOrderRoute && activeOrderPage)
  );

  return {
    loggedIn,
    captcha,
    accountName: accountName || '1688账号',
    accountId
  };
}

export async function parseOrderCards(page: Page): Promise<OrderSummary[]> {
  const nodes = page.locator(
    '[data-order-card], [data-testid="order-card"], order-item'
  );
  await nodes.first().waitFor({ state: 'attached', timeout: 15_000 }).catch(() => undefined);
  const rows: Array<{
    orderNumber: string;
    orderTime: string;
    rawStatus: string;
    detailUrl: string;
  }> = await nodes.evaluateAll((elements) => {
    const results: Array<{
      orderNumber: string;
      orderTime: string;
      rawStatus: string;
      detailUrl: string;
    }> = [];
    for (const element of elements) {
      const roots: Array<Element | ShadowRoot> = element.shadowRoot
        ? [element, element.shadowRoot]
        : [element];
      for (let index = 0; index < roots.length; index += 1) {
        const root = roots[index]!;
        for (const descendant of Array.from(root.querySelectorAll('*'))) {
          if (descendant.shadowRoot) roots.push(descendant.shadowRoot);
        }
      }

      let headerElement: Element | null = null;
      let statusElement: Element | null = null;
      for (const root of roots) {
        headerElement ??= root.querySelector('.order-item-header');
        statusElement ??= root.querySelector('.order-status, [data-order-status], .status');
      }
      const header = (
        (headerElement as HTMLElement | null)?.innerText ??
        headerElement?.textContent ??
        ''
      ).replace(/\s+/g, ' ').trim();
      let combinedText = header;
      if (!combinedText) {
        const textParts: string[] = [];
        for (const root of roots) {
          textParts.push((
            (root as HTMLElement).innerText ??
            root.textContent ??
            ''
          ).replace(/\s+/g, ' ').trim());
        }
        combinedText = textParts.join(' ');
      }
      const trackerArgs = element.getAttribute('data-tracker-args') ?? '';
      const orderNumber = element.getAttribute('data-order-number') ??
        trackerArgs.match(/(?:^|&)orderId=(\d{8,30})(?:&|$)/)?.[1] ??
        combinedText.match(/(?:订单号|交易订单号)\s*[:：]?\s*(\d{8,30})/)?.[1] ?? '';
      const orderTime = element.getAttribute('data-order-time') ??
        combinedText.match(/\d{4}[-/.]\d{1,2}[-/.]\d{1,2}\s+\d{1,2}:\d{2}(?::\d{2})?/)?.[0] ?? '';
      const rawStatus = element.getAttribute('data-order-status') ??
        (
          (statusElement as HTMLElement | null)?.innerText ??
          statusElement?.textContent ??
          ''
        ).replace(/\s+/g, ' ').trim();
      let detailUrl = '';
      for (const root of roots) {
        for (const link of Array.from(root.querySelectorAll('a[href]'))) {
          const label = (
            (link as HTMLElement).innerText ??
            link.textContent ??
            ''
          ).replace(/\s+/g, ' ').trim();
          const href = link.getAttribute('href') ?? '';
          if (/订单详情/.test(label) || /trade-order-detail|order.*detail|detail.*order/i.test(href)) {
            detailUrl = new URL(href, window.location.href).toString();
            break;
          }
        }
        if (detailUrl) break;
      }
      if (orderNumber && rawStatus && detailUrl) {
        results.push({ orderNumber, orderTime, rawStatus: rawStatus.trim(), detailUrl });
      }
    }
    return results;
  });
  const unique = new Map<string, typeof rows[number]>();
  for (const row of rows) if (!unique.has(row.orderNumber)) unique.set(row.orderNumber, row);
  return [...unique.values()].map((row) => ({ ...row, normalizedStatus: normalizeStatus(row.rawStatus) }));
}

function clean(value: string | undefined): string {
  return (value ?? '').replace(/\s+/g, ' ').trim();
}

export async function parseOrderDetail(page: Page, summary: OrderSummary): Promise<OrderDetail> {
  const data = await page.evaluate(() => {
    const body = document.body?.innerText ?? '';
    const orderNumber = document.querySelector<HTMLElement>('[data-detail-order-number]')?.dataset.detailOrderNumber ??
      body.match(/(?:订单号|交易订单号)\s*[:：]?\s*(\d{8,30})/)?.[1] ?? '';
    const rawStatus = document.querySelector<HTMLElement>('[data-detail-status]')?.dataset.detailStatus ??
      document.querySelector<HTMLElement>('[data-detail-status]')?.innerText ?? '';
    const sellerName = document.querySelector<HTMLElement>('[data-seller-name]')?.dataset.sellerName ??
      document.querySelector<HTMLElement>('[data-seller-name]')?.innerText ?? '';
    const lineNodes = Array.from(document.querySelectorAll<HTMLElement>(
      '[data-product-line], [data-testid="product-line"], tr[class*="product"]'
    )).filter((node) => {
      const text = node.innerText;
      return !/^(运费|服务费|优惠|店铺|物流|推荐商品|售后)/.test(text.trim()) &&
        Boolean(node.querySelector('a[href]'));
    });
    const productLines = lineNodes.map((node, index) => {
      const anchor = Array.from(node.querySelectorAll<HTMLAnchorElement>('a[href]')).find((a) =>
        /snapshot|快照|offer/i.test(a.href) || Boolean(a.dataset.snapshotUrl)
      ) ?? node.querySelector<HTMLAnchorElement>('a[href]');
      return {
        lineIndex: index + 1,
        productTitle: node.dataset.productTitle ?? node.querySelector<HTMLElement>('[data-product-title]')?.innerText ?? anchor?.innerText ?? '',
        specification: node.dataset.specification ?? node.querySelector<HTMLElement>('[data-specification]')?.innerText ?? '',
        quantity: node.dataset.quantity ?? node.querySelector<HTMLElement>('[data-quantity]')?.innerText ?? '',
        unitPrice: node.dataset.unitPrice ?? node.querySelector<HTMLElement>('[data-unit-price]')?.innerText ?? '',
        productStatus: node.dataset.productStatus ?? node.querySelector<HTMLElement>('[data-product-status]')?.innerText ?? '',
        snapshotUrl: anchor?.dataset.snapshotUrl ?? anchor?.href ?? ''
      };
    });
    const printAnchor = Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href]')).find((a) => a.innerText.trim() === '打印订单详情');
    return {
      body,
      orderNumber,
      rawStatus,
      sellerName,
      freight: document.querySelector<HTMLElement>('[data-freight]')?.innerText ?? '',
      amountPayable: document.querySelector<HTMLElement>('[data-amount-payable]')?.innerText ?? '',
      printUrl: printAnchor?.href ?? '',
      productLines
    };
  });
  let resolved = data;
  if (data.orderNumber !== summary.orderNumber || !data.rawStatus || data.productLines.length === 0 || !data.printUrl) {
    const realRows = page.locator('tr.table-row').filter({ has: page.locator('.order-table-goods') });
    const count = await realRows.count();
    if (count > 0) {
      const productLines = [];
      for (let index = 0; index < count; index += 1) {
        const row = realRows.nth(index);
        const text = async (...selectors: string[]) => {
          for (const selector of selectors) {
            const target = row.locator(selector).first();
            if (await target.count() === 0) continue;
            const value = clean((await target.textContent({ timeout: 1_000 }).catch(() => '')) ?? '');
            if (value) return value;
          }
          return '';
        };
        const snapshot = row.locator(
          '.order-table-goods a[href*="offer_snapshot"], .order-table-goods a[href*="/offer/snapshot"]'
        ).first();
        const snapshotHref = await snapshot.count() > 0
          ? await snapshot.getAttribute('href', { timeout: 1_000 }).catch(() => '') ?? ''
          : '';
        productLines.push({
          lineIndex: index + 1,
          productTitle: await text('.order-table-goods .goods-info > a'),
          specification: await text('.order-table-goods .sku'),
          quantity: await text('.order-table-number .product-number', '.order-table-number'),
          unitPrice: await text('.order-table-pay .pay', '.order-table-pay'),
          productStatus: await text('.order-table-status .order-table-status-label', '.order-table-status'),
          snapshotUrl: snapshotHref ? new URL(snapshotHref, page.url()).toString() : ''
        });
      }
      const printControl = page.getByText('打印订单详情', { exact: true }).first();
      const printControlCount = await printControl.count();
      const directPrintUrl = data.printUrl || (
        printControlCount > 0
          ? await printControl.getAttribute('href', { timeout: 1_000 }).catch(() => '') ?? ''
          : ''
      );
      const currentUrl = new URL(page.url());
      const orderFromUrl = currentUrl.searchParams.get('orderId') ?? currentUrl.searchParams.get('order_id') ?? '';
      const printUrl = /buyer-order-print\.html/.test(directPrintUrl)
        ? new URL(directPrintUrl, page.url()).toString()
        : printControlCount > 0
          ? `https://air.1688.com/app/ctf-page/vm-seller-print/buyer-order-print.html?order_id=${encodeURIComponent(summary.orderNumber)}`
          : '';
      resolved = {
        ...data,
        orderNumber: orderFromUrl || summary.orderNumber,
        rawStatus: summary.rawStatus,
        printUrl,
        productLines
      };
    }
  }
  if (resolved.orderNumber !== summary.orderNumber) throw new Error('ORDER_DETAIL_ORDER_MISMATCH');
  if (!resolved.rawStatus) throw new Error('ORDER_DETAIL_STATUS_MISSING');
  if (resolved.productLines.length === 0) throw new Error('ORDER_DETAIL_PRODUCT_TABLE_MISSING');
  if (resolved.productLines.some((line) => !line.productTitle || !line.snapshotUrl)) {
    throw new Error('ORDER_DETAIL_PRODUCT_STRUCTURE_UNKNOWN');
  }
  if (!resolved.printUrl) throw new Error('PRINT_ORDER_DETAIL_LINK_MISSING');
  const productLines: ProductLine[] = resolved.productLines.map((line) => ({
    lineIndex: line.lineIndex,
    productTitle: clean(line.productTitle),
    specification: clean(line.specification),
    quantity: clean(line.quantity),
    unitPrice: clean(line.unitPrice),
    productStatus: clean(line.productStatus),
    snapshotUrl: line.snapshotUrl,
    imageStatus: 'PENDING',
    finalImageFilename: null
  }));
  return {
    ...summary,
    rawStatus: clean(resolved.rawStatus),
    normalizedStatus: normalizeStatus(resolved.rawStatus),
    sellerName: clean(resolved.sellerName),
    freight: clean(resolved.freight),
    amountPayable: clean(resolved.amountPayable),
    printUrl: resolved.printUrl,
    productLines
  };
}

export interface SnapshotMainImage {
  url: string;
  source: 'currentSrc' | 'srcset' | 'link' | 'src' | 'lazy' | 'css';
}

export class SnapshotMainImageError extends Error {
  constructor(code: string, readonly evidence: {
    confirmed: boolean;
    mainSelector: string | null;
    mainVisible: boolean;
    selectorCounts: number[];
    sourcePresent: boolean[];
    usableSourcePresent: boolean[];
  }) {
    super(code);
  }
}

// 1688 uses this camera icon while the main product image is lazy-loading.
// Never download/convert it as product evidence; let the existing bounded poll
// wait for the real image or another source on the same main-image element.
export function isSnapshotImagePlaceholder(value: string, baseUrl: string): boolean {
  try {
    const url = new URL(value, baseUrl);
    return !['http:', 'https:'].includes(url.protocol) ||
      /\/images\/app\/detail\/public\/camera\.gif$/i.test(url.pathname);
  } catch {
    return true;
  }
}

export async function confirmSnapshotAndMainImage(page: Page): Promise<SnapshotMainImage> {
  const result = await page.evaluate(() => {
    const body = document.body?.innerText ?? '';
    const confirmed = /您现在查看的是货品快照页面|货品快照|成交快照/.test(body) ||
      Boolean(document.querySelector('[data-snapshot-confirmed="true"]'));
    const mainSelectors = [
      '[data-main-image]',
      '[data-role="main-image"]',
      '.img-wrap img',
      '.main-image img',
      '.mod-detail-gallery img',
      '.detail-gallery img'
    ];
    const match = mainSelectors
      .map((selector) => ({ selector, element: document.querySelector<HTMLImageElement>(selector) }))
      .find(({ element }) => element != null);
    const main = match?.element ?? null;
    const link = main?.closest<HTMLAnchorElement>('a[href]')?.href ?? '';
    const cssHost = main ?? document.querySelector<HTMLElement>(
      '[data-main-image], [data-role="main-image"], .main-image'
    );
    const cssValue = cssHost ? getComputedStyle(cssHost).backgroundImage : '';
    const css = cssValue.match(/url\((['"]?)(.*?)\1\)/)?.[2] ?? '';
    return {
      confirmed,
      mainSelector: match?.selector ?? null,
      mainVisible: Boolean(main && main.getClientRects().length &&
        getComputedStyle(main).visibility !== 'hidden'),
      selectorCounts: mainSelectors.map((selector) => document.querySelectorAll(selector).length),
      currentSrc: main?.currentSrc ?? '',
      srcset: main?.srcset ?? '',
      link,
      src: main?.src ?? '',
      lazy: main?.dataset.src ?? main?.dataset.lazyload ?? main?.dataset.original ?? main?.dataset.zoomImage ?? '',
      css
    };
  });
  const candidates: Array<[SnapshotMainImage['source'], string]> = [
    ['currentSrc', result.currentSrc],
    ['srcset', highestSrcsetUrl(result.srcset) ?? ''],
    ['link', result.link],
    ['src', result.src],
    ['lazy', result.lazy],
    ['css', result.css]
  ];
  const evidence = {
    confirmed: result.confirmed,
    mainSelector: result.mainSelector,
    mainVisible: result.mainVisible,
    selectorCounts: result.selectorCounts,
    sourcePresent: candidates.map(([, value]) => Boolean(value.trim())),
    usableSourcePresent: candidates.map(([, value]) => Boolean(value.trim()) &&
      !isSnapshotImagePlaceholder(value, page.url()))
  };
  if (!result.confirmed) throw new SnapshotMainImageError('SNAPSHOT_PAGE_NOT_CONFIRMED', evidence);
  const selected = candidates.find(([, value]) => value.trim() &&
    !isSnapshotImagePlaceholder(value, page.url()));
  if (!selected) throw new SnapshotMainImageError('SNAPSHOT_MAIN_IMAGE_MISSING', evidence);
  return { source: selected[0], url: new URL(selected[1], page.url()).toString() };
}

export async function validatePrintPage(
  page: Page,
  orderNumber: string,
  expectedProducts: number | ProductLine[]
): Promise<PrintProductMatch> {
  const result = await page.evaluate(() => {
    const body = document.body?.innerText ?? '';
    const rows: Array<{
      ordinal: number;
      itemCode: string;
      productTitle: string;
      specification: string;
      quantity: string;
      unitPrice: string;
    }> = [];
    for (const table of Array.from(document.querySelectorAll('table')).filter((element) => {
      const style = getComputedStyle(element);
      return style.display !== 'none' && style.visibility !== 'hidden' &&
        !(element as HTMLElement).hidden && element.getClientRects().length > 0;
    })) {
      const headerCells = Array.from(table.querySelectorAll('thead th, thead td')).map((cell) =>
        (cell.textContent ?? '').replace(/\s+/g, ' ').trim()
      );
      const headerText = headerCells.join('|');
      if (!['货品名称', '规格', '数量', '单价'].every((label) => headerText.includes(label))) continue;
      const ordinalColumn = headerCells.findIndex((header) => /^序号$/.test(header));
      const itemCodeColumn = headerCells.findIndex((header) => /^货号$/.test(header));
      const titleColumn = headerCells.findIndex((header) => /货品名称/.test(header));
      const specificationColumn = headerCells.findIndex((header) => /^规格$/.test(header));
      const quantityColumn = headerCells.findIndex((header) => /^数量$/.test(header));
      const unitPriceColumn = headerCells.findIndex((header) => /^单价/.test(header));
      if ([titleColumn, specificationColumn, quantityColumn, unitPriceColumn].some((index) => index < 0)) continue;
      for (const row of Array.from(table.querySelectorAll('tbody tr')).filter((element) => {
        const style = getComputedStyle(element);
        return style.display !== 'none' && style.visibility !== 'hidden' &&
          !(element as HTMLElement).hidden && element.getClientRects().length > 0;
      })) {
        const cells = Array.from(row.querySelectorAll(':scope > th, :scope > td')).map((cell) =>
          (cell.textContent ?? '').replace(/\s+/g, ' ').trim()
        );
        const explicit = row as HTMLElement;
        const ordinalText = explicit.dataset.ordinal ?? cells[ordinalColumn] ?? '';
        const ordinal = Number.parseInt(ordinalText, 10);
        const productTitle = explicit.dataset.productTitle ?? cells[titleColumn] ?? '';
        const specification = explicit.dataset.specification ?? cells[specificationColumn] ?? '';
        const quantity = explicit.dataset.quantity ?? cells[quantityColumn] ?? '';
        const unitPrice = explicit.dataset.unitPrice ?? cells[unitPriceColumn] ?? '';
        const itemCode = explicit.dataset.itemCode ?? (itemCodeColumn >= 0 ? cells[itemCodeColumn] ?? '' : '');
        if (!Number.isSafeInteger(ordinal) || !productTitle || !quantity) continue;
        rows.push({ ordinal, itemCode, productTitle, specification, quantity, unitPrice });
      }
    }
    return { body, rows };
  });
  if (/扫码登录|请登录/.test(result.body)) throw new Error('LOGIN_EXPIRED');
  if (/验证码|滑块验证|安全验证/.test(result.body)) throw new Error('CAPTCHA_REQUIRED');
  if (!result.body.includes(orderNumber)) throw new Error('PRINT_PAGE_ORDER_MISMATCH');
  if (!/订单详情单|交易订单号/.test(result.body) || result.rows.length === 0) {
    throw new Error('PRINT_PAGE_PRODUCT_TABLE_MISSING');
  }
  if (typeof expectedProducts === 'number') {
    if (result.rows.length !== expectedProducts) throw new Error('PRODUCT_ORDER_MISMATCH');
    const printRows = result.rows as PrintProductRow[];
    return {
      printRows,
      printOrderToDetailIndices: printRows.map((_, index) => index)
    };
  }
  return matchPrintProducts(result.rows as PrintProductRow[], expectedProducts);
}
