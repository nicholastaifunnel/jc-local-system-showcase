import { jsonError } from '@/lib/api-utils';

export function hotsnetApiError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  const conflict = /活动|仍在|已存在|禁止|SAVED_UNVERIFIED|SUCCESS/.test(message);
  const missing = /找不到/.test(message);
  return jsonError(message, missing ? 404 : conflict ? 409 : 400);
}
