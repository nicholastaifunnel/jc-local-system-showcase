import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { parseCsv, validateManifest } from '../src/manifest.mjs';

async function withTemporaryDirectory(callback) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'hotsnet-manifest-'));
  try {
    await callback(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test('CSV parser 支持引号与逗号', () => {
  const rows = parseCsv('productCode,imagePath,status,errorMessage\nA1,"C:\\a,b.jpg",PENDING,""\n');
  assert.equal(rows[0].productCode, 'A1');
  assert.equal(rows[0].imagePath, 'C:\\a,b.jpg');
});
test('Preflight 识别有效、缺失、重复和错误格式', async () => {
  await withTemporaryDirectory(async (directory) => {
    await writeFile(path.join(directory, 'A6101.jpg'), 'jpg');
    await writeFile(path.join(directory, 'A6104.gif'), 'gif');
    const manifestPath = path.join(directory, 'manifest.json');
    await writeFile(
      manifestPath,
      JSON.stringify([
        { productCode: 'A6101', imagePath: 'A6101.jpg' },
        { productCode: 'A6102', imagePath: 'missing.jpg' },
        { productCode: 'A6103', imagePath: 'A6101.jpg' },
        { productCode: 'A6103', imagePath: 'A6101.jpg' },
        { productCode: 'A6104', imagePath: 'A6104.gif' },
        { productCode: '', imagePath: 'A6101.jpg' },
      ]),
    );

    const result = await validateManifest(manifestPath);
    assert.deepEqual(result.summary, {
      total: 6,
      uploadable: 1,
      missingImage: 1,
      duplicateProductCode: 2,
      invalidFormat: 1,
      invalidProductCode: 1,
      multipleImages: 0,
    });
  });
});

test('imagePath 为空时按商品编号自动寻找唯一图片', async () => {
  await withTemporaryDirectory(async (directory) => {
    await writeFile(path.join(directory, 'A6101.webp'), 'webp');
    const manifestPath = path.join(directory, 'manifest.csv');
    await writeFile(manifestPath, 'productCode,imagePath,status,errorMessage\nA6101,,PENDING,\n');
    const result = await validateManifest(manifestPath, { imageDir: directory });
    assert.equal(result.summary.uploadable, 1);
    assert.equal(result.items[0].imagePath, path.join(directory, 'A6101.webp'));
  });
});

test('同一编号存在多张默认图片时禁止上传', async () => {
  await withTemporaryDirectory(async (directory) => {
    await writeFile(path.join(directory, 'A6101.jpg'), 'jpg');
    await writeFile(path.join(directory, 'A6101.png'), 'png');
    const manifestPath = path.join(directory, 'manifest.csv');
    await writeFile(manifestPath, 'productCode,imagePath\nA6101,\n');
    const result = await validateManifest(manifestPath, { imageDir: directory });
    assert.equal(result.summary.multipleImages, 1);
    assert.equal(result.summary.uploadable, 0);
  });
});
