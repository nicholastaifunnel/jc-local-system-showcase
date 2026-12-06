import fs from 'node:fs';
import path from 'node:path';
import { PDFParse } from 'pdf-parse';
import type { Page } from 'playwright';
import type { CollectorPaths } from './config.js';
import type { ProductLine } from './types.js';
import { sha256 } from './core.js';
import { atomicWrite, orderStagingDir } from './storage.js';
import { detailSpecificationCore } from './print-products.js';

export function normalizedPdfMatchText(value: string): string {
  return value.normalize('NFKC')
    // Skia/PDF can expose the simplified 页 glyph as the CJK radical form,
    // which does not have an NFKC decomposition.
    .replace(/⻚/g, '页')
    .replace(/\s+/g, '');
}

export async function renderPdfDirect(page: Page): Promise<Buffer> {
  await page.emulateMedia({ media: 'print' });
  await page.addStyleTag({
    content: `
      @media print {
        button[data-print-button], button.print-button,
        a[data-print-button], .back-to-top { display: none !important; }
        thead { display: table-header-group !important; }
        table tbody tr {
          break-inside: avoid !important;
          page-break-inside: avoid !important;
        }
      }
    `
  });
  await page.evaluate(async () => {
    if ('fonts' in document) await document.fonts.ready;
    const images = Array.from(document.images);
    await Promise.all(images.map((image) => image.complete
      ? Promise.resolve()
      : new Promise<void>((resolve) => {
          image.addEventListener('load', () => resolve(), { once: true });
          image.addEventListener('error', () => resolve(), { once: true });
        })));
  });
  try {
    return await page.pdf({
      format: 'A4',
      printBackground: true,
      preferCSSPageSize: true,
      displayHeaderFooter: false,
      margin: { top: '10mm', right: '8mm', bottom: '10mm', left: '8mm' }
    });
  } catch {
    const session = await page.context().newCDPSession(page);
    const result = await session.send('Page.printToPDF', {
      printBackground: true,
      preferCSSPageSize: true,
      paperWidth: 8.2677,
      paperHeight: 11.6929,
      marginTop: 0.3937,
      marginRight: 0.315,
      marginBottom: 0.3937,
      marginLeft: 0.315
    });
    return Buffer.from(result.data, 'base64');
  }
}

export async function validatePdf(bytes: Buffer, orderNumber: string, products: ProductLine[]): Promise<{
  sha256: string;
  pageCount: number;
  text: string;
}> {
  if (bytes.length < 800 || bytes.subarray(0, 4).toString() !== '%PDF') throw new Error('PDF_EMPTY');
  const parser = new PDFParse({ data: bytes });
  try {
    const result = await parser.getText();
    const text = result.text ?? '';
    if (result.total < 1) throw new Error('PDF_EMPTY');
    if (text.trim().length < 20) throw new Error('PDF_NO_TEXT_LAYER');
    if (!text.includes(orderNumber)) throw new Error('PDF_ORDER_NUMBER_MISMATCH');
    if (/扫码登录|请登录|验证码|滑块验证/.test(text)) throw new Error('PDF_PRINT_PAGE_INVALID');
    const compactText = normalizedPdfMatchText(text);
    const requiredTitles = new Map<string, number>();
    for (const product of products) {
      const title = normalizedPdfMatchText(product.productTitle);
      const specification = normalizedPdfMatchText(detailSpecificationCore(product.specification));
      const quantity = normalizedPdfMatchText(product.quantity);
      requiredTitles.set(title, (requiredTitles.get(title) ?? 0) + 1);
      if (specification && !compactText.includes(specification)) throw new Error('PDF_PRODUCT_COUNT_MISMATCH');
      if (quantity && !compactText.includes(quantity)) throw new Error('PDF_PRODUCT_COUNT_MISMATCH');
    }
    for (const [title, expectedCount] of requiredTitles) {
      let count = 0;
      let cursor = 0;
      while (title && cursor < compactText.length) {
        const found = compactText.indexOf(title, cursor);
        if (found < 0) break;
        count += 1;
        cursor = found + title.length;
      }
      if (count < expectedCount) throw new Error('PDF_PRODUCT_COUNT_MISMATCH');
    }
    return { sha256: sha256(bytes), pageCount: result.total, text };
  } finally {
    await parser.destroy();
  }
}

export function commitPdf(paths: CollectorPaths, orderNumber: string, bytes: Buffer): string {
  const filename = `${orderNumber}.pdf`;
  const dir = orderStagingDir(paths, orderNumber);
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, filename);
  if (fs.existsSync(target)) {
    if (sha256(fs.readFileSync(target)) !== sha256(bytes)) throw new Error('PDF_HASH_CONFLICT');
    return filename;
  }
  atomicWrite(target, bytes, paths.partial);
  return filename;
}
