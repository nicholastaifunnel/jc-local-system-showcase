import { expect, test, type Page } from '@playwright/test';

const RECEIVING_CONTEXT_KEY = 'jc:list-context:v1:/receiving';

interface ReceivingListSnapshot {
  anchorId: string | null;
  anchorOffset: number;
  scrollTop: number;
}

async function mockReceivingList(page: Page) {
  const items = [101, 102].map((id) => ({
    id,
    productId: 1000 + id,
    defaultQuantity: 10,
    receivedQuantity: 10,
    productCode: null,
    status: 'draft',
    shortName: `E2E receiving ${id}`,
    liveNameSuffix: '',
    displayLiveName: `E2E receiving ${id}`,
    originalName: `E2E receiving ${id}`,
    originalColor: null,
    originalSpec: null,
    sourceType: 'imported',
    orderNumbers: [`ORDER-${id}`],
    orderNumberLabel: `ORDER-${id}`,
    primaryTracking: `TRACK-${id}`,
    trackingValues: [`TRACK-${id}`],
    shipmentNo: 'E2E-SHIP-001',
    shipmentDisplayName: 'E2E 海运',
    referenceUnitCostMyr: 1,
    hasImage: false,
    imageUrl: null,
  }));
  await page.route('**/api/shipments?*', (route) => route.fulfill({ json: { items: [{ id: 9001, shipment_no: 'E2E-SHIP-001', display_name: 'E2E 海运', workflowStatus: 'in_progress' }] } }));
  await page.route('**/api/receiving?*', (route) => route.fulfill({ json: { items, suggestedCode: 'E2E001', readOnly: false, workflowStatus: 'in_progress' } }));
}

function makeLongReceivingItems({
  shipmentId,
  count = 210,
  status = 'draft',
  isManuallyHidden = false,
  namePrefix = 'E2E long receiving',
  quantity = 10,
}: {
  shipmentId: number;
  count?: number;
  status?: 'draft' | 'confirmed';
  isManuallyHidden?: boolean;
  namePrefix?: string;
  quantity?: number;
}) {
  return Array.from({ length: count }, (_, index) => {
    const id = shipmentId * 1000 + index + 1;
    return {
      id,
      productId: id + 100000,
      defaultQuantity: quantity,
      receivedQuantity: quantity,
      productCode: status === 'confirmed' ? `E2E${String(index + 1).padStart(4, '0')}` : null,
      status,
      isManuallyHidden,
      shortName: `${namePrefix} ${index + 1}`,
      liveNameSuffix: '',
      displayLiveName: `${namePrefix} ${index + 1}`,
      originalName: `${namePrefix} ${index + 1}`,
      originalColor: null,
      originalSpec: 'E2E scroll fixture',
      sourceType: 'import',
      orderNumbers: [`ORDER-${shipmentId}-${index + 1}`],
      orderNumberLabel: `ORDER-${shipmentId}-${index + 1}`,
      primaryTracking: `TRACK-${shipmentId}-${index + 1}`,
      trackingValues: [`TRACK-${shipmentId}-${index + 1}`],
      shipmentNo: `E2E-SHIP-${shipmentId}`,
      shipmentDisplayName: `E2E 海运 ${shipmentId}`,
      referenceUnitCostMyr: 1,
      hasImage: false,
      imageUrl: null,
    };
  });
}

async function mockLongReceivingList(
  page: Page,
  options: {
    shipmentIds?: number[];
    status?: 'draft' | 'confirmed';
    isManuallyHidden?: boolean;
    namePrefix?: string;
    quantity?: number;
  } = {},
) {
  const shipmentIds = options.shipmentIds ?? [9001];
  const itemsByShipment = new Map(
    shipmentIds.map((shipmentId) => [
      shipmentId,
      makeLongReceivingItems({
        shipmentId,
        status: options.status,
        isManuallyHidden: options.isManuallyHidden,
        namePrefix: options.namePrefix,
        quantity: options.quantity,
      }),
    ]),
  );
  const requests: Array<{ method: string; url: string }> = [];

  page.on('request', (request) => {
    if (request.url().includes('/api/')) requests.push({ method: request.method(), url: request.url() });
  });
  await page.route('**/api/shipments?*', (route) => route.fulfill({
    json: {
      items: shipmentIds.map((id) => ({
        id,
        shipment_no: `E2E-SHIP-${id}`,
        display_name: `E2E 海运 ${id}`,
        workflowStatus: 'in_progress',
      })),
    },
  }));
  await page.route('**/api/receiving?*', (route) => {
    const shipmentId = Number(new URL(route.request().url()).searchParams.get('shipmentId'));
    return route.fulfill({
      json: {
        items: itemsByShipment.get(shipmentId) ?? [],
        suggestedCode: 'E2E0001',
        readOnly: false,
        workflowStatus: 'in_progress',
      },
    });
  });

  return { itemsByShipment, requests };
}

