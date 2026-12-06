import { describe, expect, it } from 'vitest';
import { planSourceImageMapping } from '@/lib/source-image-reconciliation';

function assets(names: string[]) {
  return names.map((filename) => ({ filename, buffer: Buffer.from(`image:${filename}`) }));
}

describe('shared source image mapper', () => {
  it('maps numeric filenames to exact stable sequences without shifting gaps', () => {
    const plan = planSourceImageMapping(assets(['1.jpg', '3.jpg', '4.JPG']), [1, 2, 3, 4]);
    expect([...plan.mapped.keys()]).toEqual([1, 3, 4]);
    expect(plan.mapped.has(2)).toBe(false);
    expect(plan.mapped.get(4)?.mappingReason).toBe('numeric_exact');
  });

  it('uses an explicit manifest sequence before filename inference', () => {
    const plan = planSourceImageMapping(
      [{ filename: 'not-numeric.jpg', buffer: Buffer.from('manifest'), productSequence: 4 }],
      [1, 2, 3, 4],
    );
    expect(plan.mapped.get(4)?.mappingReason).toBe('manifest_exact');
    expect(plan.mapped.has(1)).toBe(false);
  });

  it('maps one valid nonnumeric image only for one product', () => {
    const plan = planSourceImageMapping(assets(['O1CN-safe.webp']), [7]);
    expect(plan.mapped.get(7)?.mappingReason).toBe('single_product_unique_image');
  });

  it('blocks multiple nonnumeric images for multiple products', () => {
    const plan = planSourceImageMapping(assets(['a.jpg', 'b.png']), [1, 2]);
    expect(plan.mapped.size).toBe(0);
    expect(plan.unmappedNonNumeric).toHaveLength(2);
  });

  it('ignores PDFs, system files, unsupported image types and empty files', () => {
    const plan = planSourceImageMapping(
      [
        { filename: '1.pdf', buffer: Buffer.from('pdf') },
        { filename: 'Thumbs.db', buffer: Buffer.from('system') },
        { filename: '2.gif', buffer: Buffer.from('gif') },
        { filename: '3.jpg', buffer: Buffer.alloc(0) },
      ],
      [1, 2, 3],
    );
    expect(plan.mapped.size).toBe(0);
  });
});
