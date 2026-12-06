import path from 'node:path';
import { previewCollectorReset, resetCollectorData } from './reset-data.js';

const EXPECTED_ROOT = path.resolve('C:\\jc-local-system\\data\\1688-order-collector');
const confirmed = process.argv.includes('--confirm');

try {
  const result = confirmed
    ? resetCollectorData(EXPECTED_ROOT, EXPECTED_ROOT)
    : previewCollectorReset(EXPECTED_ROOT, EXPECTED_ROOT);
  console.log(JSON.stringify({ mode: confirmed ? 'RESET_COMPLETE' : 'DRY_RUN', ...result }, null, 2));
  if (!confirmed) console.log('仅预览，尚未删除。确认无误后使用 --confirm。');
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
