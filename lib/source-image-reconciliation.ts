import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type Database from 'better-sqlite3';
import { IMAGE_DIR, SOURCE_IMAGE_DIR, relativeDataPath, resolveDataPath } from './paths';

const IMAGE_EXT_PRIORITY = ['jpg', 'jpeg', 'png', 'webp'] as const;
const NUMERIC_BASENAME_RE = /^\d+$/;
const MANIFEST_VERSION = 1;

export type ReconciliationMode = 'import' | 'repair';
export type ImageMappingReason = 'manifest_exact' | 'numeric_exact' | 'single_product_unique_image';

export interface SourceImageInput {
  filename: string;
  buffer?: Buffer;
  absolutePath?: string;
  storedPath?: string;
  sha256?: string;
  size?: number;
  productSequence?: number | null;
}

export interface SourceImageAsset extends SourceImageInput {
  sha256: string;
  size: number;
  safeFilename: string;
  extension: string;
  productSequence: number | null;
}

export interface PlannedSourceImage extends SourceImageAsset {
  mappingReason: ImageMappingReason;
}

export interface ImageMappingPlan {
  mapped: Map<number, PlannedSourceImage>;
  numericMapped: number;
  manifestMapped: number;
  singleNonNumericMapped: number;
  missingCount: number;
  unmappedNonNumeric: SourceImageAsset[];
  multiCandidateCount: number;
  warnings: string[];
}

export interface SourceImageLocation {
  source: 'manifest' | 'verified_source_folder' | 'unavailable';
  assets: SourceImageAsset[];
  sourceFolder?: string;
  warnings: string[];
}

export interface ImageBindingPlan {
  productId: number | null;
  productSequence: number;
  sourceFilename: string;
  sourceHash: string;
  existingStoragePath: string | null;
  targetStoragePath: string;
  mappingReason: ImageMappingReason;
  willCreateProductImage: boolean;
  willSetPrimary: boolean;
}

export type ImageReconciliationStatus =
  | 'complete'
  | 'image_repairable'
  | 'image_review_required'
  | 'source_assets_unavailable'
  | 'broken_image_relation';

export interface ImageReconciliationResult {
  sourceImageCount: number;
  existingProductImageCount: number;
  safeBindingCount: number;
  alreadyBoundCount: number;
  ambiguousImageCount: number;
  missingSourceImageCount: number;
  brokenImageRelationCount: number;
  createdProductImageCount: number;
  reusedStorageObjectCount: number;
  createdStorageObjectCount: number;
  source: SourceImageLocation['source'];
  status: ImageReconciliationStatus;
  bindings: ImageBindingPlan[];
  warnings: string[];
}

interface SourceManifest {
  version: number;
  documentId: number;
  pdfSha256: string;
  sourceSubfolder: string;
  assets: Array<{
    filename: string;
    storedPath: string;
    sha256: string;
    size: number;
    productSequence: number | null;
  }>;
}

export function safeUploadBasename(filename: string, fallback = 'upload.bin'): string {
  const normalized = filename.replace(/\\/g, '/');
  const base = path.basename(normalized);
  if (!base || base === '.' || base === '..') return fallback;
  return base;
}

