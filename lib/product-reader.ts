import fs from 'node:fs';
import path from 'node:path';
import type { Db } from './db';
import { activeProductShapePredicate } from './active-product-shape';
import { composeLiveDisplayName } from './live-display-name';
import { findOriginalImportProductEvidence } from './order-import-completion';
import { getActiveImageRow, mimeFromExt } from './product-image-service';
import { locateSourceImageAssets } from './source-image-reconciliation';
import { DATA_ROOT, IMAGE_DIR, SOURCE_IMAGE_DIR } from './paths';
import { inProductWindow, sourceUploadTime, MUSE_POLICY } from './muse-product-policy.mjs';

type ProductRow = {
  id: number; order_id: number; document_id: number; pdf_item_index: number;
  original_name: string; original_color: string; original_spec: string;
  original_unit_price_rmb: number; original_line_total_rmb: number;
  short_name: string; live_name_suffix: string; selling_price_myr: number | null;
  reference_unit_cost_myr: number | null; source_type: string; parent_product_id: number | null;
  order_no_original: string; manually_named: number;
  order_document_id: number; source_imported_at: string; source_parse_status: string;
};

// completed also includes AI-generated names. Only a matching current manual
// revision is evidence that the user edited this name.
const manualNamePredicate = `EXISTS (
  SELECT 1 FROM lightweight_audit_logs a
  WHERE a.entity_type = 'product' AND a.entity_id = p.id
    AND a.action = 'short_name_manual_edit'
    AND CASE WHEN json_valid(a.detail_json) THEN
      json_extract(a.detail_json, '$.afterShortName') = p.short_name
      AND json_extract(a.detail_json, '$.revisionAfter') = p.short_name_revision
    ELSE 0 END
)`;

const selectProduct = `SELECT p.id, p.order_id, p.document_id, p.pdf_item_index,
  p.original_name, p.original_color, p.original_spec,
  p.original_unit_price_rmb, p.original_line_total_rmb,
  p.short_name, p.live_name_suffix, p.selling_price_myr, p.reference_unit_cost_myr,
  p.source_type, p.parent_product_id, o.order_no_original, o.document_id AS order_document_id,
  sd.imported_at AS source_imported_at, sd.parse_status AS source_parse_status,
  ${manualNamePredicate} AS manually_named
  FROM products p JOIN orders o ON o.id = p.order_id JOIN source_documents sd ON sd.id = p.document_id`;

// No created_at/updated_at fallback: repaired and derived rows retain the original PDF's age.
function eligibleUploadTime(db: Db, row: ProductRow, now: number): string | null {
  if (row.source_parse_status !== 'success' || row.order_document_id !== row.document_id
    || !inProductWindow(row.source_imported_at, now)) return null;
  const source = originalProduct(db, row);
  if (!source || source.document_id !== row.document_id || source.order_document_id !== source.document_id
    || source.source_parse_status !== 'success') return null;
  return new Date(sourceUploadTime(row.source_imported_at)!).toISOString();
}

function originalProduct(db: Db, row: ProductRow): ProductRow | null {
  const evidence = findOriginalImportProductEvidence(db, row.order_id);
  let candidate = row;
  const visited = new Set<number>();
  while (!visited.has(candidate.id) && visited.size < 32) {
    visited.add(candidate.id);
    if (evidence.some((item) => item.productId === candidate.id)) return candidate;
    if (!['split_child', 'split_parent'].includes(candidate.source_type) || !candidate.parent_product_id) break;
    const parent = db.prepare(`${selectProduct} WHERE p.id = ?`).get(candidate.parent_product_id) as ProductRow | undefined;
    if (!parent || parent.order_id !== row.order_id || parent.document_id !== row.document_id
      || parent.pdf_item_index !== row.pdf_item_index) break;
    candidate = parent;
  }
  return null;
}

