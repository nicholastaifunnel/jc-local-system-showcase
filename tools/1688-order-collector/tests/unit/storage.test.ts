import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CollectorPaths } from '../../src/config.js';
import {
  atomicWrite,
  commitVerifiedImage,
  deletePreviewedFailures,
  directorySize,
  ensureCollectorDirs,
  existingOrdinalFiles,
  imageByteSignature,
  previewExpiredFailures,
  reorderOrdinalImages,
  stagingImportShape,
  verifyImage,
  verifyExistingOrdinalImage,
  writeManifest
} from '../../src/storage.js';
import type { ProductLine } from '../../src/types.js';
import { snapshotCamera } from '../fixtures/snapshot-camera.js';

let root = '';
let paths: CollectorPaths;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'collector-storage-'));
  paths = {
    root,
    profile: path.join(root, 'profile'),
    db: path.join(root, 'collector.db'),
    staging: path.join(root, 'staging'),
    metadata: path.join(root, 'metadata'),
    partial: path.join(root, 'partial'),
    failures: path.join(root, 'failures'),
    runtime: path.join(root, 'runtime'),
    locks: path.join(root, 'locks'),
    logs: path.join(root, 'logs')
  };
  ensureCollectorDirs(paths);
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe('atomic storage and import shape', () => {
  it('identifies GIF magic bytes but never turns a camera placeholder into a supported product image', async () => {
    const bytes = snapshotCamera;
    expect(bytes.length).toBe(345);
    expect(await sharp(bytes).metadata()).toMatchObject({ format: 'gif', width: 21, height: 16 });
    expect(imageByteSignature(bytes)).toBe('GIF');
    await expect(verifyImage(bytes, 'image/gif')).rejects.toThrow('IMAGE_FORMAT_UNSUPPORTED');
  });

  it('keeps AVIF fail-closed while accepting the supported JPEG, PNG and WebP formats', async () => {
    const image = sharp({ create: { width: 400, height: 400, channels: 3, background: 'blue' } });
    for (const format of ['jpeg', 'png', 'webp'] as const) {
      const bytes = await image.clone().toFormat(format).toBuffer();
      expect((await verifyImage(bytes, `image/${format}`)).extension).toBe(format === 'jpeg' ? 'jpg' : format);
    }
    await expect(verifyImage(await image.clone().avif().toBuffer(), 'image/avif')).rejects.toThrow('IMAGE_FORMAT_UNSUPPORTED');
  });
  it('atomically writes a final file without a .part remainder', () => {
    const target = path.join(root, 'final.txt');
    atomicWrite(target, 'done', paths.partial);
    expect(fs.readFileSync(target, 'utf8')).toBe('done');
    expect(fs.readdirSync(paths.partial)).toHaveLength(0);
  });
  it('does not treat an existing .part file as final', () => {
    fs.writeFileSync(path.join(paths.partial, '1.jpg.part'), 'partial');
    expect(fs.existsSync(path.join(paths.staging, '1.jpg'))).toBe(false);
  });
  it('stores product 1 as 1.jpg', () => {
    expect(commitVerifiedImage({ paths, orderNumber: '50000000000000000001', ordinal: 1, extension: 'jpg', bytes: Buffer.from('one') })).toBe('1.jpg');
  });
  it('stores the third product as 3.png even if product two is absent', () => {
    expect(commitVerifiedImage({ paths, orderNumber: '50000000000000000001', ordinal: 3, extension: 'png', bytes: Buffer.from('three') })).toBe('3.png');
    expect(existingOrdinalFiles(path.join(paths.staging, '50000000000000000001'), 2)).toEqual([]);
  });
  it('retries product two as 2.jpg', () => {
    expect(commitVerifiedImage({ paths, orderNumber: '50000000000000000001', ordinal: 2, extension: 'jpg', bytes: Buffer.from('two') })).toBe('2.jpg');
  });
  it('skips an identical verified ordinal file', () => {
    const input = { paths, orderNumber: '50000000000000000001', ordinal: 1, extension: 'jpg', bytes: Buffer.from('same') };
    commitVerifiedImage(input);
    expect(commitVerifiedImage(input)).toBe('1.jpg');
    expect(existingOrdinalFiles(path.join(paths.staging, input.orderNumber), 1)).toEqual(['1.jpg']);
  });
  it('blocks two formats for one ordinal', () => {
    commitVerifiedImage({ paths, orderNumber: '50000000000000000001', ordinal: 1, extension: 'jpg', bytes: Buffer.from('jpg') });
    expect(() => commitVerifiedImage({ paths, orderNumber: '50000000000000000001', ordinal: 1, extension: 'png', bytes: Buffer.from('png') }))
      .toThrow('IMAGE_ORDINAL_EXTENSION_CONFLICT');
  });
  it('blocks a different hash at the same filename', () => {
    commitVerifiedImage({ paths, orderNumber: '50000000000000000001', ordinal: 1, extension: 'jpg', bytes: Buffer.from('first') });
    expect(() => commitVerifiedImage({ paths, orderNumber: '50000000000000000001', ordinal: 1, extension: 'jpg', bytes: Buffer.from('second') }))
      .toThrow('IMAGE_ORDINAL_HASH_CONFLICT');
  });
  it('keeps manifest outside the import subfolder', () => {
    const manifest = writeManifest(paths, '50000000000000000001', { schemaVersion: 1 });
    expect(manifest).toBe(path.join(paths.metadata, '50000000000000000001.manifest.json'));
    expect(fs.existsSync(path.join(paths.staging, '50000000000000000001', 'manifest.json'))).toBe(false);
  });
  it('accepts exactly one PDF and numeric images', () => {
    const dir = path.join(paths.staging, '50000000000000000001');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, '50000000000000000001.pdf'), '%PDF');
    fs.writeFileSync(path.join(dir, '1.jpg'), '1');
    fs.writeFileSync(path.join(dir, '2.png'), '2');
    expect(stagingImportShape(dir).valid).toBe(true);
  });
  it('rejects manifest inside the import subfolder', () => {
    const dir = path.join(paths.staging, '50000000000000000001');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'order.pdf'), '%PDF');
    fs.writeFileSync(path.join(dir, '1.jpg'), '1');
    fs.writeFileSync(path.join(dir, 'manifest.json'), '{}');
    expect(stagingImportShape(dir)).toMatchObject({ valid: false, unexpected: ['manifest.json'] });
  });
  it('rejects two PDFs in an order directory', () => {
    const dir = path.join(paths.staging, '50000000000000000001');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'a.pdf'), '');
    fs.writeFileSync(path.join(dir, 'b.pdf'), '');
    fs.writeFileSync(path.join(dir, '1.jpg'), '');
    expect(stagingImportShape(dir).valid).toBe(false);
  });
});

