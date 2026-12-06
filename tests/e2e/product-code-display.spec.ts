import { expect, test } from '@playwright/test';

async function findShipmentWithConfirmedCode(request: import('@playwright/test').APIRequestContext) {
  const shipments = await (await request.get('/api/shipments?workflowStatus=all')).json();
  for (const shipment of shipments.items ?? []) {
    const products = await (
      await request.get(`/api/products?filter=in_shipment&shipmentId=${shipment.id}`)
    ).json();
    const confirmed = (products.items ?? []).find(
      (item: { receivingStatus?: string; receivingProductCode?: string | null }) =>
        item.receivingStatus === 'confirmed' && item.receivingProductCode?.trim(),
    );
    const draft = (products.items ?? []).find(
      (item: { receivingStatus?: string }) => item.receivingStatus && item.receivingStatus !== 'confirmed',
    );
    if (confirmed) {
      return { shipment, confirmed, draft };
    }
  }
  return null;
}

async function findReceivingWithConfirmedCode(request: import('@playwright/test').APIRequestContext) {
  const shipments = await (await request.get('/api/shipments?workflowStatus=all')).json();
  for (const shipment of shipments.items ?? []) {
    const receiving = await (await request.get(`/api/receiving?shipmentId=${shipment.id}`)).json();
    const confirmed = (receiving.items ?? []).find(
      (item: { status: string; productCode?: string | null }) =>
        item.status === 'confirmed' && item.productCode?.trim(),
    );
    const draft = (receiving.items ?? []).find((item: { status: string }) => item.status !== 'confirmed');
    if (confirmed) {
      return { shipment, confirmed, draft, workflowStatus: receiving.workflowStatus as string | undefined };
    }
  }
  return null;
}

test.describe('confirmed product code display', () => {
  test('product pool shows confirmed code only in shipment view', async ({ page, request }) => {
    const found = await findShipmentWithConfirmedCode(request);
    if (!found) {
      test.skip(true, 'No shipment with confirmed product code');
      return;
    }
    const { shipment, confirmed, draft } = found;

    await page.goto('/products');
    await expect(page.getByText('商品池').first()).toBeVisible({ timeout: 15000 });
    await page.getByRole('button', { name: '商品池商品' }).click();
    await expect(page.getByText('加载中...')).toHaveCount(0, { timeout: 30000 });
    await expect(page.locator('[data-testid^="product-code-summary-"]')).toHaveCount(0);

    await page.getByRole('button', { name: '全部商品' }).click();
    await expect(page.getByText('加载中...')).toHaveCount(0, { timeout: 30000 });
    await expect(page.locator('[data-testid^="product-code-summary-"]')).toHaveCount(0);

    await page.getByRole('button', { name: '已入海运 / 点货' }).click();
    await expect(page.getByTestId('products-workflow-filter')).toBeVisible({ timeout: 15000 });

    const workflow = page.getByRole('combobox', { name: '海运状态' });
    await workflow.focus();
    await workflow.press('Enter');
    const allWorkflowOption = page.getByRole('option', { name: '全部' });
    await expect(allWorkflowOption).toBeVisible({ timeout: 15000 });
    await allWorkflowOption.click();
    await expect(page.getByText('加载中...')).toHaveCount(0, { timeout: 30000 });

    const shipmentSelect = page.getByRole('combobox', { name: '海运批次筛选' });
    await shipmentSelect.click({ force: true });
    const shipmentOption = page.getByTestId(`jc-select-option-${shipment.id}`);
    await expect(shipmentOption).toBeVisible({ timeout: 15000 });
    await shipmentOption.click({ force: true });
    await expect(page.getByText('加载中...')).toHaveCount(0, { timeout: 30000 });

    const codeSummary = page.getByTestId(`product-code-summary-${confirmed.id}`);
    await expect(codeSummary).toBeVisible({ timeout: 15000 });
    await expect(codeSummary).toContainText(`商品编号：${String(confirmed.receivingProductCode).trim()}`);
    const fontSize = await codeSummary.evaluate((el) => window.getComputedStyle(el).fontSize);
    expect(fontSize).toBe('12px');

    if (draft) {
      await expect(page.getByTestId(`product-code-summary-${draft.id}`)).toHaveCount(0);
    }
  });

  test('receiving shows code summary for confirmed rows only and keeps code column', async ({ page, request }) => {
    const found = await findReceivingWithConfirmedCode(request);
    if (!found) {
      test.skip(true, 'No receiving record with confirmed product code');
      return;
    }
    const { shipment, confirmed, draft, workflowStatus } = found;

    await page.goto('/receiving');
    await expect(page.getByText('点货').first()).toBeVisible({ timeout: 15000 });
    await expect(page.getByText('加载中...')).toHaveCount(0, { timeout: 30000 });

    const workflow = page.getByRole('combobox', { name: '海运状态' });
    await workflow.focus();
    await workflow.press('Enter');
    const allWorkflowOption = page.getByRole('option', { name: '全部' });
    await expect(allWorkflowOption).toBeVisible({ timeout: 15000 });
    await allWorkflowOption.click();
    await expect(page.getByText('加载中...')).toHaveCount(0, { timeout: 30000 });

    const shipmentSelect = page.getByRole('combobox', { name: '海运批次' });
    await shipmentSelect.click({ force: true });
    await page.getByTestId(`jc-select-option-${shipment.id}`).click({ force: true });
    await expect(page.getByText('加载中...')).toHaveCount(0, { timeout: 30000 });

    const tabs = page.getByTestId('receiving-status-tabs');
    if ((await tabs.count()) === 0) {
      test.skip(true, 'No receiving records after selecting shipment');
      return;
    }

    await page.getByTestId('status-tab-pending').click();
    if (draft) {
      await expect(page.getByTestId(`receiving-code-summary-${draft.id}`)).toHaveCount(0);
      await expect(page.getByTestId(`product-code-input-${draft.id}`)).toBeVisible();
    }

    await page.getByTestId('status-tab-confirmed').click();
    const summary = page.getByTestId(`receiving-code-summary-${confirmed.id}`);
    await expect(summary).toBeVisible({ timeout: 15000 });
    await expect(summary).toContainText(`商品编号：${String(confirmed.productCode).trim()}`);
    const fontSize = await summary.evaluate((el) => window.getComputedStyle(el).fontSize);
    expect(fontSize).toBe('14px');
    await expect(page.getByTestId(`product-code-input-${confirmed.id}`)).toBeVisible();

    await page.getByTestId('status-tab-all').click();
    await expect(page.getByTestId(`receiving-code-summary-${confirmed.id}`)).toBeVisible();
    if (draft) {
      await expect(page.getByTestId(`receiving-code-summary-${draft.id}`)).toHaveCount(0);
    }

    if (workflowStatus === 'completed') {
      await expect(page.getByTestId('receiving-readonly-banner')).toBeVisible();
      await expect(page.getByTestId(`receiving-code-summary-${confirmed.id}`)).toBeVisible();
    }
  });
});
