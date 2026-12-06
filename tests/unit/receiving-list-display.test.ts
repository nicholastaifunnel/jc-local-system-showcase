import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '../..');

describe('receiving list display contract', () => {
  it('omits full product name and specification rows from receiving list markup', () => {
    const receivingPage = fs.readFileSync(path.join(root, 'app/receiving/page.tsx'), 'utf8');
    expect(receivingPage).not.toContain('商品全名：');
    expect(receivingPage).not.toContain('receiving-original-name-');
    expect(receivingPage).not.toContain('receiving-product-spec-');
    expect(receivingPage).toContain('receiving-product-name-');
    expect(receivingPage).toContain('receiving-order-number-');
    expect(receivingPage).toContain('receiving-shipment-');
    expect(receivingPage).toContain('receiving-cost-');
    expect(receivingPage).toContain('receiving-selling-price-');
    expect(receivingPage).toContain('receiving-details-');
    expect(receivingPage).toContain('allowManualReceivingDelete');
  });

  it('keeps full name and specification in product detail and product pool', () => {
    const detailModal = fs.readFileSync(path.join(root, 'components/ProductDetailModal.tsx'), 'utf8');
    const poolRow = fs.readFileSync(path.join(root, 'components/ProductPoolRow.tsx'), 'utf8');
    const restockPage = fs.readFileSync(path.join(root, 'app/restock/page.tsx'), 'utf8');

    expect(detailModal).toContain('detail.originalName');
    expect(detailModal).toContain('detail.originalSpec');
    expect(detailModal).toContain('delete-manual-receiving-product');
    expect(poolRow).toContain('nameBlock.fullName');
    expect(poolRow).toContain('规格：{nameBlock.specification}');
    expect(restockPage).toContain('商品全名：');
    expect(restockPage).toContain('规格：');
  });
});
