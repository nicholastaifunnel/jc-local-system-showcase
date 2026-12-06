import * as XLSX from 'xlsx';

/** Synthetic shipment Excel matching 60984616 layout for tests when real fixture is absent. */
export function buildSyntheticShipmentExcelBuffer(): Buffer {
  const rows: (string | number)[][] = [
    ['', '', '', ''],
    ['集运单号', '60984616', '', ''],
    ['', '', '', ''],
    ['明细列表', '', '', ''],
    ['包裹号', '单号', '物品', '重量'],
    ['P1', '500272683560_1', '星星人便签本', '0.5'],
    ['P2', '0773400000001', '测试商品', '0.3'],
    ['P3', 'YT7629077256503', '另一商品', '0.2'],
  ];
  const ws = XLSX.utils.aoa_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}
