export interface PdfItem {
  originalName: string;
  shortName: string;
  color: string;
  spec: string;
  quantity: number;
  unitPriceRmb: number;
  lineSubtotalRmb: number;
  allocatedDiscountRmb: number;
  linePayableRmb: number;
  warnings: string[];
}

export interface PdfExtractionResult {
  orderNo: string;
  primaryTrackingNumber: string;
  extraTrackingNumbers: string[];
  orderSubtotalRmb: number;
  orderDiscountRmb: number;
  orderPayableRmb: number;
  orderShippingChargeAmount?: number;
  orderDate: string | null;
  shippedAt: string | null;
  waybillNumbers: string[];
  logisticsNumbers: string[];
  items: PdfItem[];
  orderWarnings: string[];
}
