import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import sharp, { type Metadata } from 'sharp';
import type { APIRequestContext, APIResponse } from 'playwright';
import type { CollectorPaths } from './config.js';
import { numericImageFilename, safeOrderDirectoryName, sha256 } from './core.js';
import type { ProductLine } from './types.js';

export function ensureCollectorDirs(paths: CollectorPaths): void {
  for (const dir of Object.values(paths)) {
    if (path.extname(dir) === '.db') continue;
    fs.mkdirSync(dir, { recursive: true });
  }
}

export function atomicWrite(target: string, data: Buffer | string, partialRoot?: string): void {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tempDir = partialRoot ?? path.dirname(target);
  fs.mkdirSync(tempDir, { recursive: true });
  const temp = path.join(tempDir, `${path.basename(target)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.part`);
  let fd: number | undefined;
  try {
    fd = fs.openSync(temp, 'wx');
    const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
    fs.writeFileSync(fd, buffer);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    if (fs.statSync(temp).size !== buffer.length) throw new Error('ATOMIC_WRITE_SIZE_MISMATCH');
    fs.renameSync(temp, target);
  } finally {
    if (fd != null) fs.closeSync(fd);
    if (fs.existsSync(temp)) fs.unlinkSync(temp);
  }
}

export async function verifyImage(bytes: Buffer, contentType: string): Promise<{
  extension: 'jpg' | 'jpeg' | 'png' | 'webp';
  width: number;
  height: number;
  sha256: string;
  warning: string | null;
  warnings: string[];
  byteSignature: string;
}> {
  const byteSignature = imageByteSignature(bytes);
  const leading = bytes.subarray(0, 512).toString('utf8').trimStart().toLowerCase();
  const documentBytes = /^(?:<!doctype\s+html|<html|<\?xml|<error|<script|\{|\[)/.test(leading);
  if (documentBytes) {
    if (leading.startsWith('{') || leading.startsWith('[')) throw new Error('IMAGE_JSON_RESPONSE');
    if (leading.startsWith('<?xml') || leading.startsWith('<error')) throw new Error('IMAGE_XML_RESPONSE');
    throw new Error('IMAGE_HTML_RESPONSE');
  }
  let metadata: Metadata;
  try {
    metadata = await sharp(bytes, { failOn: 'error' }).metadata();
  } catch {
    throw new Error('IMAGE_DECODE_FAILED');
  }
  if (!metadata.width || !metadata.height) throw new Error('IMAGE_DIMENSIONS_INVALID');
  const format = metadata.format === 'jpeg' ? 'jpg' : metadata.format;
  if (!format || !['jpg', 'png', 'webp'].includes(format)) throw new Error('IMAGE_FORMAT_UNSUPPORTED');
  const normalizedType = contentType.split(';', 1)[0]!.trim().toLowerCase();
  const expectedType = format === 'jpg' ? 'image/jpeg' : `image/${format}`;
  const warnings: string[] = [];
  if (!normalizedType || normalizedType === 'application/octet-stream' || normalizedType !== expectedType) {
    warnings.push('IMAGE_CONTENT_TYPE_HEADER_MISMATCH_WARNING');
  }
  if (metadata.width < 400 || metadata.height < 400) warnings.push('LOW_RESOLUTION_WARNING');
  return {
    extension: format as 'jpg' | 'png' | 'webp',
    width: metadata.width,
    height: metadata.height,
    sha256: sha256(bytes),
    warning: warnings[0] ?? null,
    warnings,
    byteSignature
  };
}

export function imageByteSignature(bytes: Buffer): string {
  if (['GIF87a', 'GIF89a'].includes(bytes.subarray(0, 6).toString('ascii'))) return 'GIF';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'JPEG';
  if (bytes.length >= 8 &&
      bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return 'PNG';
  }
  if (bytes.length >= 12 &&
      bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
      bytes.subarray(8, 12).toString('ascii') === 'WEBP') {
    return 'WEBP';
  }
  if (bytes.length >= 12 && bytes.subarray(4, 12).toString('ascii').includes('ftypavif')) return 'AVIF';
  return 'UNKNOWN';
}

export interface BrowserSessionImageResponse {
  response: APIResponse;
  bytes: Buffer;
  finalUrl: string;
  redirectCount: number;
  contentType: string;
}

export async function fetchImageWithBrowserSession(input: {
  request: APIRequestContext;
  url: string;
  referer: string;
  timeoutMs: number;
}): Promise<BrowserSessionImageResponse> {
  let currentUrl = input.url;
  let redirectCount = 0;
  for (;;) {
    const response = await input.request.get(currentUrl, {
      headers: {
        Referer: input.referer,
        Accept: 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8'
      },
      failOnStatusCode: false,
      maxRedirects: 0,
      timeout: input.timeoutMs
    });
    if (response.status() >= 300 && response.status() < 400) {
      const location = response.headers().location;
      if (!location || redirectCount >= 5) throw new Error('IMAGE_REDIRECT_INVALID');
      currentUrl = new URL(location, currentUrl).toString();
      redirectCount += 1;
      await response.dispose();
      continue;
    }
    const bytes = await response.body();
    return {
      response,
      bytes,
      finalUrl: response.url(),
      redirectCount,
      contentType: response.headers()['content-type'] ?? ''
    };
  }
}

export function orderStagingDir(paths: CollectorPaths, orderNumber: string): string {
  return path.join(paths.staging, safeOrderDirectoryName(orderNumber));
}

export function existingOrdinalFiles(dir: string, ordinal: number): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((name) => new RegExp(`^${ordinal}\\.(?:jpe?g|png|webp)$`, 'i').test(name));
}

export async function verifyExistingOrdinalImage(
  dir: string,
  ordinal: number
): Promise<{
  filename: string;
  sha256: string;
  width: number;
  height: number;
}> {
  const matches = existingOrdinalFiles(dir, ordinal);
  if (matches.length === 0) throw new Error('IMAGE_ORDINAL_MISSING');
  if (matches.length > 1) throw new Error('IMAGE_ORDINAL_EXTENSION_CONFLICT');
  const filename = matches[0]!;
  const verified = await verifyImage(fs.readFileSync(path.join(dir, filename)), '');
  return {
    filename,
    sha256: verified.sha256,
    width: verified.width,
    height: verified.height
  };
}

export function reorderOrdinalImages(
  dir: string,
  detailProducts: ProductLine[],
  printOrderToDetailIndices: number[]
): ProductLine[] {
  if (printOrderToDetailIndices.length !== detailProducts.length ||
      new Set(printOrderToDetailIndices).size !== detailProducts.length ||
      printOrderToDetailIndices.some((index) => index < 0 || index >= detailProducts.length)) {
    throw new Error('PRODUCT_ORDER_MISMATCH');
  }
  const reordered = printOrderToDetailIndices.map((detailIndex, printIndex) => {
    const source = detailProducts[detailIndex]!;
    if (!source.finalImageFilename) throw new Error('IMAGE_ORDINAL_MISSING');
    const extension = path.extname(source.finalImageFilename).slice(1);
    return {
      ...source,
      lineIndex: printIndex + 1,
      finalImageFilename: numericImageFilename(printIndex + 1, extension)
    };
  });
  const changes = reordered.map((line, printIndex) => ({
    source: path.join(dir, detailProducts[printOrderToDetailIndices[printIndex]!]!.finalImageFilename!),
    target: path.join(dir, line.finalImageFilename!),
    temp: path.join(dir, `.reorder-${process.pid}-${crypto.randomBytes(6).toString('hex')}.part`)
  }));
  if (changes.every(({ source, target }) => source.toLowerCase() === target.toLowerCase())) return reordered;
  if (changes.some(({ source }) => !fs.existsSync(source))) throw new Error('IMAGE_ORDINAL_MISSING');
  const staged: typeof changes = [];
  try {
    for (const change of changes) {
      fs.renameSync(change.source, change.temp);
      staged.push(change);
    }
  } catch (error) {
    for (const change of staged.reverse()) fs.renameSync(change.temp, change.source);
    throw error;
  }
  const published: typeof changes = [];
  try {
    for (const change of changes) {
      fs.renameSync(change.temp, change.target);
      published.push(change);
    }
  } catch (error) {
    for (const change of published) fs.renameSync(change.target, change.temp);
    for (const change of changes) fs.renameSync(change.temp, change.source);
    throw error;
  }
  return reordered;
}

export function commitVerifiedImage(input: {
  paths: CollectorPaths;
  orderNumber: string;
  ordinal: number;
  extension: string;
  bytes: Buffer;
}): string {
  const dir = orderStagingDir(input.paths, input.orderNumber);
  fs.mkdirSync(dir, { recursive: true });
  const filename = numericImageFilename(input.ordinal, input.extension);
  const existing = existingOrdinalFiles(dir, input.ordinal);
  const conflicts = existing.filter((name) => name.toLowerCase() !== filename.toLowerCase());
  if (conflicts.length > 0) throw new Error('IMAGE_ORDINAL_EXTENSION_CONFLICT');
  const target = path.join(dir, filename);
  if (fs.existsSync(target)) {
    if (sha256(fs.readFileSync(target)) !== sha256(input.bytes)) throw new Error('IMAGE_ORDINAL_HASH_CONFLICT');
    return filename;
  }
  atomicWrite(target, input.bytes, input.paths.partial);
  return filename;
}

export function writeManifest(paths: CollectorPaths, orderNumber: string, manifest: unknown): string {
  const target = path.join(paths.metadata, `${safeOrderDirectoryName(orderNumber)}.manifest.json`);
  const json = `${JSON.stringify(manifest, null, 2)}\n`;
  JSON.parse(json);
  atomicWrite(target, json, paths.partial);
  return target;
}

export function directorySize(root: string): number {
  if (!fs.existsSync(root)) return 0;
  let total = 0;
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) total += fs.statSync(full).size;
    }
  };
  walk(root);
  return total;
}

