import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resetTestDatabase } from '../helpers/db-reset';
import { runMigrations, getDb } from '@/lib/db';
import { ensureDataDirs } from '@/lib/paths';
import {
  EXPECTED_COMPLETE_NAME_LANDSCAPE,
  EXPECTED_COMPLETE_NAME_STICKER,
  EXPECTED_COMPLETE_SPECS,
} from '../fixtures/complete-name-spec-buyer-preview';
import { countColorLabelOccurrences } from '@/lib/product-fact-display';

vi.mock('@/lib/pdf-parser', () => ({
  parsePdfBuffer: vi.fn(),
}));

import { parsePdfBuffer, type ParsedDocument } from '@/lib/pdf-parser';
import { importSubfolderAsync } from '@/lib/import-service';
import { GET as getProducts } from '@/app/api/products/route';
import { GET as getProductDetail } from '@/app/api/products/[id]/route';
import { GET as getReceiving } from '@/app/api/receiving/route';
import { listRestockItems } from '@/lib/restock';

const mockedParse = vi.mocked(parsePdfBuffer);

function completeNameSpecDoc(): ParsedDocument & { text: string } {
  const items = [
    {
      sku: 'SZ-833TZ02',
      name: EXPECTED_COMPLETE_NAME_STICKER,
      spec: EXPECTED_COMPLETE_SPECS[0],
      color: '机甲勇士',
      qty: 2,
      price: 12,
      total: 24,
    },
    {
      sku: 'SZ-833TZ03',
      name: EXPECTED_COMPLETE_NAME_STICKER,
      spec: EXPECTED_COMPLETE_SPECS[1],
      color: '甜心入梦',
      qty: 2,
      price: 12,
      total: 24,
    },
    {
      sku: 'SZ-833TZ01',
      name: EXPECTED_COMPLETE_NAME_STICKER,
      spec: EXPECTED_COMPLETE_SPECS[2],
      color: '小熊的伙伴们',
      qty: 2,
      price: 12,
      total: 24,
    },
    {
      sku: 'SZ-833TZ04',
      name: EXPECTED_COMPLETE_NAME_STICKER,
      spec: EXPECTED_COMPLETE_SPECS[3],
      color: '星空漫游家',
      qty: 2,
      price: 12,
      total: 24,
    },
    {
      sku: 'SZ-830TZ02',
      name: EXPECTED_COMPLETE_NAME_LANDSCAPE,
      spec: EXPECTED_COMPLETE_SPECS[4],
      color: '丰收农场（169.0）高透亮膜',
      qty: 1,
      price: 15,
      total: 15,
    },
  ];

  return {
    parserVersion: 'deterministic-parser-v6',
    parseStatus: 'success' as const,
    parseError: null,
    orders: [
      {
        orderNo: '5124367226936015620',
        orderedAt: '2026-07-01',
        shippedAt: null,
        originalTotalRmb: 111,
        domesticFreightRmb: 0,
        discountRmb: 0,
        waybillNumbers: ['JT512436722693601'],
        logisticsNumbers: ['LP00843672269360'],
        identifiers: [
          {
            type: 'tracking_no',
            original: 'JT512436722693601',
            normalized: 'JT512436722693601',
          },
          {
            type: 'order_no',
            original: '5124367226936015620',
            normalized: '5124367226936015620',
          },
        ],
        items: items.map((item, index) => ({
          pdfItemIndex: index + 1,
          originalName: item.name,
          originalColor: item.color,
          originalSpec: item.spec,
          originalQuantity: item.qty,
          originalUnitPriceRmb: item.price,
          originalLineTotalRmb: item.total,
          rawSku: item.sku,
          normalizedSku: item.sku,
        })),
        warnings: [],
      },
    ],
    orderCount: 1,
    totalRmb: 111,
    orderDateMin: '2026-07-01',
    orderDateMax: '2026-07-01',
    shipmentDateMin: null,
    shipmentDateMax: null,
    text: 'fixture-complete-name-spec',
  };
}

