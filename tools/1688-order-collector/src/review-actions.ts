export interface ReviewActionInput {
  collection_status: string;
  last_error: string | null;
  product_line_count: number;
  image_complete_count: number;
  pdf_status: string;
  manifest_status: string;
  manual_ignored: number;
  complete?: number;
  system_order_number?: number | null;
  handled_status?: string | null;
}

export interface ReviewActionPolicy {
  retryable: boolean;
  retryScope: 'IMAGES_AND_PUBLISH' | 'PDF_AND_PUBLISH' | 'MANIFEST_AND_PUBLISH' | 'PUBLISH_ONLY' | null;
  retryReason: string;
}

export interface ReviewOrderDetailUrlInput {
  baseUrl: string;
  orderNumber: string;
}

export function buildReviewOrderDetailUrl(input: ReviewOrderDetailUrlInput): string {
  if (!/^\d{8,30}$/.test(input.orderNumber)) throw new Error('ORDER_NUMBER_INVALID');
  const base = new URL(input.baseUrl);
  if (base.hostname === '127.0.0.1' || base.hostname === 'localhost') {
    const target = new URL('/order/detail', base);
    target.searchParams.set('order_id', input.orderNumber);
    return target.toString();
  }
  if (!base.hostname.endsWith('.1688.com')) throw new Error('ORDER_DETAIL_HOST_BLOCKED');
  const target = new URL('https://air.1688.com/app/ctf-page/trade-order-detail/index.html');
  target.searchParams.set('orderId', input.orderNumber);
  return target.toString();
}

const SAFE_PDF_RETRY_ERRORS = new Set([
  'PRINT_PAGE_STRUCTURE_UNKNOWN',
  'PDF_PRODUCT_COUNT_MISMATCH'
]);

export function reviewActionPolicy(order: ReviewActionInput): ReviewActionPolicy {
  const error = (order.last_error ?? '').split(':', 1)[0] ?? '';
  const imagesComplete = order.product_line_count > 0 &&
    order.image_complete_count === order.product_line_count;
  if (order.collection_status === 'REVIEW_REQUIRED' &&
      error === 'SNAPSHOT_PAGE_STRUCTURE_UNKNOWN' &&
      order.product_line_count > 0 && order.image_complete_count >= 0 &&
      order.image_complete_count < order.product_line_count &&
      order.pdf_status === 'COMPLETE' && order.manifest_status === 'COMPLETE' &&
      order.manual_ignored === 0 && !order.complete &&
      order.system_order_number == null && !order.handled_status) {
    return {
      retryable: true,
      retryScope: 'IMAGES_AND_PUBLISH',
      retryReason: '需先人工确认真实快照主图。仅恢复此订单；现有图片与 PDF 将逐一校验并复用，再次失败后停止。'
    };
  }
  const reviewable = order.collection_status === 'REVIEW_REQUIRED' &&
    imagesComplete &&
    order.manual_ignored === 0;
  if (
    reviewable &&
    SAFE_PDF_RETRY_ERRORS.has(error) &&
    order.pdf_status !== 'COMPLETE'
  ) {
    return {
      retryable: true,
      retryScope: 'PDF_AND_PUBLISH',
      retryReason: '现有图片将逐张校验并复用；只重试打印页、PDF 与发布。'
    };
  }
  if (
    reviewable &&
    error === 'MANIFEST_FAILED' &&
    order.pdf_status === 'COMPLETE' &&
    order.manifest_status !== 'COMPLETE'
  ) {
    return {
      retryable: true,
      retryScope: 'MANIFEST_AND_PUBLISH',
      retryReason: '现有图片和 PDF 将校验并复用；只重试 Manifest 与发布。'
    };
  }
  if (
    reviewable &&
    error === 'PUBLISH_FAILED' &&
    order.pdf_status === 'COMPLETE' &&
    order.manifest_status === 'COMPLETE'
  ) {
    return {
      retryable: true,
      retryScope: 'PUBLISH_ONLY',
      retryReason: '现有图片、PDF 与 Manifest 将校验并复用；只重新发布系统订单。'
    };
  }
  return {
    retryable: false,
    retryScope: null,
    retryReason: order.manual_ignored
      ? '订单已人工忽略。'
      : '当前状态不允许自动重试；请先检查内部错误码。'
  };
}
