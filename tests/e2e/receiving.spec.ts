import { expect, test, type Locator, type Page } from '@playwright/test';
import { PRODUCT_POOL_IMAGE_SIZE_PX } from '../../lib/product-pool-ui';

async function expectFontMetrics(
  locator: Locator,
  expected: { fontSize: string; lineHeight?: string },
) {
  const metrics = await locator.evaluate((el) => {
    const style = window.getComputedStyle(el);
    return {
      fontSize: style.fontSize,
      lineHeight: style.lineHeight,
    };
  });
  expect(metrics.fontSize).toBe(expected.fontSize);
  if (expected.lineHeight) expect(metrics.lineHeight).toBe(expected.lineHeight);
}

type ReceivingActionFixture = {
  suggestedCode: string;
  items: Array<Record<string, unknown> & {
    id: number;
    productCode: string | null;
    status: string;
    receivedQuantity: number;
  }>;
  patchRequests: Array<{ id: number; body: Record<string, unknown> }>;
};

async function mockReceivingActionScenario(page: Page): Promise<ReceivingActionFixture> {
  const fixture: ReceivingActionFixture = {
    suggestedCode: '5551',
    patchRequests: [],
    items: [101, 102, 103].map((id, index) => ({
      id,
      productId: 1000 + id,
      defaultQuantity: 10,
      receivedQuantity: 10,
      productCode: null,
      status: 'draft',
      shortName: `Fixture 商品 ${index + 1}`,
      originalName: `Fixture 原名 ${index + 1}`,
      originalColor: null,
      originalSpec: null,
      sourceType: index === 0 ? 'imported' : index === 1 ? 'split' : 'manual',
      orderNumbers: [`ORDER-${index + 1}`],
      orderNumberLabel: `ORDER-${index + 1}`,
      primaryTracking: `TRACK-COMMON-${index + 1}`,
      trackingValues: [`TRACK-COMMON-${index + 1}`],
      shipmentNo: 'TEST-RECEIVING',
      shipmentDisplayName: '自动填入隔离测试',
      referenceUnitCostMyr: 1,
      hasImage: false,
      imageUrl: null,
    })),
  };

  await page.route('**/api/shipments?*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        items: [
          {
            id: 9001,
            shipment_no: 'TEST-RECEIVING',
            display_name: '自动填入隔离测试',
            workflowStatus: 'in_progress',
          },
        ],
      }),
    });
  });

  await page.route('**/api/receiving**', async (route) => {
    const request = route.request();
    if (request.method() === 'PATCH') {
      const id = Number(new URL(request.url()).pathname.split('/').pop());
      const body = request.postDataJSON() as Record<string, unknown>;
      fixture.patchRequests.push({ id, body });
      const item = fixture.items.find((row) => row.id === id);
      if (item) {
        item.productCode = String(body.productCode ?? '') || null;
        item.receivedQuantity = Number(body.receivedQuantity ?? item.receivedQuantity);
        item.status = String(body.status ?? item.status);
      }
      fixture.suggestedCode = String(Number(fixture.suggestedCode) + 1);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, suggestedCode: fixture.suggestedCode }),
      });
      return;
    }

    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        items: fixture.items,
        suggestedCode: fixture.suggestedCode,
        readOnly: false,
        workflowStatus: 'in_progress',
      }),
    });
  });

  return fixture;
}

