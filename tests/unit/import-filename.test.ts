import { describe, expect, it } from 'vitest';
import { safeUploadBasename } from '@/lib/import-service';

describe('safeUploadBasename', () => {
  it('strips webkitRelativePath from browser folder uploads', () => {
    expect(safeUploadBasename('订单1/订单 - Copy (2)/订单详情预览.pdf', 'upload.pdf')).toBe(
      '订单详情预览.pdf',
    );
    expect(safeUploadBasename('订单1\\订单 - Copy (7)\\订单详情预览.pdf', 'upload.pdf')).toBe(
      '订单详情预览.pdf',
    );
  });

  it('returns fallback for empty or traversal names', () => {
    expect(safeUploadBasename('', 'upload.pdf')).toBe('upload.pdf');
    expect(safeUploadBasename('..', 'upload.pdf')).toBe('upload.pdf');
  });
});
