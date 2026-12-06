import { expect, test } from '@playwright/test';

const LIVE_TITLE = '叠叠乐短名';
const FULL_NAME = '新款卡通3D立体浮雕叠叠乐贴纸创意儿童手工装饰粘贴解压桌面摆件';
const FULL_SPEC = '颜色：星空漫游家';

test.describe('receiving list simplified product display', () => {
  test('order product list hides full name/spec; detail keeps them without delete', async ({ page }) => {
    await page.route('**/api/shipments?*', (route) =>
      route.fulfill({
        json: {
          items: [
            {
              id: 9201,
              shipment_no: 'E2E-SHIP-LIST',
              display_name: 'List Display',
              workflowStatus: 'in_progress',
            },
          ],
        },
      }),
    );
    await page.route('**/api/receiving?*', (route) =>
      route.fulfill({
        json: {
          items: [
            {
              id: 601,
              productId: 6001,
              defaultQuantity: 3,
              receivedQuantity: 1,
              productCode: null,
              status: 'draft',
              isManuallyHidden: false,
              shortName: LIVE_TITLE,
              liveNameSuffix: '',
              displayLiveName: LIVE_TITLE,
              originalName: FULL_NAME,
              originalColor: '星空漫游家',
              originalSpec: FULL_SPEC,
              sourceType: 'import',
              orderNumbers: ['ORD-LIST-601'],
              orderNumberLabel: 'ORD-LIST-601',
              primaryTracking: 'JT601',
              trackingValues: ['JT601'],
              shipmentNo: 'E2E-SHIP-LIST',
              shipmentDisplayName: 'List Display',
              referenceUnitCostMyr: 2.5,
              sellingPriceMyr: 9.9,
              hasImage: false,
              imageUrl: null,
            },
            {
              id: 602,
              productId: 6002,
              defaultQuantity: 2,
              receivedQuantity: 0,
              productCode: null,
              status: 'draft',
              isManuallyHidden: false,
              shortName: '另一件',
              liveNameSuffix: '',
              displayLiveName: '另一件',
              originalName: '另一件完整名',
              originalColor: null,
              originalSpec: '规格B',
              sourceType: 'import',
              orderNumbers: ['ORD-LIST-602'],
              orderNumberLabel: 'ORD-LIST-602',
              primaryTracking: 'JT602',
              trackingValues: ['JT602'],
              shipmentNo: 'E2E-SHIP-LIST',
              shipmentDisplayName: 'List Display',
              referenceUnitCostMyr: 1,
              sellingPriceMyr: null,
              hasImage: false,
              imageUrl: null,
            },
          ],
          suggestedCode: 'E2E100',
          readOnly: false,
          workflowStatus: 'in_progress',
        },
      }),
    );
    await page.route('**/api/products/6001*', (route) =>
      route.fulfill({
        json: {
          id: 6001,
          orderNo: 'ORD-LIST-601',
          sourceOrderNumbers: ['ORD-LIST-601'],
          shortName: LIVE_TITLE,
          liveNameSuffix: '',
          displayLiveName: LIVE_TITLE,
          shortNameStatus: 'done',
          shortNameError: null,
          originalName: FULL_NAME,
          originalColor: '星空漫游家',
          originalSpec: FULL_SPEC,
          currentQuantity: 3,
          originalQuantity: 3,
          originalUnitPriceRmb: 1,
          originalLineTotalRmb: 3,
          sourceType: 'import',
          sourceLabel: null,
          notes: null,
          sourceFilename: 'order.pdf',
          sourceSubfolder: 'in',
          referenceTotalMyr: null,
          identifiers: [],
          sourceLogistics: [],
          shipments: [{ id: 9201, shipmentNo: 'E2E-SHIP-LIST', displayName: 'List Display' }],
          hasImage: false,
          imageUrl: null,
          sellingPriceMyr: 9.9,
          referenceUnitCostMyr: 2.5,
          splitChildren: [],
          splitParent: null,
          bundleComponents: [],
          bundleImageCandidates: null,
          transformation: null,
          manualDeletionEligibility: {
            eligible: false,
            reasonCode: 'NOT_MANUAL_RECEIVING_PRODUCT',
            reasonMessage: '只有在点货页面手动添加、尚未确认的商品才可以删除。',
          },
        },
      }),
    );

    await page.goto('/receiving?shipmentId=9201&status=pending');
    await expect(page.getByTestId('receiving-product-name-601')).toHaveText(LIVE_TITLE);
    await expect(page.getByTestId('receiving-order-number-601')).toContainText('ORD-LIST-601');
    await expect(page.getByTestId('receiving-shipment-601')).toContainText('E2E-SHIP-LIST');
    await expect(page.getByTestId('receiving-cost-601')).toContainText('RM2.50');
    await expect(page.getByTestId('receiving-selling-price-601')).toBeVisible();
    await expect(page.locator('[data-testid^="receiving-row-"]').getByText('商品全名：')).toHaveCount(0);
    await expect(page.locator('[data-testid^="receiving-original-name-"]')).toHaveCount(0);
    await expect(page.locator('[data-testid^="receiving-product-spec-"]')).toHaveCount(0);
    await expect(page.locator('[data-testid^="receiving-row-"]').getByText(`规格：${FULL_SPEC}`)).toHaveCount(0);

    await expect(page.getByTestId('receiving-row-601')).toContainText(String(3));
    await expect(page.getByTestId('receiving-save-601')).toBeVisible();
    await expect(page.getByTestId('receiving-confirm-601')).toBeVisible();
    await expect(page.getByTestId('receiving-details-601')).toBeVisible();
    await expect(page.locator(`[data-testid="receiving-row-601"] input[type="checkbox"]`)).toBeVisible();

    await page.getByTestId('receiving-details-601').click();
    await expect(page.getByText(FULL_NAME).first()).toBeVisible({ timeout: 10000 });
    await expect(page.getByText(FULL_SPEC).first()).toBeVisible();
    await expect(page.getByTestId('delete-manual-receiving-product')).toHaveCount(0);
    await page.keyboard.press('Escape');
  });

  test('manual product list hides name/spec; detail keeps delete eligibility', async ({ page, request }) => {
    const shipmentsRes = await request.get('/api/shipments?workflowStatus=in_progress');
    expect(shipmentsRes.ok()).toBeTruthy();
    const shipmentsJson = await shipmentsRes.json();
    const shipmentId = Number(shipmentsJson.items?.[0]?.id);
    expect(shipmentId).toBeGreaterThan(0);

    const uniqueName = `E2E列表简化-${Date.now()}`;
    const addRes = await request.post('/api/receiving/add', {
      multipart: {
        shipmentId: String(shipmentId),
        shortName: uniqueName,
        quantity: '4',
        priceMode: 'unit',
        amount: '2.5',
      },
    });
    expect(addRes.ok()).toBeTruthy();
    const added = await addRes.json();
    const receivingId = Number(added.receivingRecordId);
    const productId = Number(added.productId);

    await page.goto(`/receiving?shipmentId=${shipmentId}&status=pending`);
    await expect(page.getByText(uniqueName).first()).toBeVisible({ timeout: 20000 });
    await expect(page.locator('[data-testid^="receiving-row-"]').getByText('商品全名：')).toHaveCount(0);
    await expect(page.locator(`[data-testid="receiving-original-name-${receivingId}"]`)).toHaveCount(0);
    await expect(page.locator(`[data-testid="receiving-product-spec-${receivingId}"]`)).toHaveCount(0);

    await page.getByTestId(`receiving-details-${receivingId}`).click();
    await expect(page.getByText(uniqueName).first()).toBeVisible({ timeout: 10000 });
    await expect(page.getByTestId('delete-manual-receiving-product')).toBeVisible();
    await page.getByTestId('delete-manual-receiving-product').click();
    await expect(page.getByTestId('delete-manual-receiving-confirm')).toBeVisible();
    await page.getByTestId('delete-manual-cancel').click();
    await expect(page.getByTestId('delete-manual-receiving-confirm')).toHaveCount(0);
    await expect(page.getByText(uniqueName).first()).toBeVisible();
    await page.keyboard.press('Escape');

    // Narrow viewport: list + confirm dialog remain usable
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByTestId(`receiving-details-${receivingId}`).click();
    await expect(page.getByTestId('delete-manual-receiving-product')).toBeVisible();
    await page.getByTestId('delete-manual-receiving-product').click();
    await expect(page.getByTestId('delete-manual-receiving-confirm')).toBeVisible();
    await expect(page.getByTestId('delete-manual-confirm-name')).toContainText(uniqueName);
    await page.getByTestId('delete-manual-cancel').click();

    // Cleanup via API so fixture DB does not accumulate rows across runs
    await request.post('/api/receiving/manual-product/delete', {
      data: { productId, shipmentId },
    });
  });

  test('selection, sticky bar, and controls survive open/close detail', async ({ page }) => {
    await page.route('**/api/shipments?*', (route) =>
      route.fulfill({
        json: {
          items: [
            {
              id: 9301,
              shipment_no: 'E2E-SHIP-SEL',
              display_name: 'Select',
              workflowStatus: 'in_progress',
            },
          ],
        },
      }),
    );
    await page.route('**/api/receiving?*', (route) =>
      route.fulfill({
        json: {
          items: [701, 702, 703].map((id, index) => ({
            id,
            productId: 7000 + index,
            defaultQuantity: 2,
            receivedQuantity: 0,
            productCode: null,
            status: 'draft',
            isManuallyHidden: false,
            shortName: `选择商品${index + 1}`,
            liveNameSuffix: '',
            displayLiveName: `选择商品${index + 1}`,
            originalName: `完整名称${index + 1}`,
            originalColor: null,
            originalSpec: `规格${index + 1}`,
            sourceType: 'import',
            orderNumbers: [`ORD-${id}`],
            orderNumberLabel: `ORD-${id}`,
            primaryTracking: `JT${id}`,
            trackingValues: [`JT${id}`],
            shipmentNo: 'E2E-SHIP-SEL',
            shipmentDisplayName: 'Select',
            referenceUnitCostMyr: 1,
            hasImage: false,
            imageUrl: null,
          })),
          suggestedCode: 'E2E200',
          readOnly: false,
          workflowStatus: 'in_progress',
        },
      }),
    );
    await page.route('**/api/products/7000*', (route) =>
      route.fulfill({
        json: {
          id: 7000,
          orderNo: 'ORD-701',
          sourceOrderNumbers: ['ORD-701'],
          shortName: '选择商品1',
          liveNameSuffix: '',
          displayLiveName: '选择商品1',
          shortNameStatus: 'done',
          shortNameError: null,
          originalName: '完整名称1',
          originalColor: '',
          originalSpec: '规格1',
          currentQuantity: 2,
          originalQuantity: 2,
          originalUnitPriceRmb: 1,
          originalLineTotalRmb: 2,
          sourceType: 'import',
          sourceLabel: null,
          notes: null,
          sourceFilename: null,
          sourceSubfolder: null,
          referenceTotalMyr: null,
          identifiers: [],
          sourceLogistics: [],
          shipments: [{ id: 9301, shipmentNo: 'E2E-SHIP-SEL', displayName: 'Select' }],
          hasImage: false,
          imageUrl: null,
          sellingPriceMyr: null,
          referenceUnitCostMyr: 1,
          splitChildren: [],
          splitParent: null,
          bundleComponents: [],
          bundleImageCandidates: null,
          transformation: null,
          manualDeletionEligibility: { eligible: false, reasonCode: 'NOT_MANUAL_RECEIVING_PRODUCT', reasonMessage: 'x' },
        },
      }),
    );

    await page.goto('/receiving?shipmentId=9301&status=pending');

    await page.locator('[data-testid="receiving-row-701"] input[type="checkbox"]').check();
    await page.locator('[data-testid="receiving-row-702"] input[type="checkbox"]').check();
    await expect(page.getByTestId('receiving-bulk-action-bar')).toBeVisible();
    await expect(page.getByTestId('receiving-bulk-action-bar')).toContainText('2');

    await page.getByTestId('receiving-details-701').click();
    await expect(page.getByText('完整名称1').first()).toBeVisible({ timeout: 10000 });
    await expect(page.getByText('规格1').first()).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByText('完整名称1')).toHaveCount(0);

    await expect(page.locator('[data-testid="receiving-row-701"] input[type="checkbox"]')).toBeChecked();
    await expect(page.locator('[data-testid="receiving-row-702"] input[type="checkbox"]')).toBeChecked();
    await expect(page.getByTestId('receiving-bulk-action-bar')).toBeVisible();
    await expect(page.getByTestId('receiving-bulk-action-bar')).toContainText('2');

    await expect(page.getByTestId('receiving-save-701')).toBeVisible();
    await expect(page.getByTestId('receiving-confirm-701')).toBeVisible();
    await expect(page.getByTestId('receiving-details-701')).toBeVisible();
    await expect(page.getByTestId('product-code-input-701')).toBeVisible();
    await expect(page.locator('[data-testid^="receiving-row-"]').getByText('商品全名：')).toHaveCount(0);
  });
});
