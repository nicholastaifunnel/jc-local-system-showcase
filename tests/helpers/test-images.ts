import fs from 'fs';
import path from 'path';
import sharp from 'sharp';

/** Deterministic small opaque JPEG for Formal Export / Hotsnet fixtures. */
export async function makeTestJpeg(options?: {
  width?: number;
  height?: number;
  quality?: number;
}): Promise<Buffer> {
  const width = options?.width ?? 800;
  const height = options?.height ?? 800;
  const quality = options?.quality ?? 85;
  return sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 40, g: 120, b: 200 },
    },
  })
    .jpeg({ quality, chromaSubsampling: '4:4:4', progressive: true, mozjpeg: true })
    .toBuffer();
}

export async function makeTestPng(options?: {
  width?: number;
  height?: number;
  withAlpha?: boolean;
}): Promise<Buffer> {
  const width = options?.width ?? 400;
  const height = options?.height ?? 400;
  if (options?.withAlpha) {
    return sharp({
      create: {
        width,
        height,
        channels: 4,
        background: { r: 20, g: 180, b: 90, alpha: 0.5 },
      },
    })
      .png()
      .toBuffer();
  }
  return sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 20, g: 180, b: 90 },
    },
  })
    .png()
    .toBuffer();
}

export async function writeTestJpeg(filePath: string, options?: Parameters<typeof makeTestJpeg>[0]) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const buffer = await makeTestJpeg(options);
  fs.writeFileSync(filePath, buffer);
  return buffer;
}
