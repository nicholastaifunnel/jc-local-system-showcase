import { expect, test } from '@playwright/test';

test('confirmed receiving can be cancelled from Product Detail and returns to pending', async ({ page, request }) => {
  const shipments = await (await request.get('/api/shipments?workflowStatus=in_progress')).json();
  const shipmentId = Number(shipments.items?.[0]?.id);
  expect(shipmentId).toBeGreaterThan(0);

  const uniqueName = `E2E取消点货-${Date.now()}`;
  const addResponse = await request.post('/api/receiving/add', {
    multipart: {
      shipmentId: String(shipmentId),
      shortName: uniqueName,
      quantity: '18',
      priceMode: 'unit',
      amount: '1.72',
    },
  });
  expect(addResponse.ok()).toBeTruthy();
  const added = await addResponse.json();
  const receivingId = Number(added.receivingRecordId);
  const productId = Number(added.productId);
  const productCode = `UC${String(receivingId).padStart(5, '0')}`;

  const confirmResponse = await request.patch(`/api/receiving/${receivingId}`, {
    data: { productCode, receivedQuantity: 18, status: 'confirmed' },
  });
  expect(confirmResponse.ok()).toBeTruthy();
  const before = await (await request.get(`/api/receiving?shipmentId=${shipmentId}`)).json();
  const beforePending = Number(before.draftCount);
  const beforeConfirmed = Number(before.confirmedCount);

  await page.goto(`/receiving?shipmentId=${shipmentId}&status=confirmed&q=${encodeURIComponent(uniqueName)}&quantityFilter=18`);
  await expect(page.getByTestId(`receiving-row-${receivingId}`)).toBeVisible({ timeout: 20000 });
  await page.getByTestId(`receiving-details-${receivingId}`).click();
  await expect(page.getByRole('heading', { name: '商品详情' })).toBeVisible();
  await expect(page.getByTestId('receiving-unconfirm')).toBeVisible();

  await page.getByTestId('receiving-unconfirm').click();
  await expect(page.getByRole('heading', { name: '取消点货？' })).toBeVisible();
  const unchanged = await (await request.get(`/api/receiving?shipmentId=${shipmentId}`)).json();
  expect(unchanged.items.find((item: { id: number }) => item.id === receivingId).status).toBe('confirmed');
  await page.getByRole('button', { name: '取消', exact: true }).last().click();
  await expect(page.getByTestId('receiving-unconfirm-confirmation')).toHaveCount(0);

  await page.getByTestId('receiving-unconfirm').click();
  await page.getByTestId('receiving-unconfirm-confirm').click();
  await expect(page.getByText('已取消点货，商品已回到待点货')).toBeVisible();
  await expect(page).toHaveURL(/status=pending/);
  await expect(page).toHaveURL(new RegExp(`q=${encodeURIComponent(uniqueName)}`));
  await expect(page).toHaveURL(/quantityFilter=18/);
  await expect(page.getByRole('heading', { name: '商品详情' })).toHaveCount(0);
  await expect(page.getByTestId(`receiving-row-${receivingId}`)).toBeVisible();
  await expect(page.getByTestId(`receiving-save-${receivingId}`)).toBeVisible();
  await expect(page.getByTestId(`receiving-confirm-${receivingId}`)).toBeVisible();
  await expect(page.getByTestId(`status-tab-pending`)).toContainText(`待点货 ${beforePending + 1}`);
  await expect(page.getByTestId(`status-tab-confirmed`)).toContainText(`已点货 ${beforeConfirmed - 1}`);
  await expect(page.getByTestId(`status-tab-all`)).toContainText(`所有商品 ${before.items.length}`);
  await expect(page.getByTestId(`product-code-input-${receivingId}`)).toHaveValue(productCode);
  await expect(page.getByTestId(`receiving-row-${receivingId}`).locator('input').nth(1)).toHaveValue('18');

  await page.getByTestId(`receiving-details-${receivingId}`).click();
  await expect(page.getByRole('heading', { name: '商品详情' })).toBeVisible();
  await expect(page.getByTestId('receiving-unconfirm')).toHaveCount(0);
  await page.keyboard.press('Escape');

  const after = await (await request.get(`/api/receiving?shipmentId=${shipmentId}`)).json();
  expect(after.items.find((item: { id: number }) => item.id === receivingId)).toMatchObject({
    status: 'draft',
    receivedQuantity: 18,
    productCode,
  });

  await page.goto(`/products?tab=in_shipment&workflow=in_progress&shipmentId=${shipmentId}&q=${encodeURIComponent(uniqueName)}`);
  const productRow = page.locator('tr').filter({ hasText: uniqueName }).first();
  await expect(productRow).toBeVisible({ timeout: 20000 });
  await productRow.getByRole('button', { name: '查看详情' }).click();
  await expect(page.getByRole('heading', { name: '商品详情' })).toBeVisible();
  await expect(page.getByTestId('receiving-unconfirm')).toHaveCount(0);

  expect(productId).toBeGreaterThan(0);
});