test.describe('receiving page layout', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/receiving');
    await expect(page.getByText('点货').first()).toBeVisible({ timeout: 15000 });
    await expect(page.getByText('加载中...')).toHaveCount(0, { timeout: 30000 });
    await expect(
      page
        .getByTestId('receiving-table')
        .or(page.getByText('该海运单暂无点货记录'))
        .or(page.getByText('没有符合筛选条件的商品'))
        .or(page.getByText('当前批次待点货商品已全部完成')),
    ).toBeVisible({ timeout: 30000 });
  });

  test('shows larger product images with preview', async ({ page }) => {
    const table = page.getByTestId('receiving-table');
    if ((await table.count()) === 0) {
      test.skip(true, 'No receiving records in current shipment');
      return;
    }

    const imageCell = page.locator('[data-testid^="product-image-"]:not([data-testid*="placeholder"])').first();
    const placeholder = page.locator('[data-testid^="product-image-placeholder-"]').first();
    if ((await imageCell.count()) > 0) {
      const box = await imageCell.boundingBox();
      expect(box?.width).toBeGreaterThanOrEqual(88);
      expect(Math.round(box?.width ?? 0)).toBe(PRODUCT_POOL_IMAGE_SIZE_PX);
      await Promise.all([page.waitForSelector('img[alt="预览"]'), imageCell.locator('button').click()]);
      await expect(page.getByRole('dialog')).toBeVisible();
    } else {
      await expect(placeholder).toBeVisible();
      const box = await placeholder.boundingBox();
      expect(Math.round(box?.width ?? 0)).toBe(PRODUCT_POOL_IMAGE_SIZE_PX);
    }
  });

  test('does not show per-row status column', async ({ page }) => {
    const table = page.getByTestId('receiving-table');
    if ((await table.count()) === 0) return;

    await expect(page.getByRole('columnheader', { name: '状态' })).toHaveCount(0);
    await expect(page.getByText('草稿', { exact: true })).toHaveCount(0);
    await expect(page.getByText('已确认', { exact: true })).toHaveCount(0);
  });

  test('keeps confirmed count in page header', async ({ page }) => {
    const table = page.getByTestId('receiving-table');
    if ((await table.count()) === 0) return;
    await expect(page.getByText(/已确认 \d+ \/ \d+/)).toBeVisible();
    await expect(page.getByText(/当前显示 \d+ \/ \d+/)).toBeVisible();
  });

  test('shows status tabs defaulting to pending', async ({ page }) => {
    await expect(page.getByText('加载中...')).toHaveCount(0, { timeout: 30000 });
    const tabs = page.getByTestId('receiving-status-tabs');
    if ((await tabs.count()) === 0) {
      test.skip(true, 'No receiving records in current shipment');
      return;
    }
    await expect(page.getByTestId('status-tab-pending')).toBeVisible();
    await expect(page.getByTestId('status-tab-confirmed')).toBeVisible();
    await expect(page.getByTestId('status-tab-all')).toBeVisible();
    await expect(page.getByTestId('add-receiving-product')).toBeVisible();
  });

  test('shows compact filter row and suggested code label', async ({ page }) => {
    await expect(page.getByText('加载中...')).toHaveCount(0, { timeout: 30000 });
    await expect(page.getByPlaceholder('数量')).toBeVisible({ timeout: 15000 });
    await expect(page.getByPlaceholder('商品名字 / 直播短名 / 商品编号 / Tracking')).toBeVisible();
    await expect(page.getByRole('button', { name: '清除筛选' })).toBeVisible();
    await expect(page.getByTestId('suggested-code-label')).toBeVisible();
  });

  test('matches confirmed receiving typography and shows full order numbers', async ({ page }) => {
    const allTab = page.getByTestId('status-tab-all');
    if ((await page.getByTestId('receiving-table').count()) === 0 && (await allTab.count()) > 0) {
      await allTab.click();
      await expect(page.getByText('加载中...')).toHaveCount(0, { timeout: 30000 });
    }

    const table = page.getByTestId('receiving-table');
    if ((await table.count()) === 0) {
      test.skip(true, 'No receiving records in current shipment');
      return;
    }

    for (const width of [1920, 1600, 1440, 1366]) {
      await page.setViewportSize({
        width,
        height: width === 1920 ? 1080 : width === 1366 ? 768 : 900,
      });

      const productName = page.locator('[data-testid^="receiving-product-name-"]').first();
      const orderNumber = page.locator('[data-testid^="receiving-order-number-"]').first();
      const shipment = page.locator('[data-testid^="receiving-shipment-"]').first();
      const cost = page.locator('[data-testid^="receiving-cost-"]').first();

      await expect(productName).toBeVisible();

      const expectedNameSize = width >= 1440 ? '20px' : '18px';
      await expectFontMetrics(productName, { fontSize: expectedNameSize });
      const nameWeight = await productName.evaluate((el) => window.getComputedStyle(el).fontWeight);
      expect(['700', 'bold'].includes(nameWeight)).toBe(true);

      await expectFontMetrics(orderNumber, { fontSize: '14px' });
      await expectFontMetrics(shipment, { fontSize: '14px' });
      if ((await cost.count()) > 0) await expectFontMetrics(cost, { fontSize: '14px' });

      const orderText = (await orderNumber.textContent()) ?? '';
      expect(orderText).toContain('订单编号：');
      if (!orderText.includes('个来源订单') && !orderText.endsWith('无')) {
        expect(orderText).not.toContain('*');
        expect(orderText).not.toContain('…');
        expect(orderText).not.toContain('...');
      }

      const headerGrid = await table.locator('.receiving-grid').first().evaluate((el) => {
        return window.getComputedStyle(el).gridTemplateColumns;
      });
      const rowGrid = await table.locator('.receiving-grid').nth(1).evaluate((el) => {
        return window.getComputedStyle(el).gridTemplateColumns;
      });
      expect(rowGrid).toBe(headerGrid);

      const saveBtn = table.getByRole('button', { name: '保存' }).first();
      const confirmBtn = table.getByRole('button', { name: '确认' }).first();
      if ((await saveBtn.count()) > 0 && (await confirmBtn.count()) > 0) {
        const saveBox = await saveBtn.boundingBox();
        const confirmBox = await confirmBtn.boundingBox();
        if (saveBox && confirmBox) {
          expect(confirmBox.x).toBeGreaterThanOrEqual(saveBox.x + saveBox.width - 1);
        }
      }
    }
  });

  test('shows order numbers in the list while keeping tracking search', async ({ page, request }) => {
    const allTab = page.getByTestId('status-tab-all');
    if ((await allTab.count()) > 0) {
      await allTab.click();
      await expect(page.getByText('加载中...')).toHaveCount(0, { timeout: 30000 });
    }

    const table = page.getByTestId('receiving-table');
    if ((await table.count()) === 0) {
      test.skip(true, 'No receiving records in current shipment');
      return;
    }

    await expect(page.getByText('订单编号：').first()).toBeVisible();
    await expect(page.getByText('物流单号：')).toHaveCount(0);

    const shipments = await (await request.get('/api/shipments?workflowStatus=in_progress')).json();
    const firstShipment = shipments.items?.[0];
    if (!firstShipment) {
      test.skip(true, 'No shipment available');
      return;
    }
    const receiving = await (await request.get(`/api/receiving?shipmentId=${firstShipment.id}`)).json();
    const searchable = receiving.items?.find(
      (item: { id: number; trackingValues?: string[]; orderNumberLabel?: string }) =>
        item.trackingValues?.[0] && item.orderNumberLabel,
    );
    if (!searchable) {
      test.skip(true, 'No receiving record with tracking values');
      return;
    }

    // Ensure the row is visible under 全部商品 (default tab is 待点货).
    if ((await allTab.count()) > 0) {
      await allTab.click();
    }
    await expect(page.getByTestId(`receiving-row-${searchable.id}`)).toBeVisible({ timeout: 15000 });

    const orderLabel = page.getByTestId(`receiving-order-number-${searchable.id}`);
    await expect(orderLabel).toContainText(`订单编号：${searchable.orderNumberLabel}`);
    if (
      searchable.orderNumberLabel !== '无' &&
      !String(searchable.orderNumberLabel).includes('个来源订单')
    ) {
      await expect(orderLabel).not.toContainText('*');
      expect(String(searchable.orderNumberLabel)).not.toContain('*');
    }

    await page.getByPlaceholder('商品名字 / 直播短名 / 商品编号 / Tracking').fill(searchable.trackingValues[0]);
    await expect(page.getByTestId(`receiving-row-${searchable.id}`)).toBeVisible();
    await expect(page.getByTestId(`receiving-order-number-${searchable.id}`)).toBeVisible();
  });
});