describe('complete name/spec import persistence and APIs', () => {
  beforeEach(() => {
    resetTestDatabase();
    ensureDataDirs();
    runMigrations();
    mockedParse.mockReset();
    mockedParse.mockResolvedValue(completeNameSpecDoc());
  });

  it('stores and returns complete product names and specifications', async () => {
    const result = await importSubfolderAsync({
      subfolderName: '订单 - Copy (name-spec)',
      pdfBuffer: Buffer.from('%PDF-1.4 complete-name-spec'),
      pdfFilename: '订单详情预览.pdf',
      images: [],
    });
    expect(result.success).toBe(true);
    expect(result.productCount).toBe(5);

    const db = getDb();
    const rows = db
      .prepare(
        `SELECT original_name, original_spec, original_color, original_quantity, original_unit_price_rmb, original_line_total_rmb
         FROM products ORDER BY pdf_item_index`,
      )
      .all() as Array<{
      original_name: string;
      original_spec: string;
      original_color: string;
      original_quantity: number;
      original_unit_price_rmb: number;
      original_line_total_rmb: number;
    }>;

    expect(rows).toHaveLength(5);
    for (let i = 0; i < 5; i += 1) {
      expect(rows[i].original_name).toBe(
        i < 4 ? EXPECTED_COMPLETE_NAME_STICKER : EXPECTED_COMPLETE_NAME_LANDSCAPE,
      );
      expect(rows[i].original_spec).toBe(EXPECTED_COMPLETE_SPECS[i]);
      expect(countColorLabelOccurrences(rows[i].original_spec)).toBe(1);
      expect(rows[i].original_quantity).toBe(i < 4 ? 2 : 1);
      expect(rows[i].original_unit_price_rmb).toBe(i < 4 ? 12 : 15);
    }

    const poolRes = await getProducts(new Request('http://localhost/api/products?filter=all'));
    const poolJson = await poolRes.json();
    expect(poolJson.items).toHaveLength(5);
    const poolBySpec = new Map(
      (poolJson.items as Array<{ originalName: string; originalSpec: string }>).map((item) => [
        item.originalSpec,
        item,
      ]),
    );
    for (const expectedSpec of EXPECTED_COMPLETE_SPECS) {
      const item = poolBySpec.get(expectedSpec);
      expect(item).toBeTruthy();
      expect(item!.originalSpec).toBe(expectedSpec);
      expect(
        expectedSpec === EXPECTED_COMPLETE_SPECS[4]
          ? item!.originalName === EXPECTED_COMPLETE_NAME_LANDSCAPE
          : item!.originalName === EXPECTED_COMPLETE_NAME_STICKER,
      ).toBe(true);
    }

    const firstId = Number(
      (db.prepare(`SELECT id FROM products ORDER BY pdf_item_index LIMIT 1`).get() as { id: number }).id,
    );
    const detailRes = await getProductDetail(
      new Request(`http://localhost/api/products/${firstId}`),
      { params: Promise.resolve({ id: String(firstId) }) },
    );
    const detailJson = await detailRes.json();
    expect(detailJson.originalName).toBe(EXPECTED_COMPLETE_NAME_STICKER);
    expect(detailJson.originalSpec).toBe(EXPECTED_COMPLETE_SPECS[0]);

    // Attach products to a shipment + receiving so receiving/shipment APIs expose facts.
    const shipment = db
      .prepare(`INSERT INTO shipments (shipment_no, display_name, next_product_code) VALUES ('NS-SHIP', 'Name Spec', 'NS001')`)
      .run();
    const shipmentId = Number(shipment.lastInsertRowid);
    const productIds = db.prepare(`SELECT id FROM products ORDER BY pdf_item_index`).all() as Array<{ id: number }>;
    const orderId = (db.prepare(`SELECT id FROM orders LIMIT 1`).get() as { id: number }).id;
    for (const product of productIds) {
      db.prepare(
        `INSERT INTO shipment_product_links (shipment_id, product_id, matched_order_id) VALUES (?, ?, ?)`,
      ).run(shipmentId, product.id, orderId);
      db.prepare(
        `INSERT INTO receiving_records (shipment_id, product_id, default_quantity, received_quantity, status)
         VALUES (?, ?, 1, 0, 'draft')`,
      ).run(shipmentId, product.id);
    }

    const receivingRes = await getReceiving(
      new Request(`http://localhost/api/receiving?shipmentId=${shipmentId}`),
    );
    const receivingJson = await receivingRes.json();
    expect(receivingJson.items.length).toBeGreaterThanOrEqual(5);
    for (const item of receivingJson.items) {
      expect(item.originalName?.length).toBeGreaterThan(20);
      if (item.originalSpec) {
        expect(countColorLabelOccurrences(item.originalSpec)).toBeLessThanOrEqual(1);
      }
    }

    // Shipment-linked product facts remain complete via product detail / pool.
    const shipmentLinks = db
      .prepare(
        `SELECT p.original_name, p.original_spec
         FROM shipment_product_links spl
         JOIN products p ON p.id = spl.product_id
         WHERE spl.shipment_id = ?
         ORDER BY p.pdf_item_index`,
      )
      .all(shipmentId) as Array<{ original_name: string; original_spec: string }>;
    expect(shipmentLinks).toHaveLength(5);
    expect(shipmentLinks[4].original_name).toBe(EXPECTED_COMPLETE_NAME_LANDSCAPE);
    expect(shipmentLinks[4].original_spec).toBe(EXPECTED_COMPLETE_SPECS[4]);

    // DeepSeek is not involved — short_name may be empty/fallback; facts come from import DTO.
    const shortNames = db.prepare(`SELECT short_name FROM products`).all() as Array<{ short_name: string }>;
    for (const row of shortNames) {
      expect(row.short_name).not.toBe(EXPECTED_COMPLETE_NAME_STICKER);
    }

    // Restock list also exposes complete original name/spec when moved.
    db.prepare(`UPDATE shipment_product_links SET restock_status = 'pending'`).run();
    const restock = listRestockItems('pending', db);
    expect(restock.items.length).toBe(5);
    expect(restock.items.some((item) => item.originalSpec === EXPECTED_COMPLETE_SPECS[4])).toBe(true);
    expect(restock.items.some((item) => item.originalName === EXPECTED_COMPLETE_NAME_LANDSCAPE)).toBe(true);
  });
});