describe('image verification', () => {
  it('decodes JPEG and calculates dimensions/hash', async () => {
    const bytes = await sharp({ create: { width: 500, height: 600, channels: 3, background: 'red' } }).jpeg().toBuffer();
    const result = await verifyImage(bytes, 'image/jpeg');
    expect(result).toMatchObject({ extension: 'jpg', width: 500, height: 600, warning: null });
    expect(result.sha256).toMatch(/^[a-f0-9]{64}$/);
  });
  it('preserves WebP format', async () => {
    const bytes = await sharp({ create: { width: 500, height: 500, channels: 3, background: 'blue' } }).webp().toBuffer();
    expect((await verifyImage(bytes, 'image/webp')).extension).toBe('webp');
  });
  it('accepts JPEG bytes served as application/octet-stream with a warning', async () => {
    const bytes = await sharp({ create: { width: 500, height: 500, channels: 3, background: 'orange' } }).jpeg().toBuffer();
    const result = await verifyImage(bytes, 'application/octet-stream');
    expect(result).toMatchObject({ extension: 'jpg', byteSignature: 'JPEG' });
    expect(result.warnings).toContain('IMAGE_CONTENT_TYPE_HEADER_MISMATCH_WARNING');
  });
  it('accepts PNG bytes with a missing Content-Type with a warning', async () => {
    const bytes = await sharp({ create: { width: 500, height: 500, channels: 3, background: 'green' } }).png().toBuffer();
    const result = await verifyImage(bytes, '');
    expect(result).toMatchObject({ extension: 'png', byteSignature: 'PNG' });
    expect(result.warnings).toContain('IMAGE_CONTENT_TYPE_HEADER_MISMATCH_WARNING');
  });
  it('marks a confirmed low-resolution image with a warning', async () => {
    const bytes = await sharp({ create: { width: 100, height: 100, channels: 3, background: 'blue' } }).png().toBuffer();
    expect((await verifyImage(bytes, 'image/png')).warning).toBe('LOW_RESOLUTION_WARNING');
  });
  it('rejects HTML content type', async () => {
    await expect(verifyImage(Buffer.from('<html>login</html>'), 'text/html')).rejects.toThrow('IMAGE_HTML_RESPONSE');
  });
  it('rejects a JSON error body', async () => {
    await expect(verifyImage(Buffer.from('{"error":"denied"}'), 'application/json')).rejects.toThrow('IMAGE_JSON_RESPONSE');
  });
  it('rejects undecodable image bytes', async () => {
    await expect(verifyImage(Buffer.from('not an image'), 'image/jpeg')).rejects.toThrow();
  });
  it('reuses verified local images and atomically reorders ordinal filenames without changing content hashes', async () => {
    const orderNumber = '50000000000000000001';
    const dir = path.join(paths.staging, orderNumber);
    const colors = ['red', 'green', 'blue'];
    const products: ProductLine[] = [];
    const hashes: string[] = [];
    for (let index = 0; index < colors.length; index += 1) {
      const bytes = await sharp({
        create: { width: 500, height: 500, channels: 3, background: colors[index]! }
      }).jpeg().toBuffer();
      const verified = await verifyImage(bytes, 'image/jpeg');
      hashes.push(verified.sha256);
      const filename = commitVerifiedImage({ paths, orderNumber, ordinal: index + 1, extension: 'jpg', bytes });
      products.push({
        lineIndex: index + 1,
        productTitle: `商品${index + 1}`,
        specification: `规格${index + 1}`,
        quantity: '1',
        unitPrice: '1.00',
        productStatus: '待收货',
        snapshotUrl: '',
        imageStatus: 'COMPLETE',
        finalImageFilename: filename,
        imageSha256: verified.sha256,
        imageWidth: 500,
        imageHeight: 500
      });
    }
    expect((await verifyExistingOrdinalImage(dir, 2)).sha256).toBe(hashes[1]);
    const reordered = reorderOrdinalImages(dir, products, [2, 0, 1]);
    expect(reordered.map((line) => line.productTitle)).toEqual(['商品3', '商品1', '商品2']);
    expect(reordered.map((line) => line.finalImageFilename)).toEqual(['1.jpg', '2.jpg', '3.jpg']);
    expect((await verifyExistingOrdinalImage(dir, 1)).sha256).toBe(hashes[2]);
    expect((await verifyExistingOrdinalImage(dir, 2)).sha256).toBe(hashes[0]);
    expect((await verifyExistingOrdinalImage(dir, 3)).sha256).toBe(hashes[1]);
    expect(fs.readdirSync(dir).some((name) => name.endsWith('.part'))).toBe(false);
  });
});

