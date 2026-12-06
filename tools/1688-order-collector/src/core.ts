import crypto from 'node:crypto';
import path from 'node:path';
import type { NormalizedStatus, OrderDetail, OrderSummary, ProductLine } from './types.js';

const ACTION_WORDS = /^(付款|批量付款|关闭订单|确认收货|退款|申请售后|再次购买|合约复购|删除订单|联系卖家|打印)$/;

export const TRACKED_STATUSES: ReadonlySet<NormalizedStatus> = new Set([
  'WAITING_PAYMENT',
  'WAITING_SHIPMENT',
  'PARTIALLY_SHIPPED',
  'REFUND_REVIEW',
  'UNKNOWN'
]);
export const ELIGIBLE_STATUSES: ReadonlySet<NormalizedStatus> = new Set([
  'READY_TO_COLLECT',
  'COMPLETED',
  'WAITING_REVIEW'
]);

export function normalizeStatus(raw: string): NormalizedStatus {
  const text = raw.replace(/\s+/g, '');
  if (!text || ACTION_WORDS.test(text)) return 'UNKNOWN';
  if (/部分.*(发货|包裹)|部分发货/.test(text)) return 'PARTIALLY_SHIPPED';
  if (/退款成功|退款完成|售后完成/.test(text)) return 'REFUND_COMPLETED';
  if (/退款中|售后处理中|退款\/售后|部分退款|退款检查/.test(text)) return 'REFUND_REVIEW';
  if (/待付款|等待买家付款/.test(text)) return 'WAITING_PAYMENT';
  if (/待发货|等待卖家发货/.test(text)) return 'WAITING_SHIPMENT';
  if (/待收货|已发货|等待买家确认收货/.test(text)) return 'READY_TO_COLLECT';
  if (/交易成功|交易完成|已完成/.test(text)) return 'COMPLETED';
  if (/待评价|等待评价/.test(text)) return 'WAITING_REVIEW';
  if (/交易关闭|订单关闭|已关闭/.test(text)) return 'CLOSED';
  return 'UNKNOWN';
}

export function cutoffForLastDays(now: Date, days = 7): Date {
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
}