async function captureScrolledContext(page: Page): Promise<ReceivingListSnapshot> {
  await expect(page.locator('[data-list-anchor^="receiving:"]')).toHaveCount(210);
  await page.evaluate(() => window.scrollTo({ top: 1800 }));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThanOrEqual(1500);
  await expect.poll(() => page.evaluate((key) => {
    const snapshot = JSON.parse(sessionStorage.getItem(key) ?? 'null') as ReceivingListSnapshot | null;
    return snapshot?.scrollTop ?? 0;
  }, RECEIVING_CONTEXT_KEY)).toBeGreaterThanOrEqual(1500);
  return page.evaluate((key) => JSON.parse(sessionStorage.getItem(key) ?? 'null') as ReceivingListSnapshot, RECEIVING_CONTEXT_KEY);
}

async function expectContextRestored(page: Page, snapshot: ReceivingListSnapshot) {
  await expect(page.locator('[data-list-anchor^="receiving:"]')).toHaveCount(210);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThanOrEqual(1500);
  expect(snapshot.anchorId).toBeTruthy();
  const anchor = page.locator(`[data-list-anchor="${snapshot.anchorId}"]`);
  await expect(anchor).toHaveCount(1);
  const box = await anchor.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.y).toBeGreaterThan(-200);
  expect(box!.y).toBeLessThan(768);
}

function expectNoWriteRequests(requests: Array<{ method: string; url: string }>) {
  expect(requests.filter((request) => !['GET', 'HEAD', 'OPTIONS'].includes(request.method))).toEqual([]);
}

