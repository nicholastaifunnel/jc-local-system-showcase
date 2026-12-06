import { expect, test } from '@playwright/test';

test('completed receiving code edit keeps completion fields read-only and refreshes the server value', async ({ page }, testInfo) => {
  const item = {
    id: 101, productId: 201, defaultQuantity: 10, receivedQuantity: 8, productCode: 'ABC123', status: 'confirmed',
    shortName: '已完成商品', liveNameSuffix: '', displayLiveName: '已完成商品', originalName: '已完成商品',
    originalColor: null, originalSpec: null, sourceType: 'import', orderNumbers: ['ORDER-1'], orderNumberLabel: 'ORDER-1',
    primaryTracking: null, trackingValues: [], shipmentNo: 'COMPLETE-1', shipmentDisplayName: '已完成批次',
    referenceUnitCostMyr: 2, hasImage: false, imageUrl: null,
  };
  await page.route('**/api/shipments?*', (route) => route.fulfill({ json: {
    items: [{ id: 9001, shipment_no: 'COMPLETE-1', display_name: '已完成批次', workflowStatus: 'completed' }],
  } }));
  await page.route('**/api/receiving/101/product-code', async (route) => {
    const body = route.request().postDataJSON() as { newCode: string; expectedCurrentCode: string };
    expect(body).toEqual(expect.objectContaining({ newCode: 'XYZ456', expectedCurrentCode: 'ABC123' }));
    item.productCode = body.newCode;
    await route.fulfill({ json: { record: item, hasExportHistory: true, message: '商品编号已修改。之前生成的导出文件仍保留旧编号，请重新导出最新资料。' } });
  });
  await page.route('**/api/receiving?*', (route) => route.fulfill({ json: {
    items: [item], suggestedCode: null, readOnly: true, workflowStatus: 'completed',
  } }));

  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto('/receiving');
  await page.getByTestId('status-tab-confirmed').click();
  await expect(page.getByTestId('receiving-code-edit-101')).toBeVisible();
  await expect(page.getByTestId('receiving-save-101')).toHaveCount(0);
  await expect(page.getByTestId('receiving-confirm-101')).toHaveCount(0);
  await expect(page.getByTestId('receiving-details-101')).toBeVisible();
  await expect(page.getByTestId('product-code-input-101')).toHaveAttribute('readonly', '');
  await expect(page.getByTestId('receiving-row-101').locator('input').nth(0)).toBeDisabled();
  await page.screenshot({ path: testInfo.outputPath('completed-code-display-1366.png') });
  await page.getByTestId('receiving-code-edit-101').click();
  await expect(page.getByTestId('product-code-input-101')).toBeEditable();
  await expect(page.getByTestId('receiving-code-edit-101')).toHaveCount(0);
  await expect(page.getByTestId('receiving-save-101')).toHaveCount(0);
  await expect(page.getByTestId('receiving-confirm-101')).toHaveCount(0);
  await expect(page.getByTestId('receiving-code-save-101')).toBeVisible();
  await expect(page.getByTestId('receiving-code-cancel-101')).toBeVisible();
  await expect(page.getByTestId('receiving-details-101')).toBeVisible();
  await expect(page.getByTestId('receiving-row-101').locator('input').nth(0)).toBeDisabled();
  await page.getByTestId('product-code-input-101').fill('EXTREMELY-LONG-COMPLETED-PRODUCT-CODE-1234567890');
  await page.screenshot({ path: testInfo.outputPath('completed-code-editor-1366.png') });
  expect(await page.getByTestId('receiving-row-101').evaluate((row) => row.scrollWidth <= row.clientWidth)).toBe(true);
  expect(await page.locator('html').evaluate((root) => root.scrollWidth <= root.clientWidth)).toBe(true);
  await page.getByTestId('receiving-code-cancel-101').click();
  await expect(page.getByTestId('product-code-input-101')).toHaveValue('ABC123');
  await expect(page.getByTestId('receiving-code-edit-101')).toBeVisible();
  await page.getByTestId('receiving-code-edit-101').click();
  await page.getByTestId('product-code-input-101').fill('XYZ456');
  await page.getByTestId('receiving-code-save-101').click();
  await expect(page.getByText('确认将商品编号从「ABC123」修改为「XYZ456」？')).toBeVisible();
  await page.getByRole('button', { name: '确认修改' }).click();
  await expect(page.getByTestId('receiving-code-summary-101')).toContainText('XYZ456');
  await expect(page.getByText('之前生成的导出文件仍保留旧编号，请重新导出最新资料。')).toBeVisible();
});
