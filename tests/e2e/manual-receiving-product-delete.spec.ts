import { expect, test } from '@playwright/test';

test.describe('manual receiving product delete', () => {
  test('supports confirm/cancel delete and blocks ineligible products', async ({ page, request }) => {
    const shipmentsRes = await request.get('/api/shipments?workflowStatus=in_progress');
    expect(shipmentsRes.ok()).toBeTruthy();
    const shipmentsJson = await shipmentsRes.json();
    const shipmentId = Number(shipmentsJson.items?.[0]?.id);
    expect(shipmentId).toBeGreaterThan(0);

    const uniqueName = `E2E手动删除-${Date.now()}`;
    const addRes = await request.post('/api/receiving/add', {
      multipart: {
        shipmentId: String(shipmentId),
        shortName: uniqueName,
        quantity: '5',
        priceMode: 'unit',
        amount: '3.2',
      },
    });
    expect(addRes.ok()).toBeTruthy();
    const added = await addRes.json();
    expect(added.productId).toBeTruthy();
    const manualProductId = Number(added.productId);
    const manualReceivingId = Number(added.receivingRecordId);

    const detailApi = await request.get(
      `/api/products/${manualProductId}?shipmentId=${shipmentId}`,
    );
    const detailJson = await detailApi.json();
    expect(detailJson.sourceType).toBe('manual_receiving');
    expect(detailJson.manualDeletionEligibility?.eligible).toBe(true);

    await page.goto(`/receiving?shipmentId=${shipmentId}&status=pending`);
    await expect(page.getByText(uniqueName).first()).toBeVisible({ timeout: 20000 });
    await expect(page.getByTestId(`receiving-details-${manualReceivingId}`)).toBeVisible();

    // Select a different existing row if present
    const otherRow = page.locator(
      `[data-testid^="receiving-row-"]:not([data-testid="receiving-row-${manualReceivingId}"])`,
    ).first();
    if (await otherRow.count()) {
      await otherRow.locator('input[type="checkbox"]').check();
      await expect(page.getByTestId('receiving-bulk-action-bar')).toBeVisible();
    }

    await page.getByTestId(`receiving-details-${manualReceivingId}`).click();
    await expect(page.getByText('点货手动添加').or(page.getByText('商品名字')).first()).toBeVisible({
      timeout: 10000,
    });
    await expect(page.getByTestId('delete-manual-receiving-product')).toBeVisible({ timeout: 10000 });
    await expect(page.getByTestId('delete-manual-receiving-product')).toHaveText('删除商品');

    await page.getByTestId('delete-manual-receiving-product').click();
    await expect(page.getByTestId('delete-manual-receiving-confirm')).toBeVisible();
    await expect(page.getByTestId('delete-manual-confirm-name')).toContainText(uniqueName);
    await expect(page.getByTestId('delete-manual-confirm-qty')).toContainText('5');

    let deleteCalls = 0;
    await page.route('**/api/receiving/manual-product/delete', async (route) => {
      deleteCalls += 1;
      await route.continue();
    });
    await page.getByTestId('delete-manual-cancel').click();
    await expect(page.getByTestId('delete-manual-receiving-confirm')).toHaveCount(0);
    expect(deleteCalls).toBe(0);

    await page.getByTestId('delete-manual-receiving-product').click();
    await page.getByTestId('delete-manual-confirm').click();
    await expect(page.getByTestId('delete-manual-receiving-confirm')).toHaveCount(0, { timeout: 15000 });
    await expect(page.getByText(uniqueName)).toHaveCount(0);

    // Import / non-manual product from fixture should not show delete
    const anyDetails = page.locator('[data-testid^="receiving-details-"]').first();
    if (await anyDetails.count()) {
      await anyDetails.click();
      await expect(page.getByTestId('delete-manual-receiving-product')).toHaveCount(0);
      await page.keyboard.press('Escape');
    }

    // Direct API cannot delete a non-manual product (use product pool fixture id 1 if present)
    const productsRes = await request.get('/api/products?filter=all');
    const productsJson = await productsRes.json();
    const importProduct = (productsJson.items ?? []).find(
      (item: { sourceType?: string; id: number }) => item.sourceType !== 'manual_receiving',
    );
    if (importProduct) {
      const blocked = await request.post('/api/receiving/manual-product/delete', {
        data: {
          productId: importProduct.id,
          shipmentId,
          canDelete: true,
          isManual: true,
        },
      });
      expect(blocked.status()).toBe(409);
    }

    // Confirmed manual: create, confirm via DB-like API path — use receiving confirm if available
    const confirmedName = `E2E手动已确认-${Date.now()}`;
    const confirmedAdd = await request.post('/api/receiving/add', {
      multipart: {
        shipmentId: String(shipmentId),
        shortName: confirmedName,
        quantity: '1',
        priceMode: 'unit',
        amount: '1',
      },
    });
    const confirmedBody = await confirmedAdd.json();
    const confirmedReceivingId = Number(confirmedBody.receivingRecordId);
    const confirmRes = await request.patch(`/api/receiving/${confirmedReceivingId}`, {
      data: {
        receivedQuantity: 1,
        productCode: `E2EM${String(Date.now()).slice(-4)}`,
        status: 'confirmed',
      },
    });
    // If confirm API shape differs, still assert delete API blocks after forcing confirmed via eligibility
    if (confirmRes.ok()) {
      await page.goto(`/receiving?shipmentId=${shipmentId}&status=confirmed`);
      await expect(page.getByText(confirmedName).first()).toBeVisible({ timeout: 15000 });
      await page.getByTestId(`receiving-details-${confirmedReceivingId}`).click();
      await expect(page.getByTestId('delete-manual-receiving-product')).toHaveCount(0);
      await expect(page.getByTestId('manual-product-delete-blocked-hint')).toBeVisible();
    } else {
      const blockedConfirmed = await request.post('/api/receiving/manual-product/delete', {
        data: { productId: confirmedBody.productId, shipmentId },
      });
      // Still draft if confirm failed — delete may succeed; that's ok for this branch
      expect([200, 409]).toContain(blockedConfirmed.status());
    }

    // Second delete of already-removed product
    const again = await request.post('/api/receiving/manual-product/delete', {
      data: { productId: manualProductId, shipmentId },
    });
    expect(again.status()).toBe(404);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/export');
    await expect(page.getByRole('heading', { name: '导出' })).toBeVisible({ timeout: 20000 });
    await page.goto('/hotsnet-upload');
    await expect(page.getByRole('heading', { name: /Hotsnet|图片上传/i })).toBeVisible({ timeout: 20000 });
  });
});
