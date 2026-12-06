import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  EXPORT_IMAGE_POLICY,
  EXPORT_IMAGE_POLICY_VERSION,
  optimizeOneExportImage,
  optimizeExportImages,
} from '@/lib/export-image-optimization';
import { makeTestJpeg, makeTestPng } from '@/tests/helpers/test-images';

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jc-export-img-'));
  tempDirs.push(dir);
  return dir;
}

function sha256(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Formal Export image optimization policy v1 (fallback)', () => {
  it('800×800 JPEG under target is READY_OPTIMIZED without upscale', async () => {
    const root = tempDir();
    const source = path.join(root, 'small.jpg');
    const out = path.join(root, 'out');
    const original = await makeTestJpeg({ width: 800, height: 800, quality: 80 });
    fs.writeFileSync(source, original);
    const beforeSha = sha256(original);
    const result = await optimizeOneExportImage({
      sequence: 1,
      productId: 1,
      productCode: 'S800',
      sourceAbsolutePath: source,
      imagesOutputDir: out,
    });
    expect(result.imageStatus).toBe('READY_OPTIMIZED');
    expect(result.exportWidth).toBe(800);
    expect(sha256(fs.readFileSync(source))).toBe(beforeSha);
  });

  it('large JPEG stays READY even when still over warning size', { timeout: 60_000 }, async () => {
    const root = tempDir();
    const source = path.join(root, 'huge.jpg');
    const out = path.join(root, 'out');
    const noise = Buffer.alloc(4000 * 4000 * 3);
    for (let i = 0; i < noise.length; i += 1) noise[i] = (i * 37) % 256;
    const original = await sharp(noise, { raw: { width: 4000, height: 4000, channels: 3 } })
      .jpeg({ quality: 95, mozjpeg: true })
      .toBuffer();
    fs.writeFileSync(source, original);
    const result = await optimizeOneExportImage({
      sequence: 1,
      productId: 2,
      productCode: 'L4K',
      sourceAbsolutePath: source,
      imagesOutputDir: out,
    });
    expect(result.imageStatus).toBe('READY_OPTIMIZED');
    expect(Math.max(result.exportWidth ?? 0, result.exportHeight ?? 0)).toBeLessThanOrEqual(
      EXPORT_IMAGE_POLICY.maxLongEdge,
    );
    if ((result.exportBytes ?? 0) > EXPORT_IMAGE_POLICY.largeImageWarningBytes) {
      expect(result.warningCodes).toContain('EXPORT_IMAGE_LARGE');
    }
    await sharp(fs.readFileSync(path.join(out, 'L4K.jpg'))).metadata();
  });

  it('optimizer exception falls back to original bytes', async () => {
    const root = tempDir();
    const source = path.join(root, 'fb.jpg');
    const out = path.join(root, 'out');
    // Larger than passthrough gates so encodeJpeg path is used.
    const original = await makeTestJpeg({ width: 2200, height: 1600, quality: 92 });
    fs.writeFileSync(source, original);
    const beforeSha = sha256(original);
    const spy = vi.spyOn(sharp.prototype, 'jpeg').mockImplementation(() => {
      throw new Error('forced encoder failure');
    });
    const result = await optimizeOneExportImage({
      sequence: 1,
      productId: 3,
      productCode: 'FB1',
      sourceAbsolutePath: source,
      imagesOutputDir: out,
    });
    spy.mockRestore();
    expect(result.imageStatus).toBe('READY_ORIGINAL_FALLBACK');
    expect(result.fallbackToOriginal).toBe(true);
    expect(result.exportSha256).toBe(beforeSha);
    expect(sha256(fs.readFileSync(path.join(out, 'FB1.jpg')))).toBe(beforeSha);
    expect(sha256(fs.readFileSync(source))).toBe(beforeSha);
  });

  it('keeps alpha PNG as READY_OPTIMIZED', async () => {
    const root = tempDir();
    const source = path.join(root, 'alpha.png');
    const out = path.join(root, 'out');
    fs.writeFileSync(source, await makeTestPng({ width: 300, height: 300, withAlpha: true }));
    const result = await optimizeOneExportImage({
      sequence: 1,
      productId: 4,
      productCode: 'PNG1',
      sourceAbsolutePath: source,
      imagesOutputDir: out,
    });
    expect(result.imageStatus).toBe('READY_OPTIMIZED');
    expect(result.exportFormat).toBe('png');
    expect((await sharp(fs.readFileSync(path.join(out, 'PNG1.png'))).metadata()).hasAlpha).toBe(true);
  });

  it('corrupt image is DEFERRED_INVALID_IMAGE and does not block siblings', async () => {
    const root = tempDir();
    const out = path.join(root, 'out');
    const good = path.join(root, 'good.jpg');
    const bad = path.join(root, 'bad.jpg');
    fs.writeFileSync(good, await makeTestJpeg({ width: 400, height: 400 }));
    fs.writeFileSync(bad, Buffer.from('not-an-image'));
    const result = await optimizeExportImages({
      imagesOutputDir: out,
      concurrency: 2,
      items: [
        { productId: 1, productCode: 'OK1', sourceAbsolutePath: good },
        { productId: 2, productCode: 'BAD1', sourceAbsolutePath: bad },
      ],
    });
    expect(result.summary.readyItems).toBe(1);
    expect(result.summary.invalidImageItems).toBe(1);
    expect(result.items.find((item) => item.productCode === 'BAD1')?.imageStatus).toBe(
      'DEFERRED_INVALID_IMAGE',
    );
    expect(fs.existsSync(path.join(out, 'BAD1.jpg'))).toBe(false);
  });

  it('unsupported format is DEFERRED_INVALID_IMAGE', async () => {
    const root = tempDir();
    const source = path.join(root, 'x.gif');
    const out = path.join(root, 'out');
    fs.writeFileSync(source, Buffer.from('GIF89a'));
    const result = await optimizeOneExportImage({
      sequence: 1,
      productId: 8,
      productCode: 'GIF1',
      sourceAbsolutePath: source,
      imagesOutputDir: out,
    });
    expect(result.imageStatus).toBe('DEFERRED_INVALID_IMAGE');
  });

  it('summary savings only count READY originals vs READY exports', async () => {
    const root = tempDir();
    const out = path.join(root, 'out');
    const good = path.join(root, 'good.jpg');
    const bad = path.join(root, 'bad.jpg');
    fs.writeFileSync(good, await makeTestJpeg({ width: 1600, height: 1200, quality: 92 }));
    fs.writeFileSync(bad, Buffer.from('corrupt'));
    const result = await optimizeExportImages({
      imagesOutputDir: out,
      items: [
        { productId: 1, productCode: 'R1', sourceAbsolutePath: good },
        { productId: 2, productCode: 'B1', sourceAbsolutePath: bad },
        { productId: 3, productCode: 'M1', sourceAbsolutePath: null },
      ],
    });
    expect(result.summary.readyItems).toBe(1);
    expect(result.summary.missingImageItems).toBe(1);
    expect(result.summary.invalidImageItems).toBe(1);
    expect(result.summary.readyOriginalTotalBytes).toBe(result.items[0].originalBytes);
    expect(result.summary.deferredOriginalTotalBytes).toBeGreaterThan(0);
    expect(result.summary.bytesSaved).toBe(
      Math.max(0, (result.summary.readyOriginalTotalBytes ?? 0) - result.summary.exportTotalBytes),
    );
    expect(result.summary.policyVersion).toBe(EXPORT_IMAGE_POLICY_VERSION);
  });

  it('bounds peak concurrency', async () => {
    const root = tempDir();
    const out = path.join(root, 'out');
    const items = [];
    for (let i = 0; i < 12; i += 1) {
      const source = path.join(root, `p${i}.jpg`);
      fs.writeFileSync(source, await makeTestJpeg({ width: 500, height: 500 }));
      items.push({ productId: i + 1, productCode: `C${i}`, sourceAbsolutePath: source });
    }
    const result = await optimizeExportImages({ imagesOutputDir: out, items, concurrency: 3 });
    expect(result.summary.peakConcurrency).toBeLessThanOrEqual(3);
    expect(result.summary.readyOptimizedItems).toBe(12);
  });
});
