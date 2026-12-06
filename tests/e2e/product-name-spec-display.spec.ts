import { expect, test, type Locator } from '@playwright/test';

const FULL_NAME =
  '新款卡通3D立体浮雕叠叠乐贴纸创意儿童手工装饰粘贴解压桌面摆件';
const FULL_SPEC = '颜色：星空漫游家';

async function assertNoEllipsisClamp(locator: Locator) {
  const styles = await locator.evaluate((el) => {
    const style = window.getComputedStyle(el);
    return {
      textOverflow: style.textOverflow,
      webkitLineClamp: style.webkitLineClamp,
      className: el.className,
    };
  });
  expect(styles.textOverflow).not.toBe('ellipsis');
  expect(styles.webkitLineClamp === 'none' || styles.webkitLineClamp === '' || styles.webkitLineClamp === '0').toBe(true);
  expect(styles.className).not.toMatch(/line-clamp|truncate/);
}

test.describe('complete product name and specification display', () => {
  test('product pool shows full name and full spec without duplicate color', async ({ page }) => {
    await page.goto('/products');
    await expect(page.getByText('商品池').first()).toBeVisible({ timeout: 15000 });
    const allResponse = page.waitForResponse(
      (res) => res.url().includes('/api/products') && res.url().includes('filter=all'),
    );
    await page.getByRole('button', { name: '全部商品' }).click();
    await allResponse;

    const name = page.getByText(FULL_NAME).first();
    await expect(name).toBeVisible({ timeout: 15000 });
    await assertNoEllipsisClamp(name);

    const spec = page.locator('[data-testid^="product-spec-"]').filter({ hasText: FULL_SPEC }).first();
    await expect(spec).toBeVisible();
    await expect(spec).toHaveText(`规格：${FULL_SPEC}`);
    await assertNoEllipsisClamp(spec);

    await expect(page.locator('[data-testid^="product-color-"]')).toHaveCount(0);
    const specText = await spec.innerText();
    expect((specText.match(/颜色\s*[：:]/g) || []).length).toBe(1);
    expect(specText).not.toContain('｜');
  });

  test('product pool remains readable on a narrow viewport', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/products');
    const allResponse = page.waitForResponse(
      (res) => res.url().includes('/api/products') && res.url().includes('filter=all'),
    );
    await page.getByRole('button', { name: '全部商品' }).click();
    await allResponse;

    await expect(page.getByText(FULL_NAME).first()).toBeVisible({ timeout: 15000 });
    await expect(page.getByText(FULL_SPEC).first()).toBeVisible();
    const box = await page.getByText(FULL_NAME).first().boundingBox();
    expect((box?.height ?? 0)).toBeGreaterThan(20);
  });

  test('receiving list omits full name/spec while detail keeps them', async ({ page }) => {
    await page.route('**/api/shipments?*', (route) =>
      route.fulfill({
        json: {
          items: [
            {
              id: 9101,
              shipment_no: 'E2E-SHIP-NS',
              display_name: 'Name Spec',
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
              id: 501,
              productId: 5001,
              defaultQuantity: 2,
              receivedQuantity: 0,
              productCode: null,
              status: 'draft',
              isManuallyHidden: false,
              shortName: '叠叠乐短名',
              liveNameSuffix: '',
              displayLiveName: '叠叠乐短名',
              originalName: FULL_NAME,
              originalColor: '星空漫游家',
              originalSpec: FULL_SPEC,
              sourceType: 'import',
              orderNumbers: ['5124367226936015620'],
              orderNumberLabel: '5124367226936015620',
              primaryTracking: 'JT512436722693601',
              trackingValues: ['JT512436722693601'],
              shipmentNo: 'E2E-SHIP-NS',
              shipmentDisplayName: 'Name Spec',
              referenceUnitCostMyr: 1,
              hasImage: false,
              imageUrl: null,
            },
          ],
          suggestedCode: 'E2E001',
          readOnly: false,
          workflowStatus: 'in_progress',
        },
      }),
    );
    await page.route('**/api/products/5001*', (route) =>
      route.fulfill({
        json: {
          id: 5001,
          orderNo: '5124367226936015620',
          sourceOrderNumbers: ['5124367226936015620'],
          shortName: '叠叠乐短名',
          liveNameSuffix: '',
          displayLiveName: '叠叠乐短名',
          shortNameStatus: 'done',
          shortNameError: null,
          originalName: FULL_NAME,
          originalColor: '星空漫游家',
          originalSpec: FULL_SPEC,
          currentQuantity: 2,
          originalQuantity: 2,
          originalUnitPriceRmb: 1,
          originalLineTotalRmb: 2,
          sourceType: 'import',
          sourceLabel: null,
          notes: null,
          sourceFilename: 'sample.pdf',
          sourceSubfolder: 'in',
          referenceTotalMyr: null,
          identifiers: [],
          sourceLogistics: [],
          shipments: [{ id: 9101, shipmentNo: 'E2E-SHIP-NS', displayName: 'Name Spec' }],
          hasImage: false,
          imageUrl: null,
          sellingPriceMyr: null,
          referenceUnitCostMyr: 1,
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

    await page.goto('/receiving?shipmentId=9101&status=pending');
    await expect(page.getByTestId('receiving-product-name-501')).toContainText('叠叠乐短名');
    await expect(page.getByTestId('receiving-order-number-501')).toContainText('5124367226936015620');
    await expect(page.locator('[data-testid^="receiving-row-"]').getByText('商品全名：')).toHaveCount(0);
    await expect(page.getByTestId('receiving-original-name-501')).toHaveCount(0);
    await expect(page.getByTestId('receiving-product-spec-501')).toHaveCount(0);
    await expect(page.locator('[data-testid^="receiving-row-"]').getByText(`规格：${FULL_SPEC}`)).toHaveCount(0);

    await page.getByTestId('receiving-details-501').click();
    await expect(page.getByText(FULL_NAME).first()).toBeVisible({ timeout: 10000 });
    await expect(page.getByText(FULL_SPEC).first()).toBeVisible();
    await expect(page.getByTestId('delete-manual-receiving-product')).toHaveCount(0);
  });

  test('selection and sticky controls still work in product pool', async ({ page }) => {
    await page.goto('/products');
    const allResponse = page.waitForResponse(
      (res) => res.url().includes('/api/products') && res.url().includes('filter=all'),
    );
    await page.getByRole('button', { name: '全部商品' }).click();
    await allResponse;

    const checkbox = page.locator('[data-testid^="product-select-"]').first();
    await expect(checkbox).toBeVisible({ timeout: 15000 });
    await checkbox.check();
    await expect(checkbox).toBeChecked();
  });

  test('product excel and google sheets surfaces still load', async ({ page }) => {
    await page.goto('/export');
    await expect(page.getByText(/产品资料|Excel|导出|Google/i).first()).toBeVisible({ timeout: 20000 });
  });
});