describe('space and failure retention', () => {
  it('calculates directory space', () => {
    fs.writeFileSync(path.join(paths.failures, 'a.log'), Buffer.alloc(23));
    expect(directorySize(paths.failures)).toBe(23);
  });
  it('previews only expired failure evidence', () => {
    const old = path.join(paths.failures, 'old.log');
    const fresh = path.join(paths.failures, 'fresh.log');
    fs.writeFileSync(old, 'old');
    fs.writeFileSync(fresh, 'fresh');
    fs.utimesSync(old, new Date('2020-01-01'), new Date('2020-01-01'));
    const preview = previewExpiredFailures(paths.failures, new Date('2026-07-23'), 14);
    expect(preview.files).toEqual([old]);
    expect(preview.bytes).toBe(3);
  });
  it('deletes only explicitly previewed files within failures root', () => {
    const old = path.join(paths.failures, 'old.log');
    fs.writeFileSync(old, 'old');
    expect(deletePreviewedFailures(paths.failures, [old])).toBe(1);
    expect(fs.existsSync(old)).toBe(false);
  });
  it('blocks cleanup outside failures root', () => {
    const outside = path.join(root, 'outside.log');
    fs.writeFileSync(outside, 'x');
    expect(() => deletePreviewedFailures(paths.failures, [outside])).toThrow('FAILURE_DELETE_OUTSIDE_ROOT');
  });
});
