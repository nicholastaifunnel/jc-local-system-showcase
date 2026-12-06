import type http from 'node:http';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startFake1688 } from '../../src/fake-server.js';
import {
  confirmSnapshotAndMainImage,
  SnapshotMainImageError,
  explicitPageAccessState,
  is1688BuyerOrderListUrl,
  parseOrderDetail,
  sessionState,
  validatePrintPage
} from '../../src/page-parsers.js';
import { normalizedPdfMatchText, renderPdfDirect, validatePdf } from '../../src/pdf.js';
import { fetchImageWithBrowserSession, verifyImage } from '../../src/storage.js';
import { duplicatedPrintWFixture } from '../fixtures/duplicated-print-w.js';
import { emptySpecificationPrintFixture } from '../fixtures/empty-specification-print.js';
import type { ProductLine } from '../../src/types.js';

const order = '50000000000000000001';
let fake: http.Server;
let port: number;
let browser: Browser;
let context: BrowserContext;
let page: Page;

beforeEach(async () => {
  fake = await startFake1688(0);
  port = (fake.address() as { port: number }).port;
  browser = await chromium.launch({ headless: true });
  context = await browser.newContext();
  page = await context.newPage();
  await page.goto(`http://127.0.0.1:${port}/fake/login?account=ACCOUNT_A`);
});

afterEach(async () => {
  await browser.close();
  await new Promise<void>((resolve) => fake.close(() => resolve()));
});

