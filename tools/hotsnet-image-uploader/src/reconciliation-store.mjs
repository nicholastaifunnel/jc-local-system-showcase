import { createHash } from 'node:crypto';
import { access, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { STATUSES } from './constants.mjs';

function csvEscape(value) {
  const text = String(value ?? '');
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

async function sha256(filePath) {
  return createHash('sha256').update(await readFile(filePath)).digest('hex').toUpperCase();
}

async function atomicCreate(filePath, content) {
  await writeFile(filePath, content, { encoding: 'utf8', flag: 'wx' });
}

async function exists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

export async function createReconciliation(runDirectory, manualEntries) {
  const resultsJsonPath = path.join(runDirectory, 'results.json');
  const resultsCsvPath = path.join(runDirectory, 'results.csv');
  const reconciliationJsonPath = path.join(runDirectory, 'reconciliation.json');
  const reconciliationCsvPath = path.join(runDirectory, 'reconciliation.csv');
  if ((await exists(reconciliationJsonPath)) || (await exists(reconciliationCsvPath))) {
    throw new Error('reconciliation 文件已存在，拒绝覆盖。');
  }
  const originalJsonHash = await sha256(resultsJsonPath);
  const originalCsvHash = await sha256(resultsCsvPath);
  const originalRun = JSON.parse(await readFile(resultsJsonPath, 'utf8'));

  const entries = manualEntries.map((manual) => {
    const original = originalRun.items.find((item) => item.productCode === manual.productCode);
    if (!original) throw new Error(`原运行找不到商品：${manual.productCode}`);
    if (manual.manualVerificationStatus !== 'CONFIRMED') {
      throw new Error(`人工核对状态必须为 CONFIRMED：${manual.productCode}`);
    }
    return {
      productCode: manual.productCode,
      originalAutomationStatus: original.status,
      saveAttempted: original.saveAttempted === true,
      saveAttemptCount: original.saveAttempted === true ? 1 : 0,
      manualVerificationStatus: manual.manualVerificationStatus,
      finalDisposition: manual.finalDisposition,
      effectiveStatus: STATUSES.MANUALLY_CONFIRMED_SUCCESS,
      verificationMethod: manual.verificationMethod,
      manualNote: manual.manualNote,
      verifiedAt: manual.verifiedAt,
    };
  });

  const reconciliation = {
    schemaVersion: 1,
    runId: originalRun.runId,
    createdAt: new Date().toISOString(),
    originalResults: {
      resultsJsonPath,
      resultsJsonSha256: originalJsonHash,
      resultsCsvPath,
      resultsCsvSha256: originalCsvHash,
    },
    entries,
  };
  const headers = [
    'productCode',
    'originalAutomationStatus',
    'saveAttempted',
    'saveAttemptCount',
    'manualVerificationStatus',
    'finalDisposition',
    'effectiveStatus',
    'verificationMethod',
    'manualNote',
    'verifiedAt',
  ];
  const csv = [
    headers.join(','),
    ...entries.map((entry) => headers.map((header) => csvEscape(entry[header])).join(',')),
  ].join('\n');

  await atomicCreate(reconciliationJsonPath, `${JSON.stringify(reconciliation, null, 2)}\n`);
  await atomicCreate(reconciliationCsvPath, `${csv}\n`);

  const afterJsonHash = await sha256(resultsJsonPath);
  const afterCsvHash = await sha256(resultsCsvPath);
  if (afterJsonHash !== originalJsonHash || afterCsvHash !== originalCsvHash) {
    throw new Error('原始 results 文件发生变化，reconciliation 已停止。');
  }
  return { reconciliationJsonPath, reconciliationCsvPath, reconciliation };
}