export function sha256(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function sha256File(filePath: string): string {
  return sha256(fs.readFileSync(/* turbopackIgnore: true */ filePath));
}

function supportedExtension(filename: string): string | null {
  const ext = path.extname(safeUploadBasename(filename)).slice(1).toLowerCase();
  return IMAGE_EXT_PRIORITY.includes(ext as (typeof IMAGE_EXT_PRIORITY)[number]) ? ext : null;
}

function readAssetBuffer(asset: SourceImageInput): Buffer {
  if (asset.buffer) return asset.buffer;
  if (asset.storedPath) return fs.readFileSync(resolveDataPath(asset.storedPath));
  if (asset.absolutePath) return fs.readFileSync(/* turbopackIgnore: true */ asset.absolutePath);
  throw new Error(`图片 ${safeUploadBasename(asset.filename)} 没有可读取的来源`);
}

function normalizeAsset(input: SourceImageInput): SourceImageAsset | null {
  const extension = supportedExtension(input.filename);
  if (!extension) return null;
  const buffer = input.buffer ?? (input.absolutePath || input.storedPath ? readAssetBuffer(input) : undefined);
  const size = input.size ?? buffer?.length ?? 0;
  if (size <= 0) return null;
  const hash = input.sha256 ?? (buffer ? sha256(buffer) : '');
  if (!/^[a-f0-9]{64}$/i.test(hash)) return null;
  return {
    ...input,
    sha256: hash.toLowerCase(),
    size,
    safeFilename: safeUploadBasename(input.filename, `image.${extension}`),
    extension,
    productSequence:
      Number.isInteger(input.productSequence) && Number(input.productSequence) > 0
        ? Number(input.productSequence)
        : null,
  };
}

function normalizeAssets(inputs: SourceImageInput[]): SourceImageAsset[] {
  const assets: SourceImageAsset[] = [];
  for (const input of inputs) {
    try {
      const asset = normalizeAsset(input);
      if (asset) assets.push(asset);
    } catch {
      // An unreadable individual file is unavailable and is not a safe candidate.
    }
  }
  return assets;
}

function extensionPriority(asset: SourceImageAsset): number {
  return IMAGE_EXT_PRIORITY.indexOf(asset.extension as (typeof IMAGE_EXT_PRIORITY)[number]);
}

function chooseDuplicate(
  sequence: number,
  existing: SourceImageAsset,
  candidate: SourceImageAsset,
  warnings: string[],
): SourceImageAsset {
  if (extensionPriority(candidate) < extensionPriority(existing)) {
    warnings.push(`图片 ${sequence} 有多个扩展名，使用 ${candidate.extension}`);
    return candidate;
  }
  warnings.push(`图片 ${sequence} 有多个扩展名，保留 ${existing.extension}`);
  return existing;
}

export function planSourceImageMapping(
  sourceAssets: SourceImageInput[],
  productSequences: number[],
): ImageMappingPlan {
  const warnings: string[] = [];
  const uniqueSequences = [...new Set(productSequences.filter((value) => Number.isInteger(value) && value > 0))];
  const validSequences = new Set(uniqueSequences);
  const assets = normalizeAssets(sourceAssets);
  const manifestBySequence = new Map<number, SourceImageAsset>();
  const numericBySequence = new Map<number, SourceImageAsset>();
  const nonNumeric: SourceImageAsset[] = [];

  for (const asset of assets) {
    if (asset.productSequence != null && validSequences.has(asset.productSequence)) {
      const existing = manifestBySequence.get(asset.productSequence);
      manifestBySequence.set(
        asset.productSequence,
        existing ? chooseDuplicate(asset.productSequence, existing, asset, warnings) : asset,
      );
      continue;
    }

    const base = path.basename(asset.safeFilename, path.extname(asset.safeFilename));
    if (NUMERIC_BASENAME_RE.test(base)) {
      const sequence = Number.parseInt(base, 10);
      if (!validSequences.has(sequence)) {
        // A failed PDF can stage assets before any product sequences are known.
        // Once rows are known, report surplus numeric images without guessing a binding.
        if (validSequences.size > 0) {
          warnings.push(`数字图片 ${asset.safeFilename} 没有对应商品序号 ${sequence}，未绑定，请人工检查`);
        }
        continue;
      }
      const existing = numericBySequence.get(sequence);
      numericBySequence.set(sequence, existing ? chooseDuplicate(sequence, existing, asset, warnings) : asset);
    } else {
      nonNumeric.push(asset);
    }
  }

  const mapped = new Map<number, PlannedSourceImage>();
  let manifestMapped = 0;
  let numericMapped = 0;
  for (const sequence of uniqueSequences) {
    const manifestAsset = manifestBySequence.get(sequence);
    if (manifestAsset) {
      mapped.set(sequence, { ...manifestAsset, mappingReason: 'manifest_exact' });
      manifestMapped += 1;
      continue;
    }
    const numericAsset = numericBySequence.get(sequence);
    if (numericAsset) {
      mapped.set(sequence, { ...numericAsset, mappingReason: 'numeric_exact' });
      numericMapped += 1;
    }
  }

  const unmappedNonNumeric: SourceImageAsset[] = [];
  let singleNonNumericMapped = 0;
  let multiCandidateCount = 0;
  if (uniqueSequences.length === 1 && !mapped.has(uniqueSequences[0])) {
    if (nonNumeric.length === 1) {
      mapped.set(uniqueSequences[0], { ...nonNumeric[0], mappingReason: 'single_product_unique_image' });
      singleNonNumericMapped = 1;
    } else if (nonNumeric.length > 1) {
      multiCandidateCount = nonNumeric.length;
      warnings.push('多张候选图片，需要人工选择');
      unmappedNonNumeric.push(...nonNumeric);
    }
  } else if (nonNumeric.length > 0) {
    warnings.push(`发现 ${nonNumeric.length} 张非数字图片，无法安全匹配 ${Math.max(0, uniqueSequences.length - mapped.size)} 个商品`);
    unmappedNonNumeric.push(...nonNumeric);
  }

  return {
    mapped,
    numericMapped,
    manifestMapped,
    singleNonNumericMapped,
    missingCount: Math.max(0, uniqueSequences.length - mapped.size),
    unmappedNonNumeric,
    multiCandidateCount,
    warnings,
  };
}

export function planImageMapping(
  images: Array<{ filename: string; buffer: Buffer }>,
  productCount: number,
): ImageMappingPlan {
  return planSourceImageMapping(
    images,
    Array.from({ length: Math.max(0, productCount) }, (_, index) => index + 1),
  );
}

function manifestPath(documentId: number): string {
  return path.join(/* turbopackIgnore: true */ SOURCE_IMAGE_DIR, String(documentId), 'manifest.json');
}

function atomicWrite(targetPath: string, buffer: Buffer): void {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tempPath = `${targetPath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tempPath, buffer);
    if (fs.statSync(tempPath).size !== buffer.length || sha256File(tempPath) !== sha256(buffer)) {
      throw new Error(`临时文件校验失败：${path.basename(targetPath)}`);
    }
    fs.renameSync(tempPath, targetPath);
  } finally {
    if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
  }
}

export function stageSourceImageAssets(input: {
  documentId: number;
  pdfSha256: string;
  sourceSubfolder: string;
  sourceAssets: SourceImageInput[];
  productSequences: number[];
}): { assets: SourceImageAsset[]; rollback: () => void; commit: () => void } {
  const existingAssets = loadManifestAssets(input.documentId, input.pdfSha256);
  const normalizedByIdentity = new Map<string, SourceImageAsset>();
  for (const asset of [...existingAssets, ...normalizeAssets(input.sourceAssets)]) {
    normalizedByIdentity.set(`${asset.sha256}\0${asset.safeFilename}`, asset);
  }
  const normalized = [...normalizedByIdentity.values()];
  const mapping = planSourceImageMapping(normalized, input.productSequences);
  const sequenceByIdentity = new Map<string, number>();
  for (const [sequence, asset] of mapping.mapped) {
    sequenceByIdentity.set(`${asset.sha256}\0${asset.safeFilename}`, sequence);
  }

  const dir = path.join(/* turbopackIgnore: true */ SOURCE_IMAGE_DIR, String(input.documentId));
  const targetManifest = manifestPath(input.documentId);
  const previousManifest = fs.existsSync(targetManifest) ? fs.readFileSync(targetManifest) : null;
  const createdFiles: string[] = [];
  const stagedAssets: SourceImageAsset[] = [];

  try {
    for (const asset of normalized) {
      const target = path.join(/* turbopackIgnore: true */ dir, `${asset.sha256}.${asset.extension}`);
      if (!fs.existsSync(target)) {
        const buffer = readAssetBuffer(asset);
        atomicWrite(target, buffer);
        createdFiles.push(target);
      } else if (fs.statSync(target).size !== asset.size || sha256File(target) !== asset.sha256) {
        throw new Error(`原始图片资产校验失败：${asset.safeFilename}`);
      }
      stagedAssets.push({
        ...asset,
        buffer: undefined,
        absolutePath: undefined,
        storedPath: relativeDataPath(target),
        productSequence:
          asset.productSequence ?? sequenceByIdentity.get(`${asset.sha256}\0${asset.safeFilename}`) ?? null,
      });
    }

    const manifest: SourceManifest = {
      version: MANIFEST_VERSION,
      documentId: input.documentId,
      pdfSha256: input.pdfSha256,
      sourceSubfolder: input.sourceSubfolder,
      assets: stagedAssets.map((asset) => ({
        filename: asset.safeFilename,
        storedPath: asset.storedPath!,
        sha256: asset.sha256,
        size: asset.size,
        productSequence: asset.productSequence,
      })),
    };
    atomicWrite(targetManifest, Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8'));
  } catch (error) {
    for (const filePath of createdFiles.reverse()) {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    }
    if (previousManifest) atomicWrite(targetManifest, previousManifest);
    else if (fs.existsSync(targetManifest)) fs.unlinkSync(targetManifest);
    throw error;
  }

  let finished = false;
  return {
    assets: stagedAssets,
    commit: () => {
      finished = true;
    },
    rollback: () => {
      if (finished) return;
      if (previousManifest) atomicWrite(targetManifest, previousManifest);
      else if (fs.existsSync(targetManifest)) fs.unlinkSync(targetManifest);
      for (const filePath of createdFiles.reverse()) {
        if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      }
    },
  };
}

function loadManifestAssets(documentId: number, pdfSha256: string): SourceImageAsset[] {
  const filePath = manifestPath(documentId);
  if (!fs.existsSync(filePath)) return [];
  const manifest = JSON.parse(fs.readFileSync(filePath, 'utf8')) as SourceManifest;
  if (manifest.version !== MANIFEST_VERSION || manifest.documentId !== documentId || manifest.pdfSha256 !== pdfSha256) {
    return [];
  }
  const assets: SourceImageAsset[] = [];
  for (const item of manifest.assets) {
    try {
      const abs = resolveDataPath(item.storedPath);
      if (!fs.existsSync(abs) || fs.statSync(abs).size !== item.size || sha256File(abs) !== item.sha256) continue;
      const asset = normalizeAsset({
        filename: item.filename,
        storedPath: item.storedPath,
        sha256: item.sha256,
        size: item.size,
        productSequence: item.productSequence,
      });
      if (asset) assets.push(asset);
    } catch {
      // A corrupt entry is excluded; callers report unavailable/missing assets.
    }
  }
  return assets;
}

function configuredSourceRoots(): string[] {
  const configured = process.env.JC_LOCAL_SOURCE_ROOTS?.split(path.delimiter).map((root) => root.trim()).filter(Boolean);
  const roots = configured?.length
    ? configured
    : [`${os.homedir()}${path.sep}Desktop${path.sep}JC SYSTEM 订单`];
  return [...new Set(roots)].filter(
    (root) => fs.existsSync(/* turbopackIgnore: true */ root),
  );
}

function findNamedFolders(root: string, folderName: string, maxDepth = 8): string[] {
  const found: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > maxDepth) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(/* turbopackIgnore: true */ dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const full = path.join(/* turbopackIgnore: true */ dir, entry.name);
      if (entry.name === folderName) found.push(full);
      else walk(full, depth + 1);
    }
  };
  walk(root, 0);
  return found;
}

function folderMatchesPdfHash(folder: string, pdfSha256: string): boolean {
  let files: fs.Dirent[];
  try {
    files = fs.readdirSync(/* turbopackIgnore: true */ folder, { withFileTypes: true });
  } catch {
    return false;
  }
  return files.some((entry) => {
    if (!entry.isFile() || path.extname(entry.name).toLowerCase() !== '.pdf') return false;
    try {
      return sha256File(path.join(/* turbopackIgnore: true */ folder, entry.name)) === pdfSha256;
    } catch {
      return false;
    }
  });
}

export function locateSourceImageAssets(input: {
  documentId: number;
  folderName: string;
  pdfSha256: string;
  sourceRoots?: string[];
}): SourceImageLocation {
  const manifestAssets = loadManifestAssets(input.documentId, input.pdfSha256);
  if (manifestAssets.length > 0) {
    return { source: 'manifest', assets: manifestAssets, warnings: [] };
  }

  const matches: string[] = [];
  for (const root of input.sourceRoots ?? configuredSourceRoots()) {
    for (const folder of findNamedFolders(root, input.folderName)) {
      if (folderMatchesPdfHash(folder, input.pdfSha256)) matches.push(folder);
    }
  }
  if (matches.length !== 1) {
    return {
      source: 'unavailable',
      assets: [],
      warnings: [
        matches.length > 1
          ? '找到多个 PDF 哈希一致的原始文件夹，禁止自动选择'
          : '无法定位已持久化原图或 PDF 哈希一致的原始文件夹',
      ],
    };
  }

  const sourceFolder = matches[0];
  const assets = normalizeAssets(
    fs.readdirSync(/* turbopackIgnore: true */ sourceFolder, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => ({
        filename: entry.name,
        absolutePath: path.join(/* turbopackIgnore: true */ sourceFolder, entry.name),
      })),
  );
  return {
    source: 'verified_source_folder',
    assets,
    sourceFolder,
    warnings: assets.length > 0 ? [] : ['原始文件夹中没有支持的商品图片'],
  };
}

function activeProducts(db: Database.Database, documentId: number) {
  const rows = db
    .prepare(
      `SELECT id, pdf_item_index, source_type
       FROM products
       WHERE document_id = ? AND active = 1 AND pdf_item_index > 0
         AND source_type NOT IN ('bundle', 'split_parent')
       ORDER BY pdf_item_index, id`,
    )
    .all(documentId) as Array<{ id: number; pdf_item_index: number; source_type: string }>;
  const ambiguous = new Set<number>();
  for (const sequence of new Set(rows.map((row) => row.pdf_item_index))) {
    const same = rows.filter((row) => row.pdf_item_index === sequence);
    if (same.length > 1 && !same.every((row) => row.source_type === 'split_child')) ambiguous.add(sequence);
  }
  return { rows: rows.filter((row) => !ambiguous.has(row.pdf_item_index)), ambiguous };
}

function existingStoragePath(db: Database.Database, asset: SourceImageAsset): string | null {
  const rows = db
    .prepare(`SELECT stored_path FROM product_images WHERE sha256 = ? ORDER BY id`)
    .all(asset.sha256) as Array<{ stored_path: string }>;
  for (const row of rows) {
    try {
      const abs = resolveDataPath(row.stored_path);
      if (fs.existsSync(abs) && sha256File(abs) === asset.sha256) return row.stored_path;
    } catch {
      // Continue looking for a valid object with the same content hash.
    }
  }
  const contentAddressedPath = targetStoragePath(asset);
  try {
    const abs = resolveDataPath(contentAddressedPath);
    if (fs.existsSync(abs) && sha256File(abs) === asset.sha256) return contentAddressedPath;
  } catch {
    // A mismatched content-addressed path is handled as a write conflict later.
  }
  return null;
}

function targetStoragePath(asset: SourceImageAsset): string {
  return relativeDataPath(
    path.join(
      /* turbopackIgnore: true */ IMAGE_DIR,
      `${asset.sha256}.${asset.extension === 'jpeg' ? 'jpg' : asset.extension}`,
    ),
  );
}

function writeStorageObject(asset: SourceImageAsset, storedPath: string): { abs: string; created: boolean } {
  const abs = resolveDataPath(storedPath);
  if (fs.existsSync(abs)) {
    if (sha256File(abs) !== asset.sha256) throw new Error(`目标图片 hash 冲突：${asset.safeFilename}`);
    return { abs, created: false };
  }
  atomicWrite(abs, readAssetBuffer(asset));
  if (sha256File(abs) !== asset.sha256 || fs.statSync(abs).size !== asset.size) {
    if (fs.existsSync(abs)) fs.unlinkSync(abs);
    throw new Error(`图片 storage 校验失败：${asset.safeFilename}`);
  }
  return { abs, created: true };
}

export function reconcileSourceDocumentImages(input: {
  sourceDocumentId: number;
  sourceAssets: SourceImageInput[];
  source: SourceImageLocation['source'];
  mode: ReconciliationMode;
  dryRun: boolean;
  db: Database.Database;
  createdFiles?: string[];
  expectedProductSequences?: number[];
}): ImageReconciliationResult {
  void input.mode;
  const { rows: products, ambiguous: ambiguousSequences } = activeProducts(input.db, input.sourceDocumentId);
  const expectedSequences = [
    ...new Set([
      ...products.map((product) => product.pdf_item_index),
      ...(input.expectedProductSequences ?? []),
    ]),
  ];
  const mapping = planSourceImageMapping(input.sourceAssets, expectedSequences);
  const assets = normalizeAssets(input.sourceAssets);
  const warnings = [...mapping.warnings];
  if (ambiguousSequences.size > 0) {
    warnings.push(`商品序号 ${[...ambiguousSequences].join(',')} 存在多个非拆分有效副本，禁止自动绑图`);
  }

  let existingProductImageCount = 0;
  let alreadyBoundCount = 0;
  let brokenImageRelationCount = 0;
  const bindings: ImageBindingPlan[] = [];
  const assetByHash = new Map(assets.map((asset) => [asset.sha256, asset]));

  for (const product of products) {
    const existing = input.db
      .prepare(
        `SELECT id, stored_path FROM product_images
         WHERE product_id = ? AND active = 1 AND status = 'active' ORDER BY id LIMIT 1`,
      )
      .get(product.id) as { id: number; stored_path: string } | undefined;
    if (existing) {
      existingProductImageCount += 1;
      try {
        if (fs.existsSync(resolveDataPath(existing.stored_path))) alreadyBoundCount += 1;
        else brokenImageRelationCount += 1;
      } catch {
        brokenImageRelationCount += 1;
      }
      continue;
    }

    const mapped = mapping.mapped.get(product.pdf_item_index);
    if (!mapped) continue;
    const reuse = existingStoragePath(input.db, mapped);
    bindings.push({
      productId: product.id,
      productSequence: product.pdf_item_index,
      sourceFilename: mapped.safeFilename,
      sourceHash: mapped.sha256,
      existingStoragePath: reuse,
      targetStoragePath: reuse ?? targetStoragePath(mapped),
      mappingReason: mapped.mappingReason,
      willCreateProductImage: true,
      willSetPrimary: true,
    });
  }

  const representedSequences = new Set([
    ...products.map((product) => product.pdf_item_index),
    ...ambiguousSequences,
  ]);
  for (const sequence of expectedSequences) {
    if (representedSequences.has(sequence)) continue;
    const mapped = mapping.mapped.get(sequence);
    if (!mapped) continue;
    const reuse = existingStoragePath(input.db, mapped);
    bindings.push({
      productId: null,
      productSequence: sequence,
      sourceFilename: mapped.safeFilename,
      sourceHash: mapped.sha256,
      existingStoragePath: reuse,
      targetStoragePath: reuse ?? targetStoragePath(mapped),
      mappingReason: mapped.mappingReason,
      willCreateProductImage: true,
      willSetPrimary: true,
    });
  }

  let createdProductImageCount = 0;
  let reusedStorageObjectCount = 0;
  let createdStorageObjectCount = 0;
  const newlyCreatedFiles: string[] = [];
  if (!input.dryRun && bindings.length > 0) {
    try {
      for (const binding of bindings) {
        if (binding.existingStoragePath) {
          reusedStorageObjectCount += 1;
          continue;
        }
        const asset = assetByHash.get(binding.sourceHash);
        if (!asset) throw new Error(`缺少图片来源：${binding.sourceFilename}`);
        const stored = writeStorageObject(asset, binding.targetStoragePath);
        if (stored.created && !newlyCreatedFiles.includes(stored.abs)) {
          newlyCreatedFiles.push(stored.abs);
          createdStorageObjectCount += 1;
        } else if (!stored.created) {
          reusedStorageObjectCount += 1;
        }
      }

      input.db.transaction(() => {
        for (const binding of bindings) {
          if (binding.productId == null) {
            throw new Error(`商品序号 ${binding.productSequence} 尚未建立，必须重新生成图片计划`);
          }
          const nowHasImage = input.db
            .prepare(`SELECT 1 FROM product_images WHERE product_id = ? AND active = 1 AND status = 'active' LIMIT 1`)
            .get(binding.productId);
          if (nowHasImage) continue;
          input.db
            .prepare(
              `INSERT INTO product_images (product_id, stored_path, original_filename, sha256, status)
               VALUES (?, ?, ?, ?, 'active')`,
            )
            .run(binding.productId, binding.targetStoragePath, binding.sourceFilename, binding.sourceHash);
          createdProductImageCount += 1;
        }
      })();
      input.createdFiles?.push(...newlyCreatedFiles);
    } catch (error) {
      for (const filePath of newlyCreatedFiles.reverse()) {
        if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      }
      throw error;
    }
  }

  const missingSourceImageCount = products.filter(
    (product) =>
      !mapping.mapped.has(product.pdf_item_index) &&
      !input.db
        .prepare(`SELECT 1 FROM product_images WHERE product_id = ? AND active = 1 AND status = 'active' LIMIT 1`)
        .get(product.id),
  ).length + expectedSequences.filter((sequence) => !representedSequences.has(sequence) && !mapping.mapped.has(sequence)).length;
  const ambiguousImageCount = mapping.unmappedNonNumeric.length + ambiguousSequences.size;
  let status: ImageReconciliationStatus = 'complete';
  if (brokenImageRelationCount > 0) status = 'broken_image_relation';
  else if (bindings.length > 0) status = 'image_repairable';
  else if (ambiguousImageCount > 0) status = 'image_review_required';
  else if (input.source === 'unavailable' && products.length > existingProductImageCount) status = 'source_assets_unavailable';

  return {
    sourceImageCount: assets.length,
    existingProductImageCount,
    safeBindingCount: bindings.length,
    alreadyBoundCount,
    ambiguousImageCount,
    missingSourceImageCount,
    brokenImageRelationCount,
    createdProductImageCount,
    reusedStorageObjectCount,
    createdStorageObjectCount,
    source: input.source,
    status,
    bindings,
    warnings,
  };
}

export function removeCreatedFiles(paths: string[]): void {
  for (const filePath of [...new Set(paths)].reverse()) {
    try {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch {
      // Best effort after the database transaction has already rolled back.
    }
  }
}

export function productImageStorageIsShared(
  db: Database.Database,
  storedPath: string,
  excludingImageId?: number,
): boolean {
  const row = db
    .prepare(
      `SELECT 1 FROM product_images
       WHERE stored_path = ? AND active = 1 AND status = 'active' AND (? IS NULL OR id != ?) LIMIT 1`,
    )
    .get(storedPath, excludingImageId ?? null, excludingImageId ?? null);
  return !!row;
}
