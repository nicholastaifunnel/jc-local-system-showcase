export type NormalizedStatus =
  | 'WAITING_PAYMENT'
  | 'WAITING_SHIPMENT'
  | 'PARTIALLY_SHIPPED'
  | 'READY_TO_COLLECT'
  | 'COMPLETED'
  | 'WAITING_REVIEW'
  | 'CLOSED'
  | 'REFUND_REVIEW'
  | 'REFUND_COMPLETED'
  | 'UNKNOWN';

export type CollectionStatus =
  | 'DISCOVERED'
  | 'SCANNED'
  | 'COLLECTING'
  | 'COLLECTED_COMPLETE'
  | 'FAILED'
  | 'REVIEW_REQUIRED'
  | 'MANUALLY_IGNORED';

export interface ProductLine {
  lineIndex: number;
  productTitle: string;
  specification: string;
  quantity: string;
  unitPrice: string;
  productStatus: string;
  snapshotUrl: string;
  imageStatus: 'PENDING' | 'COMPLETE' | 'FAILED' | 'REVIEW_REQUIRED';
  finalImageFilename: string | null;
  imageSha256?: string;
  imageWidth?: number;
  imageHeight?: number;
}

export interface OrderSummary {
  orderNumber: string;
  orderTime: string;
  rawStatus: string;
  normalizedStatus: NormalizedStatus;
  detailUrl: string;
  sourcePage?: number;
  sourceCardIndex?: number;
}

export interface CollectionQueueEntry extends OrderSummary {
  queuePosition: number;
}

export interface OrderDetail extends OrderSummary {
  sellerName: string;
  freight: string;
  amountPayable: string;
  printUrl: string;
  productLines: ProductLine[];
}

export interface OrderManifest {
  schemaVersion: 1;
  orderNumber: string;
  orderTime: string;
  rawStatus: string;
  normalizedStatus: NormalizedStatus;
  sellerName: string;
  orderFingerprint: string;
  collectionRevision: number;
  collectedAt: string | null;
  lastCheckedAt: string;
  productLineCount: number;
  pdfFilename: string | null;
  pdfSha256: string | null;
  pdfPageCount: number | null;
  collectionStatus: CollectionStatus;
  errorCodes: string[];
  productLines: ProductLine[];
  systemOrderNumber?: number;
  systemOrderFolder?: string;
}

export interface RunSummary {
  recentOrders: number;
  bufferOrdersReadNotPersisted: number;
  historicalTracked: number;
  eligibleOrders: number;
  waitingPayment: number;
  waitingShipment: number;
  closed: number;
  refundReview: number;
  unknown: number;
  collectedComplete: number;
  alreadyComplete: number;
  reviewRequired: number;
  failed: number;
  skipped: number;
}
