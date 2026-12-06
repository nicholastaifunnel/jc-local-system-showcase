import fs from 'node:fs';
import path from 'node:path';
import { parseCsv } from '../../tools/hotsnet-image-uploader/src/manifest.mjs';

function parseArguments(argv) {
  const [command, ...rest] = argv;
  const options = {};
  for (let index = 0; index < rest.length; index += 1) {
    const value = rest[index];
    if (!value.startsWith('--')) continue;
    const key = value.slice(2);
    const next = rest[index + 1];
    if (!next || next.startsWith('--')) options[key] = true;
    else {
      options[key] = next;
      index += 1;
    }
  }
  return { command, options };
}

async function atomicWrite(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.tmp`;
  fs.writeFileSync(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  for (let attempt = 0; ; attempt += 1) {
    try {
      fs.renameSync(temporaryPath, filePath);
      return;
    } catch (error) {
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || attempt >= 20) throw error;
      await wait(25);
    }
  }
}

function readManifest(manifestPath) {
  return parseCsv(fs.readFileSync(path.resolve(manifestPath), 'utf8')).map((row, index) => ({
    index,
    productCode: String(row.productCode || '').trim(),
    imagePath: path.resolve(path.dirname(manifestPath), String(row.imagePath || '')),
    status: 'PENDING',
    errorMessage: '',
    attempts: 0,
    saveAttempted: false,
  }));
}

const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
const itemDelayMs = Number(process.env.HOTSNET_FAKE_ITEM_DELAY_MS || 120);

async function run() {
  const { command, options } = parseArguments(process.argv.slice(2));
  const runtimeRoot = path.resolve(String(options['runtime-root']));
  if (command === 'verify-existing') {
    const verificationId = String(options['verification-id']);
    const items = readManifest(String(options.manifest)).map((item) => ({
      productCode: item.productCode,
      imagePath: item.imagePath,
      status: 'PASS',
      exactMatch: true,
      remoteFetched: true,
      complete: true,
      naturalWidth: 800,
      naturalHeight: 800,
      hashSimilarity: 1,
      normalizedLumaSimilarity: 1,
      visualSimilarity: 1,
      threshold: 0.8,
    }));
    const directory = path.join(runtimeRoot, 'verifications', verificationId);
    await atomicWrite(path.join(directory, 'verification.json'), {
      verificationId,
      mode: 'READ_ONLY_EXISTING_IMAGE_VERIFICATION',
      state: 'COMPLETED',
      safety: { enteredEditPage: false, setInputFilesCalled: false, saveClicked: false, productionWrite: false },
      items,
    });
    return;
  }

  const runId = String(options['run-id']);
  const runDirectory = path.join(runtimeRoot, 'runs', runId);
  const resultsPath = path.join(runDirectory, 'results.json');
  let document;
  if (command === 'resume') {
    document = JSON.parse(fs.readFileSync(resultsPath, 'utf8'));
  } else {
    const mode = options.upload ? 'upload' : 'dry-run';
    document = {
      schemaVersion: 1,
      runId,
      mode,
      state: 'CREATED',
      sourceManifest: path.resolve(String(options.manifest)),
      createdAt: new Date().toISOString(),
      items: readManifest(String(options.manifest)),
    };
    await atomicWrite(resultsPath, document);
  }
  document.state = 'RUNNING';
  document.startedAt ||= new Date().toISOString();
  await atomicWrite(resultsPath, document);
  for (const item of document.items) {
    const controlPath = path.join(runDirectory, 'control.json');
    const control = fs.existsSync(controlPath) ? JSON.parse(fs.readFileSync(controlPath, 'utf8')) : { action: 'run' };
    if (control.action === 'stop') {
      document.state = 'STOPPED_SAFELY';
      break;
    }
    if (item.status === 'SUCCESS' || item.saveAttempted === true) continue;
    if (command === 'resume' && options['retry-failed'] && item.status !== 'FAILED') continue;
    item.attempts = Number(item.attempts || 0) + 1;
    await wait(itemDelayMs);
    if (document.mode === 'dry-run') {
      item.status = 'MATCHED';
      item.editProductCodeVerified = item.productCode;
    } else if (item.productCode.includes('UNVERIFIED')) {
      item.status = 'SAVED_UNVERIFIED';
      item.saveAttempted = true;
      item.saveAttemptCount = 1;
      item.retryAllowed = false;
      item.manualActionRequired = true;
      item.errorMessage = '本地 fake：保存后证据不足';
      await atomicWrite(resultsPath, document);
      continue;
    } else if (item.productCode.includes('PREFAIL')) {
      item.status = 'FAILED_MANUAL';
      item.saveAttempted = false;
      item.saveAttemptCount = 0;
      item.retryAllowed = false;
      item.manualActionRequired = true;
      item.errorMessage = '本地 fake：保存前失败';
      await atomicWrite(resultsPath, document);
      continue;
    } else {
      item.status = 'SUCCESS';
      item.saveAttempted = true;
      item.saveAttemptCount = 1;
      item.editProductCodeVerified = item.productCode;
      item.preSaveProductCodeVerified = item.productCode;
      item.visualSimilarity = 1;
      item.visualSimilarityThreshold = 0.8;
      item.hashSimilarity = 1;
      item.normalizedLumaSimilarity = 1;
      item.afterImageUrl = `https://fake.invalid/${encodeURIComponent(item.productCode)}.jpg`;
    }
    item.updatedAt = new Date().toISOString();
    await atomicWrite(resultsPath, document);
  }
  if (document.state === 'RUNNING') {
    const needsAttention = document.items.some(
      (item) => item.status === 'SAVED_UNVERIFIED' || item.status === 'FAILED_MANUAL',
    );
    document.state = needsAttention ? 'COMPLETED_WITH_ATTENTION' : 'COMPLETED';
  }
  document.finishedAt = new Date().toISOString();
  await atomicWrite(resultsPath, document);
  fs.writeFileSync(path.join(runDirectory, 'results.csv'), 'productCode,status,saveAttempted\n' + document.items.map((item) => `${item.productCode},${item.status},${item.saveAttempted}`).join('\n') + '\n');
}

run().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
