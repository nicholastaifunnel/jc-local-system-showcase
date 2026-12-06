import path from 'path';
import { describe, expect, it } from 'vitest';
import {
  isManagedExclusiveImagePath,
  MANUAL_RECEIVING_SOURCE_TYPE,
  MANUAL_RECEIVING_DOC_SHA,
  MANUAL_RECEIVING_ORDER_NO,
} from '@/lib/manual-receiving-deletion';
import { IMAGE_DIR, relativeDataPath } from '@/lib/paths';

describe('manual receiving deletion path safety', () => {
  it('rejects path traversal and unmanaged locations', () => {
    expect(isManagedExclusiveImagePath('../etc/passwd')).toBe(false);
    expect(isManagedExclusiveImagePath('..\\Windows\\system32')).toBe(false);
    expect(isManagedExclusiveImagePath('C:\\Users\\HP\\Downloads\\photo.jpg')).toBe(false);
    expect(isManagedExclusiveImagePath('')).toBe(false);
  });

  it('accepts exclusive paths under the managed IMAGE_DIR', () => {
    const managed = relativeDataPath(path.join(IMAGE_DIR, '42_manual_abc.jpg'));
    expect(isManagedExclusiveImagePath(managed)).toBe(true);
  });

  it('keeps canonical source constants stable', () => {
    expect(MANUAL_RECEIVING_SOURCE_TYPE).toBe('manual_receiving');
    expect(MANUAL_RECEIVING_DOC_SHA).toBe('jc_manual_receiving_placeholder_v1');
    expect(MANUAL_RECEIVING_ORDER_NO).toBe('__manual__');
  });
});