test.describe('list context and pinned bulk actions', () => {
  test('product pool pins one existing bulk bar and clears selection after a hard refresh', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto('/products?tab=all&q=E2E');
    await expect(page.getByTestId('product-pool-table')).toBeVisible({ timeout: 30000 });

    const checkboxes = page.locator('[data-testid^="product-select-"]');
    await expect(checkboxes).toHaveCount(2);
    await checkboxes.nth(0).check();
    await checkboxes.nth(1).check();

    const bar = page.getByTestId('product-bulk-action-bar');
    await expect(bar).toHaveCount(1);
    await expect(bar).toBeVisible();
    await expect(bar).toContainText('已选择 2 件');
    await expect(bar).toHaveCSS('position', 'fixed');
    expect(await page.locator('body').evaluate((body) => body.scrollWidth > window.innerWidth)).toBe(false);

    await page.reload();
    await expect(page.getByTestId('product-pool-search')).toHaveValue('E2E');
    await expect(page.getByTestId('product-bulk-action-bar')).toHaveCount(0);
    await expect(checkboxes.nth(0)).not.toBeChecked();
    await expect(checkboxes.nth(1)).not.toBeChecked();
  });

  test('receiving keeps URL context and clears selection on an explicit status switch', async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await mockReceivingList(page);
    await page.goto('/receiving?status=pending&q=E2E');
    await expect(page.getByTestId('receiving-table')).toBeVisible({ timeout: 30000 });

    const checkbox = page.locator('[data-testid^="receiving-row-"] input[type="checkbox"]').first();
    await expect(checkbox).toBeVisible();
    await checkbox.check();
    await expect(page.getByTestId('receiving-bulk-action-bar')).toHaveCount(1);
    await expect(page.getByTestId('receiving-bulk-action-bar')).toHaveCSS('position', 'fixed');

    await page.getByTestId('status-tab-all').click();
    await expect(page.getByTestId('receiving-bulk-action-bar')).toHaveCount(0);
    await expect(checkbox).not.toBeChecked();
    await page.reload();
    await expect(page.getByPlaceholder('商品名字 / 直播短名 / 商品编号 / Tracking')).toHaveValue('E2E');
  });

  for (const scenario of [
    { tab: 'pending', status: 'draft' as const, isManuallyHidden: false },
    { tab: 'confirmed', status: 'confirmed' as const, isManuallyHidden: false },
    { tab: 'all', status: 'draft' as const, isManuallyHidden: false },
    { tab: 'hidden', status: 'confirmed' as const, isManuallyHidden: true },
  ]) {
    test(`receiving restores a 210-row ${scenario.tab} tab after a hard refresh`, async ({ page }) => {
      await page.setViewportSize({ width: 1366, height: 768 });
      const fixture = await mockLongReceivingList(page, {
        status: scenario.status,
        isManuallyHidden: scenario.isManuallyHidden,
      });
      await page.goto(`/receiving?workflow=all&shipmentId=9001&status=${scenario.tab}`);

      const snapshot = await captureScrolledContext(page);
      await page.reload();
      await expectContextRestored(page, snapshot);
      await expect(page.getByTestId(`status-tab-${scenario.tab}`)).toBeVisible();
      expect(await page.locator('body').evaluate((body) => body.scrollWidth > window.innerWidth)).toBe(false);
      expectNoWriteRequests(fixture.requests);
      if (scenario.tab === 'hidden') {
        expect(fixture.itemsByShipment.get(9001)?.every((item) => item.isManuallyHidden)).toBe(true);
        await expect(page.getByTestId('status-tab-hidden')).toContainText('210');
      }
    });
  }

  test('receiving restores search and quantity-filtered rows after a hard refresh', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    const fixture = await mockLongReceivingList(page, { namePrefix: 'E2E FILTER MATCH', quantity: 10 });
    await page.goto('/receiving?workflow=all&shipmentId=9001&status=all&q=E2E%20FILTER%20MATCH&quantityFilter=10');

    const snapshot = await captureScrolledContext(page);
    await page.reload();
    await expectContextRestored(page, snapshot);
    await expect(page.getByPlaceholder('商品名字 / 直播短名 / 商品编号 / Tracking')).toHaveValue('E2E FILTER MATCH');
    await expect(page.getByPlaceholder('数量')).toHaveValue('10');
    expectNoWriteRequests(fixture.requests);
  });

  test('receiving does not restore an old position after an explicit shipment or tab switch', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    const fixture = await mockLongReceivingList(page, { shipmentIds: [9001, 9002] });
    await page.goto('/receiving?workflow=all&shipmentId=9001&status=all');
    await captureScrolledContext(page);

    await page.getByTestId('receiving-shipment-select').click();
    await page.getByTestId('jc-select-option-9002').click();
    await expect(page).toHaveURL(/shipmentId=9002/);
    await expect(page.locator('[data-list-anchor^="receiving:"]')).toHaveCount(210);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeLessThan(200);

    await page.evaluate(() => window.scrollTo({ top: 1800 }));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThanOrEqual(1500);
    await page.getByTestId('status-tab-pending').click();
    await expect(page).toHaveURL(/status=pending/);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeLessThan(200);
    expectNoWriteRequests(fixture.requests);
  });

  test('hard refresh restores scroll without restoring selection, sticky bar, or hide modal', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    const fixture = await mockLongReceivingList(page, { status: 'confirmed' });
    await page.goto('/receiving?workflow=all&shipmentId=9001&status=confirmed');
    const snapshot = await captureScrolledContext(page);
    const visibleAnchor = await page.evaluate(() =>
      Array.from(document.querySelectorAll<HTMLElement>('[data-list-anchor^="receiving:"]'))
        .find((row) => {
          const bounds = row.getBoundingClientRect();
          return bounds.top >= 0 && bounds.bottom <= window.innerHeight;
        })?.dataset.listAnchor,
    );
    expect(visibleAnchor).toBeTruthy();
    const visibleRow = page.locator(`[data-list-anchor="${visibleAnchor}"]`);
    await visibleRow.locator('input[type="checkbox"]').check();
    await expect(page.getByTestId('receiving-bulk-action-bar')).toBeVisible();
    await expect(page.getByRole('button', { name: '合并为配套' })).toBeDisabled();
    await page.getByRole('button', { name: '隐藏所选' }).click();
    await expect(page.getByTestId('receiving-hide-confirmation')).toBeVisible();

    await page.reload();
    await expectContextRestored(page, snapshot);
    await expect(page.locator('[data-list-anchor^="receiving:"] input[type="checkbox"]:checked')).toHaveCount(0);
    await expect(page.getByTestId('receiving-bulk-action-bar')).toHaveCount(0);
    await expect(page.getByTestId('receiving-hide-confirmation')).toHaveCount(0);
    expectNoWriteRequests(fixture.requests);
  });
});