export function previewExpiredFailures(root: string, now: Date, retentionDays = 14): { files: string[]; bytes: number } {
  if (!fs.existsSync(root)) return { files: [], bytes: 0 };
  const cutoff = now.getTime() - retentionDays * 86_400_000;
  const files: string[] = [];
  let bytes = 0;
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else {
        const stat = fs.statSync(full);
        if (stat.mtimeMs < cutoff) {
          files.push(full);
          bytes += stat.size;
        }
      }
    }
  };
  walk(root);
  return { files, bytes };
}

export function deletePreviewedFailures(root: string, files: string[]): number {
  const resolvedRoot = path.resolve(root);
  let deleted = 0;
  for (const file of files) {
    const resolved = path.resolve(file);
    const relative = path.relative(resolvedRoot, resolved);
    if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('FAILURE_DELETE_OUTSIDE_ROOT');
    if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
      fs.unlinkSync(resolved);
      deleted += 1;
    }
  }
  return deleted;
}

export function stagingImportShape(dir: string): { valid: boolean; pdfs: string[]; images: string[]; unexpected: string[] } {
  if (!fs.existsSync(dir)) return { valid: false, pdfs: [], images: [], unexpected: [] };
  const names = fs.readdirSync(dir);
  const pdfs = names.filter((name) => /\.pdf$/i.test(name));
  const images = names.filter((name) => /^\d+\.(?:jpe?g|png|webp)$/i.test(name));
  const unexpected = names.filter((name) => !pdfs.includes(name) && !images.includes(name));
  return { valid: pdfs.length === 1 && images.length > 0 && unexpected.length === 0, pdfs, images, unexpected };
}