test.describe('receiving suggested code row binding', () => {
  test('fills only the clicked row and keeps focus there through Backspace', async ({ page, request }) => {
    test.setTimeout(120000);

    const shipments = await (await request.get('/api/shipments?workflowStatus=in_progress')).json();
    let hasCandidate = false;
    let candidateShipmentId: number | null = null;
    for (const shipment of shipments.items ?? []) {
      const receiving = await (await request.get(`/api/receiving?shipmentId=${shipment.id}`)).json();
      if (receiving.readOnly || receiving.workflowStatus === 'completed') continue;
      const emptyPending = (receiving.items ?? []).filter(
        (item: { status: string; productCode?: string | null }) =>
          item.status !== 'confirmed' && !String(item.productCode ?? '').trim(),
      );
      if (emptyPending.length >= 3 && receiving.suggestedCode) {
        hasCandidate = true;
        candidateShipmentId = shipment.id;
        break;
      }
    }
    if (!hasCandidate) {
      test.skip(true, 'Need an in-progress shipment with 3 empty pending receiving rows');
      return;
    }

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/receiving');
    await expect(page.getByText('点货').first()).toBeVisible({ timeout: 15000 });
    if (candidateShipmentId != null) {
      const shipmentSelect = page.getByTestId('receiving-shipment-select');
      await shipmentSelect.click();
      await page.getByTestId(`jc-select-option-${candidateShipmentId}`).click();
    }
    await expect(page.getByTestId('suggested-code-label')).toBeVisible({ timeout: 30000 });
    await expect(page.locator('[data-testid^="fill-suggested-code-"]').first()).toBeVisible({ timeout: 30000 });

    await page.getByTestId('status-tab-pending').click();
    const fillButtons = page.locator('[data-testid^="fill-suggested-code-"]');
    if ((await fillButtons.count()) < 3) {
      test.skip(true, 'Visible pending list does not have 3 fillable rows');
      return;
    }

    const firstId = Number((await fillButtons.nth(0).getAttribute('data-testid'))!.replace('fill-suggested-code-', ''));
    const secondId = Number((await fillButtons.nth(1).getAttribute('data-testid'))!.replace('fill-suggested-code-', ''));
    const thirdId = Number((await fillButtons.nth(2).getAttribute('data-testid'))!.replace('fill-suggested-code-', ''));
    const firstInput = page.getByTestId(`product-code-input-${firstId}`);
    const secondInput = page.getByTestId(`product-code-input-${secondId}`);
    const thirdInput = page.getByTestId(`product-code-input-${thirdId}`);
    const labelSuggested =
      ((await page.getByTestId('suggested-code-label').textContent()) ?? '').replace('下一建议编号：', '').trim();
    expect(labelSuggested).toBeTruthy();

    const inputIds = await page.locator('input[id^="receiving-code-"]').evaluateAll((nodes) =>
      nodes.map((node) => (node as HTMLInputElement).id),
    );
    expect(new Set(inputIds).size).toBe(inputIds.length);

    const saveRequests: string[] = [];
    page.on('request', (req) => {
      if (req.method() === 'PATCH' && req.url().includes('/api/receiving/')) saveRequests.push(req.url());
    });

    await fillButtons.nth(2).scrollIntoViewIfNeeded();
    await fillButtons.nth(2).click({ force: true });

    await expect(thirdInput).toHaveValue(labelSuggested, { timeout: 10000 });
    await expect(firstInput).toHaveValue('');
    await expect(secondInput).toHaveValue('');
    await expect(thirdInput).toBeFocused();
    await expect(firstInput).not.toBeFocused();
    await expect(page.getByText(`已填入建议编号 ${labelSuggested}`)).toBeVisible();
    expect(saveRequests).toEqual([]);

    await thirdInput.press('End');
    await thirdInput.press('Backspace');
    const afterBackspace = labelSuggested.slice(0, -1);
    await expect(thirdInput).toHaveValue(afterBackspace);
    await expect(thirdInput).toBeFocused();
    await expect(firstInput).toHaveValue('');
    await expect(secondInput).toHaveValue('');

    await page.getByTestId(`fill-suggested-code-${secondId}`).click({ force: true });
    await expect(secondInput).toHaveValue(labelSuggested);
    await expect(secondInput).toBeFocused();
    await expect(thirdInput).toHaveValue(afterBackspace);
    await expect(firstInput).toHaveValue('');
    expect(saveRequests).toEqual([]);

    const thirdName = ((await page.getByTestId(`receiving-product-name-${thirdId}`).textContent()) ?? '').trim();
    if (thirdName.length >= 2) {
      await page.getByPlaceholder('商品名字 / 直播短名 / 商品编号 / Tracking').fill(thirdName.slice(0, 8));
      await expect(page.getByTestId(`receiving-row-${thirdId}`)).toBeVisible();
      await thirdInput.click();
      await thirdInput.press('Control+A');
      await thirdInput.press('Backspace');
      await page.getByTestId(`fill-suggested-code-${thirdId}`).click({ force: true });
      await expect(thirdInput).toHaveValue(labelSuggested);
      await expect(thirdInput).toBeFocused();
      await page.getByRole('button', { name: '清除筛选' }).click();
    }

    await page.getByTestId('status-tab-all').click();
    await expect(page.getByTestId(`product-code-input-${thirdId}`)).toHaveValue(labelSuggested);
    await page.getByTestId('status-tab-pending').click();
    await expect(page.getByTestId(`product-code-input-${secondId}`)).toHaveValue(labelSuggested);

    const completed = await (await request.get('/api/shipments?workflowStatus=completed')).json();
    const completedShipment = completed.items?.[0];
    if (completedShipment) {
      const workflow = page.getByRole('combobox', { name: '海运状态' });
      await workflow.click({ force: true });
      await page.getByRole('option', { name: '已完成' }).click({ force: true });
      await expect(page.getByText('加载中...')).toHaveCount(0, { timeout: 30000 });
      const shipmentSelect = page.getByRole('combobox', { name: '海运批次' });
      await shipmentSelect.click({ force: true });
      const completedOption = page.getByTestId(`jc-select-option-${completedShipment.id}`);
      await expect(completedOption).toBeVisible({ timeout: 15000 });
      await completedOption.click({ force: true });
      await expect(page.getByText('加载中...')).toHaveCount(0, { timeout: 30000 });
      if ((await page.getByTestId('receiving-table').count()) > 0) {
        await expect(page.locator('[data-testid^="fill-suggested-code-"]')).toHaveCount(0);
      }
    }
  });
});

