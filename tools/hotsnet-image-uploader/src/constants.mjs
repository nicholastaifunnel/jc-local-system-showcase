export const STATUSES = Object.freeze({
  PENDING: 'PENDING',
  MATCHED: 'MATCHED',
  UPLOADING: 'UPLOADING',
  SUCCESS: 'SUCCESS',
  SAVED_UNVERIFIED: 'SAVED_UNVERIFIED',
  MANUALLY_CONFIRMED_SUCCESS: 'MANUALLY_CONFIRMED_SUCCESS',
  SKIPPED: 'SKIPPED',
  SKIPPED_EXISTING_SUCCESS: 'SKIPPED_EXISTING_SUCCESS',
  FAILED: 'FAILED',
  FAILED_MANUAL: 'FAILED_MANUAL',
});

export const MANUAL_ATTENTION_STATUSES = new Set([
  STATUSES.SAVED_UNVERIFIED,
  STATUSES.FAILED_MANUAL,
]);

export const TERMINAL_NON_RETRY_STATUSES = new Set([
  STATUSES.SUCCESS,
  STATUSES.MANUALLY_CONFIRMED_SUCCESS,
  STATUSES.SKIPPED_EXISTING_SUCCESS,
  STATUSES.SAVED_UNVERIFIED,
  STATUSES.FAILED_MANUAL,
]);

export const KNOWN_STATUSES = new Set(Object.values(STATUSES));
export const SUPPORTED_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp']);
export const MAX_UPLOAD_ITEMS = 10;
export const DEFAULT_PRODUCT_LIST_URL =
  'https://fu-pl.hotsnet.com/backend/Product/productList?type=stock';

export const SELECTORS = Object.freeze({
  searchInput: 'input[name="txtProdName"]',
  productRows: 'tbody tr:has(button[title="编辑"])',
  editButton: 'button[title="编辑"]',
  editProductCode: 'input[name="inventories_item_name[]"]',
  serialNumber: '#serial_no',
  mainImageInput: 'input#pict[type="file"]',
  saveButtonText: '编辑储存',
  successText: '编辑完成',
  expectedConfirmText: '确定编辑',
});

export const MIME_BY_EXTENSION = Object.freeze({
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
});
