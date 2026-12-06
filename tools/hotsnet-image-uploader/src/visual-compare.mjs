import sharp from 'sharp';

async function normalizedLuma(input) {
  const { data, info } = await sharp(input)
    .rotate()
    .resize(32, 32, { fit: 'fill' })
    .grayscale()
    .raw()
    .toBuffer({ resolveWithObject: true });
  if (info.channels !== 1 || data.length !== 32 * 32) {
    throw new Error('无法建立归一化灰阶图。');
  }
  return data;
}

function differenceHash(luma) {
  const bits = [];
  for (let y = 0; y < 8; y += 1) {
    const sampleY = Math.round((y * 31) / 7);
    for (let x = 0; x < 8; x += 1) {
      const leftX = Math.round((x * 31) / 8);
      const rightX = Math.round(((x + 1) * 31) / 8);
      const left = luma[sampleY * 32 + leftX];
      const right = luma[sampleY * 32 + rightX];
      bits.push(left > right ? 1 : 0);
    }
  }
  return bits;
}

function hammingSimilarity(left, right) {
  let differences = 0;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) differences += 1;
  }
  return 1 - differences / left.length;
}

function lumaSimilarity(left, right) {
  let absoluteDifference = 0;
  for (let index = 0; index < left.length; index += 1) {
    absoluteDifference += Math.abs(left[index] - right[index]);
  }
  return 1 - absoluteDifference / (left.length * 255);
}

function bitsToHex(bits) {
  let hex = '';
  for (let index = 0; index < bits.length; index += 4) {
    hex += Number.parseInt(bits.slice(index, index + 4).join(''), 2).toString(16);
  }
  return hex;
}

export async function compareVisualContent(localImagePath, remoteImageBuffer, options = {}) {
  const threshold = options.threshold ?? 0.8;
  const [localLuma, remoteLuma] = await Promise.all([
    normalizedLuma(localImagePath),
    normalizedLuma(remoteImageBuffer),
  ]);
  const localHashBits = differenceHash(localLuma);
  const remoteHashBits = differenceHash(remoteLuma);
  const hashSimilarity = hammingSimilarity(localHashBits, remoteHashBits);
  const normalizedLumaSimilarity = lumaSimilarity(localLuma, remoteLuma);
  const visualSimilarity = hashSimilarity * 0.6 + normalizedLumaSimilarity * 0.4;

  return {
    matched: visualSimilarity >= threshold,
    visualSimilarity,
    threshold,
    hashSimilarity,
    normalizedLumaSimilarity,
    localPerceptualHash: bitsToHex(localHashBits),
    remotePerceptualHash: bitsToHex(remoteHashBits),
  };
}
