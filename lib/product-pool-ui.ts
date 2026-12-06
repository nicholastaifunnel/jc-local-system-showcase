export const PRODUCT_POOL_IMAGE_SIZE_PX = 96;

export function isShortNameDirty(saved: string, draft: string): boolean {
  return (saved ?? '').trim() !== (draft ?? '').trim();
}

export function validateShortNameForSave(draft: string): string | null {
  if (!draft.trim()) return '直播短名不能为空';
  return null;
}

export function canSaveShortName(saved: string, draft: string, saving: boolean): boolean {
  if (saving) return false;
  return isShortNameDirty(saved, draft);
}

export type ShortNameSaveResult =
  | { ok: true; shortName: string }
  | { ok: false; error: string };

export function parseShortNameSaveResponse(
  parsed: { ok: boolean; data?: Record<string, unknown> | null; error?: string },
  fallbackDraft: string,
): ShortNameSaveResult {
  if (!parsed.ok || !parsed.data) {
    return { ok: false, error: parsed.error ?? '保存失败' };
  }
  const data = parsed.data;
  if (typeof data.error === 'string' && data.error) {
    return { ok: false, error: data.error };
  }
  const shortName = typeof data.shortName === 'string' ? data.shortName : fallbackDraft;
  return { ok: true, shortName };
}
