// Shared, pure policy: never accepts a client-supplied clock or duration.
export const MUSE_POLICY = 'source-upload-720-v3';
export const PRODUCT_WINDOW_MS = 12 * 60 * 60 * 1000;
export const POLICY_REQUEST_HEADER = 'X-JC-Product-Policy';
export function sourceUploadTime(value) {
  if (typeof value !== 'string') return null;
  const canonical = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)
    ? value.replace(' ', 'T') + '.000Z'
    : /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(value)
      ? (value.includes('.') ? value : value.replace('Z', '.000Z')) : null;
  if (!canonical) return null;
  const ms = Date.parse(canonical);
  return Number.isFinite(ms) && new Date(ms).toISOString() === canonical ? ms : null;
}
export function inProductWindow(value, now = Date.now()) {
  const uploaded = sourceUploadTime(value);
  return uploaded !== null && Number.isFinite(now) && uploaded >= now - PRODUCT_WINDOW_MS && uploaded <= now;
}
