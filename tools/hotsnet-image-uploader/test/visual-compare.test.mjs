import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import sharp from 'sharp';
import { compareVisualContent } from '../src/visual-compare.mjs';

test('缩放、压缩和格式转换后仍可通过视觉相似度', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'hotsnet-visual-'));
  try {
    const svg = Buffer.from(`
      <svg width="400" height="300" xmlns="http://www.w3.org/2000/svg">
        <rect width="400" height="300" fill="#f6e4c8"/>
        <circle cx="120" cy="150" r="80" fill="#8c4b2f"/>
        <rect x="220" y="60" width="120" height="180" fill="#3b82f6"/>
      </svg>`);
    const localPath = path.join(directory, 'local.jpg');
    await sharp(svg).jpeg({ quality: 95 }).toFile(localPath);
    const transformed = await sharp(svg)
      .resize(180, 135)
      .webp({ quality: 65 })
      .toBuffer();
    const result = await compareVisualContent(localPath, transformed);
    assert.equal(result.matched, true);
    assert.ok(result.visualSimilarity >= 0.8);
    assert.equal(result.localPerceptualHash.length, 16);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
