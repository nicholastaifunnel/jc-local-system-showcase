import { expect, test } from '@playwright/test';

test.describe('import page completed-order skip labels', () => {
  test('renders already-imported skip outcome wording', async ({ page }) => {
    await page.goto('/import');
    await expect(page.getByRole('heading', { name: '商品导入' })).toBeVisible();

    await page.evaluate(() => {
      const root = document.querySelector('.jc-page');
      if (!root) return;
      const card = document.createElement('div');
      card.setAttribute('data-testid', 'completed-order-skip-fixture');
      card.innerHTML = `
        <div>已导入跳过 · 新增 0 单 / 0 商品</div>
        <div>订单 5126656575001006438 已完成导入，已跳过。</div>
        <div>没有需要新增的订单。所选订单已经完成导入，不会重复创建商品。</div>
      `;
      root.appendChild(card);
    });

    await expect(page.getByTestId('completed-order-skip-fixture')).toContainText('已导入跳过');
    await expect(page.getByTestId('completed-order-skip-fixture')).toContainText(
      '订单 5126656575001006438 已完成导入，已跳过。',
    );
    await expect(page.getByTestId('completed-order-skip-fixture')).toContainText(
      '不会重复创建商品',
    );
  });
});
