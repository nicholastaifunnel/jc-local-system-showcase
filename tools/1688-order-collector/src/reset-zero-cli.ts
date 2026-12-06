import path from 'node:path';
import {
  previewCollectorZeroReset,
  resetCollectorToZero,
  ZERO_RESET_PHRASE
} from './reset-zero.js';

const COLLECTOR_ROOT = path.resolve('C:\\jc-local-system\\data\\1688-order-collector');
const SYSTEM_ORDER_ROOT = path.resolve('C:\\Users\\HP\\Desktop\\JC SYSTEM 订单\\系统订单');
const confirmed = process.argv.includes('--confirm');
const confirmation = process.argv.at(-1) ?? '';

try {
  const input = {
    collectorRoot: COLLECTOR_ROOT,
    expectedCollectorRoot: COLLECTOR_ROOT,
    systemOrderRoot: SYSTEM_ORDER_ROOT,
    expectedSystemOrderRoot: SYSTEM_ORDER_ROOT
  };
  const result = confirmed
    ? resetCollectorToZero({ ...input, confirmation })
    : previewCollectorZeroReset(input);
  console.log(JSON.stringify({
    mode: confirmed ? 'RESET_ZERO_COMPLETE' : 'DRY_RUN',
    confirmationRequired: confirmed ? undefined : ZERO_RESET_PHRASE,
    ...result
  }, null, 2));
  if (!confirmed) {
    console.log(`仅预览，尚未删除。确认无未知资料后输入短语：${ZERO_RESET_PHRASE}`);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