test('completed shipment Product Detail never offers receiving unconfirm', async ({ page }) => {
  await page.route('**/api/shipments?*', (route) => route.fulfill({
    json: { items: [{ id: 9300, shipment_no: 'DONE-9300', display_name: '已完成测试', workflowStatus: 'completed' }] },
  }));
  await page.route('**/api/receiving?*', (route) => route.fulfill({
    json: {
      items: [{
        id: 9301, productId: 9302, defaultQuantity: 20, receivedQuantity: 18,
        productCode: 'BB', status: 'confirmed', isManuallyHidden: false,
        shortName: '已完成海运商品', liveNameSuffix: '', displayLiveName: '已完成海运商品',
        originalName: '已完成海运商品', originalColor: '', originalSpec: '测试规格',
        sourceType: 'import', orderNumbers: ['DONE-ORDER'], orderNumberLabel: 'DONE-ORDER',
        primaryTracking: null, trackingValues: [], shipmentNo: 'DONE-9300',
        shipmentDisplayName: '已完成测试', referenceUnitCostMyr: 1.72,
        sellingPriceMyr: 5.9, hasImage: false, imageUrl: null,
      }],
      draftCount: 0,
      confirmedCount: 1,
      suggestedCode: null,
      readOnly: true,
      workflowStatus: 'completed',
    },
  }));
  await page.route('**/api/products/9302*', (route) => route.fulfill({
    json: {
      id: 9302, orderNo: 'DONE-ORDER', sourceOrderNumbers: ['DONE-ORDER'],
      originalName: '已完成海运商品', originalColor: '', originalSpec: '测试规格',
      shortName: '已完成海运商品', liveNameSuffix: '', displayLiveName: '已完成海运商品',
      shortNameStatus: 'completed', shortNameError: null, currentQuantity: 18,
      originalQuantity: 20, originalUnitPriceRmb: 2, originalLineTotalRmb: 40,
      referenceUnitCostMyr: 1.72, sellingPriceMyr: 5.9, sourceType: 'import',
      sourceLabel: null, notes: null, sourceFilename: 'done.pdf', sourceSubfolder: 'fixture',
      referenceTotalMyr: null, identifiers: [], sourceLogistics: [],
      shipments: [{ id: 9300, shipmentNo: 'DONE-9300', displayName: '已完成测试' }],
      splitChildren: [], splitParent: null, bundleComponents: [], hasImage: false,
      imageUrl: null, bundleImageCandidates: null, transformation: null,
      manualDeletionEligibility: null,
    },
  }));

  await page.goto('/receiving?workflow=completed&shipmentId=9300&status=confirmed');
  await expect(page.getByTestId('receiving-readonly-banner')).toBeVisible();
  await page.getByTestId('receiving-details-9301').click();
  await expect(page.getByRole('heading', { name: '商品详情' })).toBeVisible();
  await expect(page.getByTestId('receiving-unconfirm')).toHaveCount(0);
});
