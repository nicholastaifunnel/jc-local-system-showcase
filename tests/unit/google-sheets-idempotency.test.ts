import { describe, expect, it } from 'vitest';
import {
  assertPreviewMatchesConfirm,
  buildConfirmationIdempotencyKey,
  buildPlanFingerprint,
  hashVisibleSnapshot,
} from '@/lib/google-sheets/preview-store';
import type { StoredPreview } from '@/lib/google-sheets/preview-store';

function samplePreview(overrides?: Partial<StoredPreview>): StoredPreview {
  const base: StoredPreview = {
    previewId: 'preview-a',
    planFingerprint: 'plan-a',
    spreadsheetId: 'sheet-1',
    visibleSheet: 'JC产品资料',
    orderDate: '2026-07-01',
    orderIds: [1, 2],
    visibleSnapshotHash: 'vis-a',
    items: [],
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  };
  return { ...base, ...overrides };
}

describe('google sheets confirmation idempotency keys', () => {
  it('same confirmation inputs produce the same key', () => {
    const a = buildConfirmationIdempotencyKey({
      previewId: 'p1',
      confirmationRequestId: 'c1',
      planFingerprint: 'f1',
      updateOrderIds: [2, 1],
    });
    const b = buildConfirmationIdempotencyKey({
      previewId: 'p1',
      confirmationRequestId: 'c1',
      planFingerprint: 'f1',
      updateOrderIds: [1, 2],
    });
    expect(a).toBe(b);
  });

  it('different previewId changes the key even with same order plan fields', () => {
    const a = buildConfirmationIdempotencyKey({
      previewId: 'p1',
      confirmationRequestId: 'c1',
      planFingerprint: 'f1',
      updateOrderIds: [],
    });
    const b = buildConfirmationIdempotencyKey({
      previewId: 'p2',
      confirmationRequestId: 'c1',
      planFingerprint: 'f1',
      updateOrderIds: [],
    });
    expect(a).not.toBe(b);
  });

  it('visible snapshot change changes plan fingerprint', () => {
    const common = {
      spreadsheetId: 's',
      visibleSheet: 'JC产品资料',
      orderDate: '2026-07-01',
      orderIds: [1, 2, 3],
      items: [
        { orderId: 1, reconcileStatus: 'NEW_ORDER', payloadHash: 'h1', estimatedRows: 1 },
        { orderId: 2, reconcileStatus: 'EXACT_VISIBLE_MATCH', payloadHash: 'h2', estimatedRows: 1 },
      ],
    };
    const oldPlan = buildPlanFingerprint({
      ...common,
      visibleSnapshotHash: hashVisibleSnapshot([['下单日期'], ['2026-07-01', 'A']]),
    });
    const newPlan = buildPlanFingerprint({
      ...common,
      items: common.items.map((item) => ({
        ...item,
        reconcileStatus: 'MISSING_VISIBLE_ORDER',
      })),
      visibleSnapshotHash: hashVisibleSnapshot([['下单日期']]),
    });
    expect(oldPlan).not.toBe(newPlan);
  });

  it('rejects confirmation when planFingerprint mismatches preview', () => {
    expect(() => assertPreviewMatchesConfirm({
      preview: samplePreview(),
      previewId: 'preview-a',
      planFingerprint: 'other-plan',
      confirmationRequestId: 'c1',
      spreadsheetId: 'sheet-1',
      orderDate: '2026-07-01',
      orderIds: [1, 2],
    })).toThrow('同步计划已变化');
  });

  it('rejects confirmation when order ids diverge from preview', () => {
    expect(() => assertPreviewMatchesConfirm({
      preview: samplePreview(),
      previewId: 'preview-a',
      planFingerprint: 'plan-a',
      confirmationRequestId: 'c1',
      spreadsheetId: 'sheet-1',
      orderDate: '2026-07-01',
      orderIds: [1, 2, 3],
    })).toThrow('选中订单已变化');
  });
});