export function malaysiaTimestamp(date: Date): string {
  const parts = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Kuala_Lumpur',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  }).formatToParts(date);
  const value = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${value.year}-${value.month}-${value.day} ${value.hour}:${value.minute}:${value.second}`;
}

export function parseOrderTime(value: string): Date | null {
  const normalized = value.trim().replace(/[./]/g, '-');
  const match = normalized.match(/^(\d{4})-(\d{1,2})-(\d{1,2})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!match) return null;
  const [, y, m, d, hh, mm, ss = '0'] = match;
  const values = [y, m, d, hh, mm, ss].map(Number);
  if (values.some((part) => !Number.isInteger(part)) ||
      values[1]! < 1 || values[1]! > 12 || values[2]! < 1 || values[2]! > 31 ||
      values[3]! < 0 || values[3]! > 23 || values[4]! < 0 || values[4]! > 59 ||
      values[5]! < 0 || values[5]! > 59) return null;
  const utc = Date.UTC(Number(y), Number(m) - 1, Number(d), Number(hh) - 8, Number(mm), Number(ss));
  const date = new Date(utc);
  if (Number.isNaN(date.getTime())) return null;
  const roundTrip = malaysiaTimestamp(date);
  const expected = `${y}-${String(Number(m)).padStart(2, '0')}-${String(Number(d)).padStart(2, '0')} ` +
    `${String(Number(hh)).padStart(2, '0')}:${String(Number(mm)).padStart(2, '0')}:${String(Number(ss)).padStart(2, '0')}`;
  return roundTrip === expected ? date : null;
}

export function orderTimesDescending(orders: OrderSummary[]): boolean {
  const times = orders.map((order) => parseOrderTime(order.orderTime)?.getTime());
  if (times.some((time) => time == null)) return false;
  return times.every((time, index) => index === 0 || Number(times[index - 1]) >= Number(time));
}

export function shouldReadBufferPage(pageOrders: OrderSummary[], cutoff: Date): boolean {
  const validTimes = pageOrders.map((order) => parseOrderTime(order.orderTime)).filter((time): time is Date => time != null);
  return validTimes.length > 0 && validTimes.every((time) => time < cutoff);
}

export interface OrderSortConflict {
  previous: OrderSummary;
  next: OrderSummary;
}

export function findOrderSortConflict(orders: OrderSummary[]): OrderSortConflict | null {
  const valid = orders
    .map((order) => ({ order, time: parseOrderTime(order.orderTime)?.getTime() }))
    .filter((item): item is { order: OrderSummary; time: number } => item.time != null);
  for (let index = 1; index < valid.length; index += 1) {
    if (valid[index - 1]!.time < valid[index]!.time) {
      return { previous: valid[index - 1]!.order, next: valid[index]!.order };
    }
  }
  return null;
}

export function numericImageFilename(lineIndex: number, extension: string): string {
  if (!Number.isInteger(lineIndex) || lineIndex < 1) throw new Error('INVALID_PRODUCT_ORDINAL');
  const ext = extension.toLowerCase().replace(/^\./, '');
  if (!['jpg', 'jpeg', 'png', 'webp'].includes(ext)) throw new Error('UNSUPPORTED_IMAGE_EXTENSION');
  return `${lineIndex}.${ext}`;
}

export function sha256(value: Buffer | string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function stableProduct(line: ProductLine) {
  return {
    lineIndex: line.lineIndex,
    productTitle: line.productTitle,
    specification: line.specification,
    quantity: line.quantity,
    unitPrice: line.unitPrice,
    productStatus: line.productStatus
  };
}

export function orderFingerprint(order: OrderDetail): string {
  return sha256(JSON.stringify({
    orderNumber: order.orderNumber,
    orderTime: order.orderTime,
    normalizedStatus: order.normalizedStatus,
    productLineCount: order.productLines.length,
    productLines: order.productLines.map(stableProduct)
  }));
}

const ALLOWED_ACTIONS = new Set([
  'ALL_ORDERS_TAB',
  'NEXT_PAGE',
  'ORDER_DETAIL',
  'PRODUCT_SNAPSHOT',
  'PRINT_ORDER_DETAIL',
  'PAGE_BACK',
  'CLOSE_WORK_PAGE'
]);

export function assertAllowedClick(action: string, text: string): void {
  const normalized = text.trim();
  if (!ALLOWED_ACTIONS.has(action)) throw new Error(`DANGEROUS_CLICK_BLOCKED:${action}`);
  if (ACTION_WORDS.test(normalized) && !(action === 'PRINT_ORDER_DETAIL' && normalized === '打印订单详情')) {
    throw new Error(`DANGEROUS_CLICK_BLOCKED:${normalized}`);
  }
  if (action === 'PRINT_ORDER_DETAIL' && normalized !== '打印订单详情') {
    throw new Error('DANGEROUS_CLICK_BLOCKED:PRINT_PAGE_BUTTON');
  }
}

export function validatePrintUrl(rawUrl: string, orderNumber: string, allowedBaseUrl?: string): URL {
  const url = new URL(rawUrl);
  const allowedHosts = new Set(['air.1688.com']);
  if (allowedBaseUrl) allowedHosts.add(new URL(allowedBaseUrl).host);
  if (!allowedHosts.has(url.host)) throw new Error('PRINT_URL_HOST_INVALID');
  if (url.pathname !== '/app/ctf-page/vm-seller-print/buyer-order-print.html') {
    throw new Error('PRINT_URL_PATH_INVALID');
  }
  if (url.searchParams.get('order_id') !== orderNumber) throw new Error('PRINT_URL_ORDER_ID_MISMATCH');
  return url;
}

export function highestSrcsetUrl(srcset: string): string | null {
  const candidates = srcset.split(',').map((part) => {
    const [url, descriptor = '0w'] = part.trim().split(/\s+/);
    const score = Number.parseFloat(descriptor);
    return url ? { url, score: Number.isFinite(score) ? score : 0 } : null;
  }).filter((item): item is { url: string; score: number } => item != null);
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0]?.url ?? null;
}

export function safeOrderDirectoryName(orderNumber: string): string {
  const clean = path.basename(orderNumber).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '').trim();
  if (!/^\d{8,30}$/.test(clean)) throw new Error('INVALID_ORDER_NUMBER');
  return clean;
}

export function isSensitiveManifestKey(key: string): boolean {
  return /cookie|token|password|phone|address|localstorage|indexeddb|二维码/i.test(key);
}
