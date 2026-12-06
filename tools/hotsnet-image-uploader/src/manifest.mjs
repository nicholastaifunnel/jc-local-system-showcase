import { access, readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  KNOWN_STATUSES,
  STATUSES,
  SUPPORTED_EXTENSIONS,
} from './constants.mjs';
import { normalizeProductCode } from './exact-match.mjs';

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        field += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n') {
      row.push(field.replace(/\r$/, ''));
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += char;
    }
  }

  if (field || row.length) {
    row.push(field.replace(/\r$/, ''));
    rows.push(row);
  }

  const meaningful = rows.filter((candidate) => candidate.some((value) => value.trim()));
  if (meaningful.length === 0) return [];
  const headers = meaningful[0].map((header) => header.trim());
  return meaningful.slice(1).map((values) =>
    Object.fromEntries(headers.map((header, index) => [header, values[index] ?? ''])),
  );
}
async function readManifestRows(manifestPath) {
  const content = await readFile(manifestPath, 'utf8');
  const extension = path.extname(manifestPath).toLowerCase();
  if (extension === '.json') {
    const parsed = JSON.parse(content);
    const rows = Array.isArray(parsed) ? parsed : parsed.items;
    if (!Array.isArray(rows)) {
      throw new Error('JSON manifest 必须是数组，或包含 items 数组。');
    }
    return rows;
  }
  if (extension === '.csv') return parseCsv(content);
  throw new Error('Manifest 仅支持 .json 或 .csv。');
}

async function fileExists(filePath) {
  try {
    await access(filePath);
    return (await stat(filePath)).isFile();
  } catch {
    return false;
  }
}

async function findDefaultImages(directory, productCode) {
  let entries = [];
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return [];
  }
  const expectedBase = productCode.toLowerCase();
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => ({
      name: entry.name,
      extension: path.extname(entry.name).toLowerCase(),
      base: path.basename(entry.name, path.extname(entry.name)).toLowerCase(),
    }))
    .filter(
      (entry) => entry.base === expectedBase && SUPPORTED_EXTENSIONS.has(entry.extension),
    )
    .map((entry) => path.resolve(directory, entry.name));
}

function normalizeStatus(value) {
  const status = String(value ?? '').trim().toUpperCase();
  return KNOWN_STATUSES.has(status) ? status : STATUSES.PENDING;
}

export async function validateManifest(manifestPath, options = {}) {
  const absoluteManifestPath = path.resolve(manifestPath);
  const manifestDirectory = path.dirname(absoluteManifestPath);
  const defaultImageDirectory = path.resolve(options.imageDir ?? manifestDirectory);
  const rows = await readManifestRows(absoluteManifestPath);

  const normalizedCodes = rows.map((row) => normalizeProductCode(row.productCode));
  const codeCounts = normalizedCodes.reduce((counts, code) => {
    if (code) counts.set(code, (counts.get(code) ?? 0) + 1);
    return counts;
  }, new Map());

  const items = [];
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    const productCode = normalizedCodes[index];
    const errors = [];
    let category = '';
    let imagePath = String(row.imagePath ?? '').trim();

    if (!productCode) {
      errors.push('商品编号不能为空');
      category = 'INVALID_PRODUCT_CODE';
    } else if ((codeCounts.get(productCode) ?? 0) > 1) {
      errors.push('商品编号重复，同一商品只能有一张主图');
      category = 'DUPLICATE_PRODUCT_CODE';
    }

    if (imagePath) {
      imagePath = path.resolve(manifestDirectory, imagePath);
    } else if (productCode) {
      const candidates = await findDefaultImages(defaultImageDirectory, productCode);
      if (candidates.length === 1) {
        [imagePath] = candidates;
      } else if (candidates.length > 1) {
        errors.push('找到多张同名主图');
        category ||= 'MULTIPLE_IMAGES';
      } else {
        errors.push('缺少图片');
        category ||= 'MISSING_IMAGE';
      }
    } else {
      errors.push('缺少图片');
      category ||= 'MISSING_IMAGE';
    }

    if (imagePath) {
      const extension = path.extname(imagePath).toLowerCase();
      if (!SUPPORTED_EXTENSIONS.has(extension)) {
        errors.push(`不支持的图片格式：${extension || '(无扩展名)'}`);
        category ||= 'INVALID_FORMAT';
      } else if (!(await fileExists(imagePath))) {
        errors.push('图片文件不存在');
        category ||= 'MISSING_IMAGE';
      }
    }

    items.push({
      index,
      productCode,
      imagePath,
      status: errors.length ? STATUSES.SKIPPED : normalizeStatus(row.status),
      errorMessage: errors.join('；') || String(row.errorMessage ?? '').trim(),
      preflightCategory: category,
      attempts: 0,
      saveAttempted: false,
    });
  }

  const summary = {
    total: items.length,
    uploadable: items.filter((item) => !item.preflightCategory).length,
    missingImage: items.filter((item) => item.preflightCategory === 'MISSING_IMAGE').length,
    duplicateProductCode: items.filter(
      (item) => item.preflightCategory === 'DUPLICATE_PRODUCT_CODE',
    ).length,
    invalidFormat: items.filter((item) => item.preflightCategory === 'INVALID_FORMAT').length,
    invalidProductCode: items.filter(
      (item) => item.preflightCategory === 'INVALID_PRODUCT_CODE',
    ).length,
    multipleImages: items.filter((item) => item.preflightCategory === 'MULTIPLE_IMAGES').length,
  };

  return {
    manifestPath: absoluteManifestPath,
    imageDirectory: defaultImageDirectory,
    items,
    summary,
  };
}
