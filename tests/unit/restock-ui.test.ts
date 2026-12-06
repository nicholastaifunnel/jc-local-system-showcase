import { describe, expect, it } from 'vitest';
import {
  countRestockStatuses,
  filterRestockItems,
  formatRestockTargetShipmentLabel,
  summarizeRestockResult,
} from '@/lib/restock-ui';
import {
  classifyRestockTargetDuplicate,
  planRestockStatusTransition,
  type RestockTargetPairState,
} from '@/lib/restock';

const items = [
  {
    shortName: '蓝杯', originalName: 'Blue Cup', orderNumber: 'ORDER-1',
    sourceShipmentNo: 'SHIP-A', sourceShipmentName: '海运 A', productCode: 'A100',
    productId: 10, receivingId: 20, restockStatus: 'pending',
  },
  {
    shortName: '红碗', originalName: 'Red Bowl', orderNumber: 'ORDER-2',
    sourceShipmentNo: 'SHIP-B', sourceShipmentName: '海运 B', productCode: null,
    productId: 11, receivingId: 21, restockStatus: 'refunded',
  },
];

describe('restock UI helpers', () => {
  it('filters by product, order, shipment, code, Product id, and Receiving id', () => {
    expect(filterRestockItems(items, '蓝杯')).toEqual([items[0]]);
    expect(filterRestockItems(items, 'order-2')).toEqual([items[1]]);
    expect(filterRestockItems(items, 'ship-a')).toEqual([items[0]]);
    expect(filterRestockItems(items, 'a100')).toEqual([items[0]]);
    expect(filterRestockItems(items, '11')).toEqual([items[1]]);
    expect(filterRestockItems(items, '21')).toEqual([items[1]]);
    expect(filterRestockItems(items, '')).toBe(items);
  });

  it('counts only pending and refunded tabs', () => {
    expect(countRestockStatuses([...items, { ...items[0], restockStatus: 'transferred' }]))
      .toEqual({ pending: 1, refunded: 1 });
  });

  it('formats target labels with shipment details and summarizes result buckets', () => {
    expect(formatRestockTargetShipmentLabel({
      shipment_no: 'SHIP-C', display_name: '海运 C', workflowStatus: 'in_progress',
      tracking_count: 12, imported_at: '2026-07-16 10:00:00',
    })).toContain('SHIP-C');
    expect(formatRestockTargetShipmentLabel({
      shipment_no: 'SHIP-C', display_name: '海运 C', workflowStatus: 'in_progress',
      tracking_count: 12, imported_at: '2026-07-16 10:00:00',
    })).toContain('12 tracking');
    expect(summarizeRestockResult({ succeeded: [1, 2], skipped: [3], failed: [] }))
      .toEqual({ succeeded: 2, skipped: 1, failed: 0 });
  });

  it('plans reversible refund transitions without toggling repeated requests', () => {
    expect(planRestockStatusTransition('pending', 'refund')).toMatchObject({ kind: 'change', target: 'refunded' });
    expect(planRestockStatusTransition('refunded', 'refund')).toMatchObject({ kind: 'skip', target: 'refunded' });
    expect(planRestockStatusTransition('refunded', 'cancel_refund')).toMatchObject({ kind: 'change', target: 'pending' });
    expect(planRestockStatusTransition('pending', 'cancel_refund')).toMatchObject({ kind: 'skip', target: 'pending' });
    expect(planRestockStatusTransition('transferred', 'refund')).toMatchObject({ kind: 'reject', target: null });
  });

  it('classifies every target pair duplicate reason without overwriting target data', () => {
    const base: RestockTargetPairState = {
      link_id: 1, receiving_id: 2, is_manually_hidden: 0,
      restock_status: 'none', receiving_status: 'draft', receiving_hidden: 0,
    };
    expect(classifyRestockTargetDuplicate({ ...base, receiving_id: null })).toContain('缺少Receiving');
    expect(classifyRestockTargetDuplicate({ ...base, link_id: null })).toContain('缺少Link');
    expect(classifyRestockTargetDuplicate({ ...base, restock_status: 'pending' })).toContain('补货状态');
    expect(classifyRestockTargetDuplicate({ ...base, is_manually_hidden: 1 })).toContain('手动隐藏');
    expect(classifyRestockTargetDuplicate({ ...base, receiving_hidden: 1 })).toContain('形态隐藏');
    expect(classifyRestockTargetDuplicate({ ...base, receiving_status: 'confirmed' })).toContain('已确认');
    expect(classifyRestockTargetDuplicate(base)).toContain('待点货');
    expect(classifyRestockTargetDuplicate({ ...base, link_id: null, receiving_id: null })).toBeNull();
  });
});