describe('snapshot and print-page fail-closed validation', () => {
  it('recognizes the current 1688 buyer order-list URL', () => {
    expect(is1688BuyerOrderListUrl(
      'https://air.1688.com/app/ctf-page/trade-order-list/buyer-order-list.html?page=1&pageSize=10'
    )).toBe(true);
    expect(is1688BuyerOrderListUrl(
      'https://example.com/app/ctf-page/trade-order-list/buyer-order-list.html'
    )).toBe(false);
  });

  it('detects a logged-in order page rendered inside Shadow DOM after old selectors disappeared', async () => {
    await page.goto(`http://127.0.0.1:${port}/app/ctf-page/trade-order-list/buyer-order-list.html`);
    expect(await page.evaluate(() => document.querySelectorAll('[data-order-card]').length)).toBe(0);
    expect(await page.locator('[data-order-card]').count()).toBeGreaterThan(0);
    expect(await sessionState(page)).toMatchObject({
      loggedIn: true,
      captcha: false,
      accountName: 'ACCOUNT_A',
      accountId: 'ACCOUNT_A'
    });
  });

  it('requires a confirmed transaction snapshot and chooses its first main image', async () => {
    await page.goto(`http://127.0.0.1:${port}/offer/snapshot?order_id=${order}&line=1`);
    expect(await confirmSnapshotAndMainImage(page)).toEqual({
      source: 'currentSrc',
      url: `http://127.0.0.1:${port}/images/main.jpg?order_id=${order}&line=1`
    });
  });

  it('does not mistake a main-logo image for the product main image', async () => {
    await page.goto(`http://127.0.0.1:${port}/offer/snapshot?order_id=${order}&line=1&scenario=logo-before-main`);
    const image = await confirmSnapshotAndMainImage(page);
    expect(image.url).toContain('/images/main.jpg');
    expect(image.url).not.toContain('data:image');
  });

  it('waits past the real 1688 camera placeholder instead of accepting it as a product image', async () => {
    await page.setContent(`<div>货品快照</div><div class="img-wrap"><img
      src="https://cbu01.alicdn.com/images/app/detail/public/camera.gif"></div>`);
    await expect(confirmSnapshotAndMainImage(page)).rejects.toThrow('SNAPSHOT_MAIN_IMAGE_MISSING');
    // The same main-image element becomes ready after lazy loading.
    await page.locator('.img-wrap img').evaluate((img) => {
      img.setAttribute('src', '/images/main.jpg');
    });
    expect((await confirmSnapshotAndMainImage(page)).url).toContain('/images/main.jpg');
  });

  it('uses a real lazy source on the same main element when currentSrc is the camera icon', async () => {
    await page.setContent(`<div>货品快照</div><div class="img-wrap"><img
      src="https://cbu01.alicdn.com/images/app/detail/public/camera.gif?cached=1"
      data-src="/images/main.jpg"></div><img src="/unrelated.jpg">`);
    expect(await confirmSnapshotAndMainImage(page)).toMatchObject({ source: 'lazy' });
    expect((await confirmSnapshotAndMainImage(page)).url).toContain('/images/main.jpg');
  });

  it('recognizes the operator-provided plain img-wrap structure without downloading an external image', async () => {
    // Preserve the supplied DOM shape; use a synthetic URL and abort its request.
    await page.route('**/operator-sheep.jpg', (route) => route.abort());
    await page.setContent(`<div>您现在查看的是货品快照页面</div>
      <div id="app-vm"><div id="doc" class="flow-snapshot"></div><div id="content">
        <div class="region region-snapshot fd-clr"><div class="mod mod-gallery fd-left">
          <div class="content"><div class="gallery-container"><ul class="gallery">
            <li class="img-vertical" style="display:table"><div class="img-wrap">
              <img src="//images.example.test/operator-sheep.jpg" data-spm-anchor-id="synthetic-anchor">
            </div></li></ul></div></div></div></div></div></div>`);
    const image = await confirmSnapshotAndMainImage(page);
    expect(image.url).toBe('http://images.example.test/operator-sheep.jpg');
    expect(['currentSrc', 'src']).toContain(image.source);
  });

  it('retains bounded structural evidence for a rejected camera image without recording URLs or page text', async () => {
    await page.route('**/camera.gif*', (route) => route.abort());
    await page.setContent(`<div>货品快照</div><div class="img-wrap" style="display:none">
      <img src="https://images.example.test/images/app/detail/public/camera.gif?token=PRIVATE_TOKEN"></div>`);
    const error = await confirmSnapshotAndMainImage(page).catch((value: unknown) => value);
    expect(error).toBeInstanceOf(SnapshotMainImageError);
    const failure = error as SnapshotMainImageError;
    expect(failure.message).toBe('SNAPSHOT_MAIN_IMAGE_MISSING');
    expect(failure.evidence).toMatchObject({
      confirmed: true, mainSelector: '.img-wrap img', mainVisible: false,
      selectorCounts: [0, 0, 1, 0, 0, 0]
    });
    expect(failure.evidence.usableSourcePresent.every((value) => !value)).toBe(true);
    expect(JSON.stringify(failure.evidence)).not.toMatch(/PRIVATE_TOKEN|example.test|货品快照/);
  });

  it('distinguishes a missing snapshot marker from a missing main image', async () => {
    await page.setContent('<div>ordinary product</div>');
    const error = await confirmSnapshotAndMainImage(page).catch((value: unknown) => value);
    expect(error).toBeInstanceOf(SnapshotMainImageError);
    expect((error as SnapshotMainImageError).message).toBe('SNAPSHOT_PAGE_NOT_CONFIRMED');
    expect((error as SnapshotMainImageError).evidence).toMatchObject({ confirmed: false, mainSelector: null });
  });

  it('treats a page without account nickname as ready when no explicit login evidence exists', async () => {
    await page.goto(`http://127.0.0.1:${port}/offer/snapshot?order_id=${order}&line=1&scenario=inner-pages-no-account`);
    expect(await explicitPageAccessState(page)).toBe('READY');
  });

  it('parses real order rows immediately when an optional status selector is absent', async () => {
    const detailUrl = `http://127.0.0.1:${port}/order/detail?order_id=${order}&scenario=real-detail-no-account`;
    await page.goto(detailUrl);
    await page.evaluate(() => {
      for (const node of Array.from(document.querySelectorAll('.order-table-status'))) {
        node.textContent = '待收货';
      }
      for (const original of Array.from(document.querySelectorAll<HTMLElement>(
        '.order-table-goods, .order-table-number, .order-table-pay, .order-table-status'
      ))) {
        const host = document.createElement('div');
        host.className = original.className;
        const nestedShadow = host.attachShadow({ mode: 'open' });
        while (original.firstChild) nestedShadow.append(original.firstChild);
        original.replaceWith(host);
      }
      const table = document.querySelector('table');
      const host = document.createElement('div');
      const shadow = host.attachShadow({ mode: 'open' });
      if (table) shadow.append(table);
      const printButton = document.createElement('button');
      printButton.textContent = '打印订单详情';
      shadow.append(printButton);
      document.body.replaceChildren(host);
    });
    const startedAt = Date.now();
    const detail = await Promise.race([
      parseOrderDetail(page, {
        orderNumber: order,
        orderTime: '2026-07-24 08:00:00',
        rawStatus: '待收货',
        normalizedStatus: 'READY_TO_COLLECT',
        detailUrl
      }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('ORDER_DETAIL_PARSE_STALLED')), 2_000)
      )
    ]);
    expect(Date.now() - startedAt).toBeLessThan(2_000);
    expect(detail.productLines).toHaveLength(4);
    expect(detail.productLines.map((line) => line.productTitle)).toEqual([
      '测试商品1',
      '测试商品2',
      '测试商品3',
      '测试商品4'
    ]);
  });

  it('distinguishes explicit login and captcha pages', async () => {
    await page.goto(`http://127.0.0.1:${port}/app/ctf-page/vm-seller-print/buyer-order-print.html?order_id=${order}&scenario=login`);
    expect(await explicitPageAccessState(page)).toBe('LOGIN_REQUIRED');
    await page.goto(`http://127.0.0.1:${port}/app/ctf-page/vm-seller-print/buyer-order-print.html?order_id=${order}&scenario=captcha`);
    expect(await explicitPageAccessState(page)).toBe('CAPTCHA_REQUIRED');
  });

  it('rejects an ordinary current product page', async () => {
    await page.goto(`http://127.0.0.1:${port}/offer/snapshot?order_id=${order}&line=1&scenario=normal-product`);
    await expect(confirmSnapshotAndMainImage(page)).rejects.toThrow('SNAPSHOT_PAGE_NOT_CONFIRMED');
  });

  it('rejects a print page whose order number does not match', async () => {
    await page.goto(`http://127.0.0.1:${port}/app/ctf-page/vm-seller-print/buyer-order-print.html?order_id=${order}&scenario=wrong-order`);
    await expect(validatePrintPage(page, order, 4)).rejects.toThrow('PRINT_PAGE_ORDER_MISMATCH');
  });

  it('rejects a print page with no product table', async () => {
    await page.goto(`http://127.0.0.1:${port}/app/ctf-page/vm-seller-print/buyer-order-print.html?order_id=${order}&scenario=missing-products`);
    await expect(validatePrintPage(page, order, 4)).rejects.toThrow('PRINT_PAGE_PRODUCT_TABLE_MISSING');
  });

  it('rejects a print login page', async () => {
    await page.goto(`http://127.0.0.1:${port}/app/ctf-page/vm-seller-print/buyer-order-print.html?order_id=${order}&scenario=login`);
    await expect(validatePrintPage(page, order, 4)).rejects.toThrow('LOGIN_EXPIRED');
  });

  it('rejects a print captcha page', async () => {
    await page.goto(`http://127.0.0.1:${port}/app/ctf-page/vm-seller-print/buyer-order-print.html?order_id=${order}&scenario=captcha`);
    await expect(validatePrintPage(page, order, 4)).rejects.toThrow('CAPTCHA_REQUIRED');
  });

  it('blocks detail/print product order mismatch', async () => {
    await page.goto(`http://127.0.0.1:${port}/app/ctf-page/vm-seller-print/buyer-order-print.html?order_id=${order}`);
    await expect(validatePrintPage(page, order, 3)).rejects.toThrow('PRODUCT_ORDER_MISMATCH');
  });

  it('reads all visible split product tables and reconciles a different print order', async () => {
    const detailUrl = `http://127.0.0.1:${port}/order/detail?order_id=${order}&scenario=split-print-reordered`;
    await page.goto(detailUrl);
    const detail = await parseOrderDetail(page, {
      orderNumber: order,
      orderTime: '2026-07-24 08:00:00',
      rawStatus: '待收货',
      normalizedStatus: 'READY_TO_COLLECT',
      detailUrl
    });
    expect(detail.productLines).toHaveLength(8);
    await page.goto(`http://127.0.0.1:${port}/app/ctf-page/vm-seller-print/buyer-order-print.html?order_id=${order}&scenario=split-print-reordered`);
    const validation = await validatePrintPage(page, order, detail.productLines);
    expect(validation.printRows).toHaveLength(8);
    expect(validation.printOrderToDetailIndices).toEqual([7, 0, 1, 2, 3, 4, 5, 6]);
  });

  it('ignores hidden duplicate template tables while counting split print rows', async () => {
    const detailUrl = `http://127.0.0.1:${port}/order/detail?order_id=${order}&scenario=split-print-hidden`;
    await page.goto(detailUrl);
    const detail = await parseOrderDetail(page, {
      orderNumber: order,
      orderTime: '2026-07-24 08:00:00',
      rawStatus: '待收货',
      normalizedStatus: 'READY_TO_COLLECT',
      detailUrl
    });
    await page.goto(`http://127.0.0.1:${port}/app/ctf-page/vm-seller-print/buyer-order-print.html?order_id=${order}&scenario=split-print-hidden`);
    expect((await validatePrintPage(page, order, detail.productLines)).printRows).toHaveLength(8);
  });

  it('matches the current single-table print template when full item codes contain spaces', async () => {
    const products: ProductLine[] = [
      ['同名解压商品完整名称', '颜色: 插卡乌龟粘粘手 货号: 插卡梦幻蝴蝶', '60'],
      ['同名解压商品完整名称', '颜色: 插卡梦幻蝴蝶 货号: 插卡梦幻蝴蝶', '60'],
      ['同名贴纸商品完整名称', '颜色: HJ4189 汐浪乐章摇摇乐贴纸 货号: HJ4180 扑扑兔绵小窝迷你摆件', '54'],
      ['同名贴纸商品完整名称', '颜色: HJ4188 胖达小铺迷你树脂摆件 货号: HJ4180 扑扑兔绵小窝迷你摆件', '54']
    ].map(([productTitle, specification, quantity], index) => ({
      lineIndex: index + 1,
      productTitle: productTitle!,
      specification: specification!,
      quantity: quantity!,
      unitPrice: '2.45 元/件',
      productStatus: '已发货',
      snapshotUrl: `https://example.test/${index + 1}`,
      imageStatus: 'COMPLETE',
      finalImageFilename: `${index + 1}.jpg`
    }));
    await page.setContent(`
      <h1>订单详情单</h1><p>交易订单号：${order}</p>
      <table><thead><tr><th>序号</th><th>货号</th><th>货品名称</th><th>规格</th><th>数量</th><th>单价</th></tr></thead><tbody>
        <tr><td>1</td><td>插卡梦幻蝴蝶</td><td>同名解压商品完整名称</td><td>颜色：插卡乌龟粘粘手</td><td>60</td><td>2.45 元/件</td></tr>
        <tr><td>2</td><td>插卡梦幻蝴蝶</td><td>同名解压商品完整名称</td><td>颜色：插卡梦幻蝴蝶</td><td>60</td><td>2.45 元/件</td></tr>
        <tr><td>3</td><td>HJ4180 扑扑兔绵小窝迷你摆件</td><td>同名贴纸商品完整名称</td><td>颜色：HJ4189 汐浪乐章摇摇乐贴纸</td><td>54</td><td>2.45 元/件</td></tr>
        <tr><td>4</td><td>HJ4180 扑扑兔绵小窝迷你摆件</td><td>同名贴纸商品完整名称</td><td>颜色：HJ4188 胖达小铺迷你树脂摆件</td><td>54</td><td>2.45 元/件</td></tr>
      </tbody></table>
    `);
    const validation = await validatePrintPage(page, order, products);
    expect(validation.printRows).toHaveLength(4);
    expect(validation.printOrderToDetailIndices).toEqual([0, 1, 2, 3]);
  });

  it('parses and strictly matches all three sanitized empty-specification placeholder rows', async () => {
    const fixture = emptySpecificationPrintFixture;
    await page.setContent(`
      <h1>订单详情单</h1><p>交易订单号：${fixture.orderId}</p>
      <table><thead><tr><th>序号</th><th>货号</th><th>货品名称</th><th>规格</th><th>数量</th><th>单价</th></tr></thead><tbody>
        ${fixture.detectedPrintRows.map((row) => `
          <tr><td>${row.ordinal}</td><td>${row.itemCode}</td><td>${row.productTitle}</td>
          <td>${row.specification}</td><td>${row.quantity}</td><td>${row.unitPrice}</td></tr>
        `).join('')}
      </tbody></table>
    `);
    const validation = await validatePrintPage(page, fixture.orderId, fixture.expectedProducts);
    expect(validation.printRows).toHaveLength(3);
    expect(validation.printOrderToDetailIndices).toEqual([0, 1, 2]);
    expect(validation.printRows.map((row) => row.specification)).toEqual(['--', '--', '--']);
  });

  it('validates the sanitized two-product duplicated print-side W fixture', async () => {
    const fixture = duplicatedPrintWFixture;
    await page.setContent(`
      <h1>订单详情单</h1><p>交易订单号：${fixture.orderId}</p>
      <div>合计</div><div>实付款</div>
      <table><thead><tr><th>序号</th><th>货号</th><th>货品名称</th><th>规格</th><th>数量</th><th>单价</th></tr></thead><tbody>
        ${fixture.detectedPrintRows.map((row) => `
          <tr><td>${row.ordinal}</td><td>${row.itemCode}</td><td>${row.productTitle}</td>
          <td>${row.specification}</td><td>${row.quantity}</td><td>${row.unitPrice}</td></tr>
        `).join('')}
      </tbody></table>
    `);
    const validation = await validatePrintPage(page, fixture.orderId, fixture.expectedProducts);
    expect(validation.printRows).toHaveLength(2);
    expect(validation.printOrderToDetailIndices).toEqual([0, 1]);
    expect(validation.printRows[0]!.specification).toBe('灯光颜色：汉堡灯 光源功率：1.6WW');
  });

  it('validates a print page without an account nickname against parsed product facts', async () => {
    const detailUrl = `http://127.0.0.1:${port}/order/detail?order_id=${order}&scenario=inner-pages-no-account`;
    await page.goto(detailUrl);
    const detail = await parseOrderDetail(page, {
      orderNumber: order,
      orderTime: '2026-07-24 08:00:00',
      rawStatus: '待收货',
      normalizedStatus: 'READY_TO_COLLECT',
      detailUrl
    });
    await page.goto(`http://127.0.0.1:${port}/app/ctf-page/vm-seller-print/buyer-order-print.html?order_id=${order}&scenario=inner-pages-no-account`);
    expect((await validatePrintPage(page, order, detail.productLines)).printRows).toHaveLength(4);
  });

  it('rejects an HTML image error response', async () => {
    const response = await context.request.get(`http://127.0.0.1:${port}/images/main.jpg?scenario=error`);
    await expect(verifyImage(await response.body(), response.headers()['content-type'] ?? '')).rejects.toThrow('IMAGE_HTML_RESPONSE');
  });

  it('reuses BrowserContext cookies and snapshot Referer for protected images', async () => {
    const snapshot = `http://127.0.0.1:${port}/offer/snapshot?order_id=${order}&line=1&scenario=image-require-cookie`;
    await page.goto(snapshot);
    const image = await confirmSnapshotAndMainImage(page);
    const cookieProtected = await fetchImageWithBrowserSession({
      request: context.request,
      url: image.url,
      referer: page.url(),
      timeoutMs: 2_000
    });
    expect((await verifyImage(cookieProtected.bytes, cookieProtected.contentType)).extension).toBe('jpg');

    await page.goto(`http://127.0.0.1:${port}/offer/snapshot?order_id=${order}&line=1&scenario=image-require-referer`);
    const refererImage = await confirmSnapshotAndMainImage(page);
    const refererProtected = await fetchImageWithBrowserSession({
      request: context.request,
      url: refererImage.url,
      referer: page.url(),
      timeoutMs: 2_000
    });
    expect(refererProtected.response.status()).toBe(200);
  });

  it('follows a bounded redirect and rejects the resulting login HTML', async () => {
    const downloaded = await fetchImageWithBrowserSession({
      request: context.request,
      url: `http://127.0.0.1:${port}/images/main.jpg?scenario=image-redirect-login`,
      referer: `http://127.0.0.1:${port}/offer/snapshot`,
      timeoutMs: 2_000
    });
    expect(downloaded.redirectCount).toBe(1);
    await expect(verifyImage(downloaded.bytes, downloaded.contentType)).rejects.toThrow('IMAGE_HTML_RESPONSE');
  });

  it('never clicks the print-page print button during validation', async () => {
    await page.goto(`http://127.0.0.1:${port}/app/ctf-page/vm-seller-print/buyer-order-print.html?order_id=${order}`);
    await validatePrintPage(page, order, 4);
    const state = await context.request.get(`http://127.0.0.1:${port}/api/state`).then((response) => response.json()) as {
      printButtonClicks: number;
    };
    expect(state.printButtonClicks).toBe(0);
  });

  it('keeps every product row intact when the printed table crosses an A4 page boundary', async () => {
    const repeatedTitle = '新款二布A5板夹便签本无粘性卡通高颜值学生夹板拍纸本可撕便签本';
    const products: ProductLine[] = Array.from({ length: 6 }, (_, index) => ({
      lineIndex: index + 1,
      productTitle: index >= 4 ? repeatedTitle : `分页测试商品${index + 1}完整名称`,
      specification: `封面颜色：分页测试规格${index + 1}【80张/本】 货号: CODE ${index + 1}`,
      quantity: String((index + 1) * 5),
      unitPrice: `${index + 10}.00 元/本`,
      productStatus: '已发货',
      snapshotUrl: `https://example.test/${index + 1}`,
      imageStatus: 'COMPLETE',
      finalImageFilename: `${index + 1}.jpg`
    }));
    await page.setContent(`
      <style>
        body { font: 16px sans-serif; }
        .preamble { height: 620px; }
        table { width: 100%; border-collapse: collapse; }
        th, td { border: 1px solid #bbb; padding: 12px; }
        tbody tr { height: 92px; }
      </style>
      <h1>订单详情单</h1><p>交易订单号：${order}</p><div class="preamble"></div>
      <table><thead><tr><th>序号</th><th>货品名称</th><th>规格</th><th>数量</th></tr></thead><tbody>
        ${products.map((product) => `<tr><td>${product.lineIndex}</td><td>${product.productTitle}</td>
          <td>${product.specification.replace(/\s货号:.+$/u, '')}</td><td>${product.quantity}</td></tr>`).join('')}
      </tbody></table>
    `);
    const pdf = await validatePdf(await renderPdfDirect(page), order, products);
    const normalizedText = normalizedPdfMatchText(pdf.text);
    expect(pdf.pageCount).toBeGreaterThan(1);
    expect(normalizedText).toContain(normalizedPdfMatchText('分页测试规格6'));
    expect(normalizedText.match(new RegExp(normalizedPdfMatchText(repeatedTitle), 'g'))).toHaveLength(2);
  });
});
