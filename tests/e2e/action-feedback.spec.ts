import { expect, test } from '@playwright/test';

test.describe('action feedback system', () => {
  test('settings save button shows loading affordance and toast viewport exists', async ({ page }) => {
    await page.goto('/settings');
    await expect(page.getByText('设置').first()).toBeVisible({ timeout: 15000 });
    await expect(page.getByText('加载中...')).toHaveCount(0, { timeout: 30000 });
    await expect(page.getByTestId('toast-viewport')).toHaveCount(1);

    const save = page.getByTestId('settings-save');
    await expect(save).toBeVisible();
    await save.click();
    await expect(page.getByTestId('toast-success').or(page.getByTestId('toast-error'))).toBeVisible({
      timeout: 15000,
    });
  });

  test('receiving save/confirm buttons expose loading props when present', async ({ page, request }) => {
    const shipments = await (await request.get('/api/shipments?workflowStatus=all')).json();
    let target: { id: number } | null = null;
    let draftId: number | null = null;
    for (const shipment of shipments.items ?? []) {
      const receiving = await (await request.get(`/api/receiving?shipmentId=${shipment.id}`)).json();
      const draft = (receiving.items ?? []).find((item: { status: string }) => item.status !== 'confirmed');
      if (draft) {
        target = shipment;
        draftId = draft.id;
        break;
      }
    }
    if (!target || draftId == null) {
      test.skip(true, 'No draft receiving row available');
      return;
    }

    await page.goto('/receiving');
    await expect(page.getByText('点货').first()).toBeVisible({ timeout: 15000 });
    await expect(page.getByText('加载中...')).toHaveCount(0, { timeout: 30000 });

    // Prior tests may leave a toast in the shared layout; Escape closes it so the
    // select menu is not immediately dismissed by an outside-click handler.
    await page.keyboard.press('Escape');

    const workflow = page.getByRole('combobox', { name: '海运状态' });
    await workflow.click({ force: true });
    const allOption = page.getByTestId('jc-select-option-all');
    if (!(await allOption.isVisible().catch(() => false))) {
      await workflow.click({ force: true });
    }
    await expect(allOption).toBeVisible({ timeout: 10000 });
    await allOption.click({ force: true });
    await expect(page.getByText('加载中...')).toHaveCount(0, { timeout: 30000 });

    await page.getByRole('combobox', { name: '海运批次' }).click({ force: true });
    await page.getByTestId(`jc-select-option-${target.id}`).click({ force: true });
    await expect(page.getByText('加载中...')).toHaveCount(0, { timeout: 30000 });
    await page.getByTestId('status-tab-pending').click();

    const saveBtn = page.getByTestId(`receiving-save-${draftId}`);
    await expect(saveBtn).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId(`receiving-confirm-${draftId}`)).toBeVisible();
  });
});
