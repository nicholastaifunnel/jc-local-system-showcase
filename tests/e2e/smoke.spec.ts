import { expect, test } from '@playwright/test';

const PAGES = [
  { path: '/', title: '控制台' },
  { path: '/import', title: '商品导入' },
  { path: '/short-names', title: '短名优化' },
  { path: '/products', title: '商品池' },
  { path: '/shipments', title: '海运' },
  { path: '/receiving', title: '点货' },
  { path: '/restock', title: '补货' },
  { path: '/export', title: '导出' },
  { path: '/pdf-library', title: 'PDF资料库' },
  { path: '/settings', title: '设置' },
];

for (const page of PAGES) {
  test(`smoke: ${page.path} loads`, async ({ page: browserPage }) => {
    const response = await browserPage.goto(page.path);
    expect(response?.ok()).toBeTruthy();
    await expect(browserPage.locator('body')).toBeVisible();
    await expect(browserPage.locator('text=' + page.title).first()).toBeVisible({ timeout: 15000 });
  });
}

test('health API returns ok', async ({ request }) => {
  const res = await request.get('/api/health');
  expect(res.ok()).toBeTruthy();
  const body = await res.json();
  expect(body.ok).toBe(true);
});

test('collector integration is removed from JC navigation and routes', async ({ page, request }) => {
  await page.goto('/');
  await expect(page.getByRole('link', { name: '商品导入' })).toBeVisible();
  await expect(page.getByRole('link', { name: '1688订单收集' })).toHaveCount(0);

  const pageResponse = await page.goto('/1688-collector');
  expect(pageResponse?.status()).toBe(404);

  const status = await request.get('/api/1688-collector/status');
  expect(status.status()).toBe(404);

  const preview = await request.post('/api/1688-collector/import/preview');
  expect(preview.status()).toBe(404);
});
