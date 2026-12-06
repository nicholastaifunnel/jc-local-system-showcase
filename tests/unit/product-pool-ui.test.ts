import { describe, expect, it } from 'vitest';
import {
  canSaveShortName,
  isShortNameDirty,
  parseShortNameSaveResponse,
  PRODUCT_POOL_IMAGE_SIZE_PX,
  validateShortNameForSave,
} from '@/lib/product-pool-ui';

describe('product-pool-ui', () => {
  it('uses 96px product image size', () => {
    expect(PRODUCT_POOL_IMAGE_SIZE_PX).toBe(96);
  });

  it('detects dirty short name drafts', () => {
    expect(isShortNameDirty('原名', '原名')).toBe(false);
    expect(isShortNameDirty('原名', '新名')).toBe(true);
    expect(isShortNameDirty(' 原名 ', '原名')).toBe(false);
  });

  it('blocks empty short name saves', () => {
    expect(validateShortNameForSave('')).toBe('直播短名不能为空');
    expect(validateShortNameForSave('   ')).toBe('直播短名不能为空');
    expect(validateShortNameForSave('有效短名')).toBeNull();
  });

  it('enables save only when dirty', () => {
    expect(canSaveShortName('原名', '原名', false)).toBe(false);
    expect(canSaveShortName('原名', '新名', false)).toBe(true);
    expect(canSaveShortName('原名', '新名', true)).toBe(false);
    expect(canSaveShortName('原名', '', false)).toBe(true);
  });

  it('parses successful short name save responses', () => {
    const result = parseShortNameSaveResponse(
      { ok: true, data: { shortName: '新短名' } },
      '草稿',
    );
    expect(result).toEqual({ ok: true, shortName: '新短名' });
  });

  it('parses failed short name save responses with Chinese errors', () => {
    expect(parseShortNameSaveResponse({ ok: false, error: '保存失败' }, 'x')).toEqual({
      ok: false,
      error: '保存失败',
    });
    expect(parseShortNameSaveResponse({ ok: true, data: { error: '商品不存在' } }, 'x')).toEqual({
      ok: false,
      error: '商品不存在',
    });
  });
});
