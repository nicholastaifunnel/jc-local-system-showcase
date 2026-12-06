import { describe, expect, it } from 'vitest';
import { recentSevenDayTestHelpers } from '@/lib/google-sheets/recent-seven-day-upload';
import {
  acquireGoogleSheetsUploadLock,
  resetGoogleSheetsUploadLockForTests,
} from '@/lib/google-sheets/upload-lock';

describe('recent seven-day Google Sheets safety helpers', () => {
  it('keeps long order ids as exact strings and only trims outer whitespace', () => {
    expect(recentSevenDayTestHelpers.safeOrderId(
      ' 5125986830723370425 ',
      'fixture',
    )).toBe('5125986830723370425');
  });

  it('rejects numeric and scientific-notation order ids without guessing', () => {
    expect(() => recentSevenDayTestHelpers.safeOrderId(
      5125986830723370000,
      'fixture',
    )).toThrow(/数字格式/);
    expect(() => recentSevenDayTestHelpers.safeOrderId(
      '5.12598683072337E+18',
      'fixture',
    )).toThrow(/科学计数法/);
  });

  it('blocks overlapping manual and recent uploads with one shared lock', () => {
    resetGoogleSheetsUploadLockForTests();
    const release = acquireGoogleSheetsUploadLock('manual');
    expect(() => acquireGoogleSheetsUploadLock('recent')).toThrow(
      /GOOGLE_SHEETS_UPLOAD_ALREADY_RUNNING/,
    );
    release();
    const releaseRecent = acquireGoogleSheetsUploadLock('recent');
    releaseRecent();
  });
});
