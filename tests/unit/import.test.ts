import { describe, expect, it } from 'vitest';
import { mapImages, planImageMapping } from '@/lib/import-service';

function makeImages(names: string[]) {
  return names.map((filename) => ({
    filename,
    buffer: Buffer.from(`img-${filename}`),
  }));
}

describe('TC5: image mapping 1,2,3,5 — no shift to product 4', () => {
  it('maps 5.jpg to product index 5 not 4', () => {
    const mapped = mapImages(makeImages(['1.jpg', '2.jpg', '3.jpg', '5.jpg']), 5);

    expect(mapped.has(1)).toBe(true);
    expect(mapped.has(2)).toBe(true);
    expect(mapped.has(3)).toBe(true);
    expect(mapped.has(4)).toBe(false);
    expect(mapped.has(5)).toBe(true);
    expect(mapped.get(5)?.filename).toBe('5.jpg');
  });
});

describe('image extension priority', () => {
  it('prefers jpg over png for same index', () => {
    const mapped = mapImages(makeImages(['1.png', '1.jpg']), 2);
    expect(mapped.get(1)?.filename).toBe('1.jpg');
  });

  it('recognizes uppercase extensions', () => {
    const plan = planImageMapping(makeImages(['1.JPG']), 1);
    expect(plan.mapped.has(1)).toBe(true);
    expect(plan.numericMapped).toBe(1);
  });
});

describe('global pdf item index', () => {
  it('ignores images beyond product count', () => {
    const mapped = mapImages(makeImages(['1.jpg', '6.jpg']), 5);
    expect(mapped.has(6)).toBe(false);
    expect(mapped.size).toBe(1);
  });
});

describe('non-numeric image mapping rules', () => {
  it('maps 1 product + O1CNabc.jpg', () => {
    const plan = planImageMapping(makeImages(['O1CNabc.jpg']), 1);
    expect(plan.mapped.get(1)?.filename).toBe('O1CNabc.jpg');
    expect(plan.singleNonNumericMapped).toBe(1);
    expect(plan.missingCount).toBe(0);
  });

  it('does not auto-map 1 product + 2 non-numeric images', () => {
    const plan = planImageMapping(makeImages(['O1CNa.jpg', 'O1CNb.jpg']), 1);
    expect(plan.mapped.size).toBe(0);
    expect(plan.multiCandidateCount).toBe(2);
    expect(plan.warnings).toContain('多张候选图片，需要人工选择');
    expect(plan.unmappedNonNumeric).toHaveLength(2);
  });

  it('maps 2 products with 1.jpg and 2.jpg correctly', () => {
    const plan = planImageMapping(makeImages(['1.jpg', '2.jpg']), 2);
    expect(plan.mapped.get(1)?.filename).toBe('1.jpg');
    expect(plan.mapped.get(2)?.filename).toBe('2.jpg');
    expect(plan.numericMapped).toBe(2);
  });

  it('maps product1 numeric only when 2 products + 1.jpg + O1CN', () => {
    const plan = planImageMapping(makeImages(['1.jpg', 'O1CNabc.jpg']), 2);
    expect(plan.mapped.get(1)?.filename).toBe('1.jpg');
    expect(plan.mapped.has(2)).toBe(false);
    expect(plan.missingCount).toBe(1);
    expect(plan.unmappedNonNumeric).toHaveLength(1);
  });

  it('does not guess with 2 products and 2 O1CN images', () => {
    const plan = planImageMapping(makeImages(['O1CNa.jpg', 'O1CNb.jpg']), 2);
    expect(plan.mapped.size).toBe(0);
    expect(plan.warnings.some((w) => w.includes('非数字图片'))).toBe(true);
    expect(plan.unmappedNonNumeric).toHaveLength(2);
  });

  it('handles webkitRelativePath in image filename', () => {
    const plan = planImageMapping(
      makeImages(['订单1/订单 - Copy (4)/O1CN01ABCXYZ.jpg']),
      1,
    );
    expect(plan.mapped.get(1)?.filename).toContain('O1CN01ABCXYZ.jpg');
    expect(plan.singleNonNumericMapped).toBe(1);
  });
});
