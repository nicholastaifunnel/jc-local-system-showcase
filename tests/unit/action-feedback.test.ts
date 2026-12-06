import { describe, expect, it } from 'vitest';
import {
  dedupeToastKey,
  getActionErrorMessage,
  toastDurationForTone,
} from '@/lib/action-feedback';

describe('action feedback helpers', () => {
  it('extracts readable API and Error messages', () => {
    expect(getActionErrorMessage({ error: '海运批次已完成，请先重新开启后再修改。' })).toBe(
      '海运批次已完成，请先重新开启后再修改。',
    );
    expect(getActionErrorMessage(new Error('保存失败：编号重复'))).toBe('保存失败：编号重复');
    expect(getActionErrorMessage(new Error('Failed to fetch'))).toBe('网络连接失败，请检查服务是否运行。');
    expect(getActionErrorMessage(null, '默认失败')).toBe('默认失败');
  });

  it('uses tone-based toast durations and dedupe keys', () => {
    expect(toastDurationForTone('success')).toBe(3000);
    expect(toastDurationForTone('error')).toBe(6000);
    expect(toastDurationForTone('error', true)).toBe(0);
    expect(dedupeToastKey('success', '标题', '消息')).toBe('success|标题|消息');
  });
});