test.describe('receiving actions never auto-fill another row', () => {
  test('quantity changes save directly without a cost-allocation choice on desktop and narrow screens', async ({ page }) => {
    const fixture = await mockReceivingActionScenario(page);

    for (const viewport of [{ width: 1366, height: 900 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      await page.goto('/receiving');
      const row = page.getByTestId('receiving-row-103');
      await expect(row).toBeVisible();
      const quantityCostNote = page.getByText('修改实收数量不会改变单位本钱。');
      await expect(quantityCostNote).toBeVisible();

      await row.locator('input[type="number"]').fill(viewport.width > 500 ? '18' : '25');
      await page.getByTestId('receiving-save-103').click({ force: true });

      await expect(page.getByText('请选择本钱处理方式后继续保存。')).toHaveCount(0);
      await expect(page.getByText('按实收数量分摊本钱')).toHaveCount(0);
      const lastRequest = fixture.patchRequests.at(-1);
      expect(lastRequest?.body).toMatchObject({
        receivedQuantity: viewport.width > 500 ? 18 : 25,
        status: 'draft',
      });
      expect(lastRequest?.body).not.toHaveProperty('quantityMode');
      expect(await quantityCostNote.evaluate((note) => note.scrollWidth <= note.clientWidth)).toBe(true);
      const grids = page.getByTestId('receiving-table').locator('.receiving-grid');
      const headerColumns = await grids.first().evaluate((node) => getComputedStyle(node).gridTemplateColumns);
      const rowColumns = await grids.nth(1).evaluate((node) => getComputedStyle(node).gridTemplateColumns);
      expect(rowColumns).toBe(headerColumns);
    }
  });

  test('focus auto-fills the latest server suggestion sequentially', async ({ page }) => {
    await mockReceivingActionScenario(page);
    await page.setViewportSize({ width: 1366, height: 900 });
    await page.goto('/receiving');

    const first = page.getByTestId('product-code-input-103');
    await first.click();
    await expect(first).toHaveValue('5551');
    await page.getByTestId('receiving-confirm-103').click({ force: true });
    await expect(page.getByTestId('suggested-code-label')).toContainText('5552');

    const second = page.getByTestId('product-code-input-102');
    await second.click();
    await expect(second).toHaveValue('5552');
    await page.getByTestId('receiving-confirm-102').click({ force: true });
    await expect(page.getByTestId('suggested-code-label')).toContainText('5553');

    const third = page.getByTestId('product-code-input-101');
    await third.click();
    await expect(third).toHaveValue('5553');
    expect(await page.locator('body').evaluate((body) => body.scrollWidth > window.innerWidth)).toBe(false);
  });

  test('moves an untouched suggestion but reserves a user-modified draft', async ({ page }) => {
    await mockReceivingActionScenario(page);
    await page.goto('/receiving');

    const first = page.getByTestId('product-code-input-101');
    const second = page.getByTestId('product-code-input-102');
    const third = page.getByTestId('product-code-input-103');
    await first.click();
    await expect(first).toHaveValue('5551');
    await second.click();
    await expect(first).toHaveValue('');
    await expect(second).toHaveValue('5551');

    await second.fill('B1008');
    await third.click();
    await expect(third).toHaveValue('');
    await expect(page.getByText('当前建议编号正在其他商品中编辑')).toBeVisible();
  });

  test('confirm updates the suggestion display but leaves other rows empty', async ({ page }) => {
    const fixture = await mockReceivingActionScenario(page);
    await page.goto('/receiving');
    await expect(page.getByTestId('suggested-code-label')).toContainText('5551');
    await expect(page.getByTestId('receiving-row-103')).toBeVisible();

    await page.getByTestId('fill-suggested-code-103').dispatchEvent('click');
    await expect(page.getByTestId('product-code-input-103')).toHaveValue('5551');
    await expect(page.getByTestId('product-code-input-103')).toBeFocused();

    await page.getByTestId('receiving-confirm-103').click({ force: true });
    await expect(page.getByTestId('receiving-row-103')).toHaveCount(0);
    await expect(page.getByTestId('suggested-code-label')).toContainText('5552');

    const firstInput = page.getByTestId('product-code-input-101');
    const secondInput = page.getByTestId('product-code-input-102');
    await expect(firstInput).toHaveValue('');
    await expect(secondInput).toHaveValue('');
    await expect(firstInput).not.toBeFocused();
    await expect(secondInput).not.toBeFocused();
    const valuesAfterConfirm = await page
      .locator('input[id^="receiving-code-"]')
      .evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).value));
    expect(valuesAfterConfirm).not.toContain('5552');
    expect(fixture.patchRequests).toHaveLength(1);
    expect(fixture.patchRequests[0]).toMatchObject({
      id: 103,
      body: { productCode: '5551', status: 'confirmed' },
    });

    await page.getByTestId('fill-suggested-code-102').dispatchEvent('click');
    await expect(secondInput).toHaveValue('5552');
    await expect(firstInput).toHaveValue('');
    await expect(secondInput).toBeFocused();
  });

  test('save preserves other drafts and never consumes the next suggestion', async ({ page }) => {
    const fixture = await mockReceivingActionScenario(page);
    await page.goto('/receiving');
    await expect(page.getByTestId('receiving-row-103')).toBeVisible();

    const search = page.getByPlaceholder('商品名字 / 直播短名 / 商品编号 / Tracking');
    await search.fill('Fixture');
    await expect(page.locator('[data-testid^="receiving-row-"]')).toHaveCount(3);
    await search.fill('TRACK-COMMON');
    await expect(page.locator('[data-testid^="receiving-row-"]')).toHaveCount(3);
    await page.getByPlaceholder('数量').fill('10');
    await expect(page.locator('[data-testid^="receiving-row-"]')).toHaveCount(3);

    await page.getByTestId('fill-suggested-code-103').dispatchEvent('click');
    await page.getByTestId('receiving-save-103').click({ force: true });
    await expect(page.getByTestId('suggested-code-label')).toContainText('5552');

    await expect(page.getByTestId('product-code-input-103')).toHaveValue('5551');
    await expect(page.getByTestId('product-code-input-101')).toHaveValue('');
    await expect(page.getByTestId('product-code-input-102')).toHaveValue('');
    await expect(page.getByTestId('product-code-input-101')).not.toBeFocused();
    await expect(page.getByTestId('product-code-input-102')).not.toBeFocused();
    const valuesAfterSave = await page
      .locator('input[id^="receiving-code-"]')
      .evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).value));
    expect(valuesAfterSave).not.toContain('5552');
    expect(fixture.patchRequests).toHaveLength(1);
    expect(fixture.patchRequests[0]).toMatchObject({
      id: 103,
      body: { productCode: '5551', status: 'draft' },
    });

    await page.getByTestId('status-tab-all').click();
    await expect(page.getByTestId('product-code-input-101')).toHaveValue('');
    await expect(page.getByTestId('product-code-input-102')).toHaveValue('');
  });
});