function isWithin(root: string, file: string): boolean {
  const relative = path.relative(root, file);
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

/** Resolve only an existing, bound raster image within the managed image roots. */
function imageFile(db: Db, productId: number): string | null {
  const image = getActiveImageRow(db, productId);
  if (!image) return null;
  return safeImageFile(image.stored_path);
}

function safeImageFile(storedPath: string): string | null {
  try {
    const candidate = path.resolve(DATA_ROOT, storedPath);
    const real = fs.realpathSync(candidate);
    if (![IMAGE_DIR, SOURCE_IMAGE_DIR].some((root) => isWithin(root, candidate) && isWithin(root, real))) return null;
    if (!['.jpg', '.jpeg', '.png', '.webp'].includes(path.extname(real).toLowerCase())) return null;
    return fs.statSync(real).isFile() ? real : null;
  } catch {
    return null;
  }
}

function originalImageFile(db: Db, source: ProductRow | null): string | null {
  if (!source) return null;
  const document = db.prepare('SELECT sha256 FROM source_documents WHERE id = ?').get(source.document_id) as { sha256: string } | undefined;
  if (!document) return null;
  try {
    // Reuse verified import manifests, with desktop/source-folder discovery disabled.
    const located = locateSourceImageAssets({ documentId: source.document_id, pdfSha256: document.sha256, folderName: '', sourceRoots: [] });
    const matches = located.assets.filter((asset) => asset.productSequence === source.pdf_item_index);
    if (matches.length !== 1 || !matches[0].storedPath) return null;
    return safeImageFile(matches[0].storedPath);
  } catch {
    return null;
  }
}

function toLearningProduct(db: Db, row: ProductRow) {
  const source = originalProduct(db, row);
  const hasImage = imageFile(db, row.id) !== null;
  const hasOriginalImage = originalImageFile(db, source) !== null;
  return {
    productId: row.id,
    sourceType: row.source_type,
    source: {
      originalName: source?.original_name || null,
      originalColor: source?.original_color || null,
      originalSpec: source?.original_spec || null,
      purchasePriceRmb: source?.original_unit_price_rmb ?? null,
      originalLineTotalRmb: source?.original_line_total_rmb ?? null,
      sourceOrder: source?.order_no_original ?? null,
      sourceProductIndex: source?.pdf_item_index ?? null,
      sourceProductId: source?.id ?? null,
      originalImageUrl: hasOriginalImage ? `/api/bot/v1/products/${row.id}/source-image` : null,
    },
    current: {
      shortName: row.short_name.trim() ? row.short_name : null,
      name: row.short_name || row.original_name || null,
      displayLiveName: composeLiveDisplayName(row.short_name || row.original_name, row.live_name_suffix),
      sellingPriceMyr: row.selling_price_myr,
      referenceUnitCostMyr: row.reference_unit_cost_myr,
      manualNameEditVerified: Boolean(row.manually_named),
    },
    image: { available: hasImage, url: hasImage ? `/api/bot/v1/products/${row.id}/image` : null },
    fieldSources: {
      originalName: source ? 'products.original_name' : null,
      originalColor: source ? 'products.original_color' : null,
      originalSpec: source ? 'products.original_spec' : null,
      purchasePriceRmb: source ? 'products.original_unit_price_rmb' : null,
      originalLineTotalRmb: source ? 'products.original_line_total_rmb' : null,
      sourceOrder: source ? 'orders.order_no_original' : null,
      sourceProductIndex: source ? 'products.pdf_item_index' : null,
      name: row.short_name ? 'products.short_name' : 'products.original_name',
      shortName: 'products.short_name (blank means unavailable; no original-name fallback)',
      sellingPriceMyr: 'products.selling_price_myr',
      referenceUnitCostMyr: 'products.reference_unit_cost_myr',
      image: 'product_images: current active binding',
      originalImageUrl: hasOriginalImage ? 'verified source-image manifest: document hash + productSequence + image hash' : null,
      sourceUnavailableReason: source ? null : 'No verified single original import row; manual/bundle/unknown lineage is not an original 1688 product.',
      originalImageUnavailableReason: hasOriginalImage ? null : 'No unique verified persisted source image; current image binding is not substituted.',
    },
  };
}

export type ProductReadPage = { limit: number; offset: number };

export function listReadableProducts(db: Db, page: ProductReadPage, learningOnly = false, museNow?: number) {
  const where = `${activeProductShapePredicate('p')}${learningOnly
    ? ` AND ${manualNamePredicate} AND trim(p.short_name) != '' AND p.selling_price_myr IS NOT NULL`
    : ''}`;
  if (museNow !== undefined) {
    // Filter before counting/pagination; do not leak old-product totals or scan pagination externally.
    const eligible = (db.prepare(`${selectProduct} WHERE ${where} ORDER BY p.id DESC`).all() as ProductRow[])
      .map(row => ({ row, uploaded: eligibleUploadTime(db, row, museNow) })).filter(item => item.uploaded !== null);
    const total = eligible.length;
    const items = eligible.slice(page.offset, page.offset + page.limit).map(({ row, uploaded }) => ({
      ...toLearningProduct(db, row), access: { policy: MUSE_POLICY, sourceUploadedAt: uploaded },
    }));
    return { items, pagination: { ...page, total, hasMore: page.offset + items.length < total } };
  }
  const { total } = db.prepare(`SELECT COUNT(*) AS total FROM products p WHERE ${where}`).get() as { total: number };
  const rows = db.prepare(`${selectProduct} WHERE ${where} ORDER BY p.id DESC LIMIT ? OFFSET ?`)
    .all(page.limit, page.offset) as ProductRow[];
  return {
    items: rows.map((row) => toLearningProduct(db, row)),
    pagination: { ...page, total, hasMore: page.offset + rows.length < total },
  };
}

export function getReadableProduct(db: Db, id: number, museNow?: number) {
  const row = db.prepare(`${selectProduct} WHERE p.id = ? AND ${activeProductShapePredicate('p')}`).get(id) as ProductRow | undefined;
  if (!row) return null;
  if (museNow !== undefined) {
    const uploaded = eligibleUploadTime(db, row, museNow);
    return uploaded ? { ...toLearningProduct(db, row), access: { policy: MUSE_POLICY, sourceUploadedAt: uploaded } } : null;
  }
  return toLearningProduct(db, row);
}

export function readProductImage(db: Db, id: number, original = false, museNow?: number) {
  const row = db.prepare(`${selectProduct} WHERE p.id = ? AND ${activeProductShapePredicate('p')}`).get(id) as ProductRow | undefined;
  if (!row) return null;
  const uploaded = museNow === undefined ? null : eligibleUploadTime(db, row, museNow);
  if (museNow !== undefined && !uploaded) return null;
  const file = original ? originalImageFile(db, originalProduct(db, row)) : imageFile(db, id);
  if (!file) return null;
  return { bytes: new Uint8Array(fs.readFileSync(file)), mime: mimeFromExt(path.extname(file).toLowerCase()), sourceUploadedAt: uploaded };
}
