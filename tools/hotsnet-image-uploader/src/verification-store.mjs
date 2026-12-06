import { access, mkdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

function csvEscape(value) {
  const text = String(value ?? '');
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function createVerificationId() {
  const timestamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  return `${timestamp}-${Math.random().toString(36).slice(2, 8)}`;
}

async function atomicWrite(filePath, content) {
  const temporaryPath = `${filePath}.tmp`;
  await writeFile(temporaryPath, content, 'utf8');
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rename(temporaryPath, filePath);
      return;
    } catch (error) {
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || attempt >= 20) throw error;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
}

export class VerificationStore {
  constructor(runtimeRoot, document) {
    this.document = document;
    this.verificationDirectory = path.join(
      path.resolve(runtimeRoot),
      'verifications',
      document.verificationId,
    );
    this.jsonPath = path.join(this.verificationDirectory, 'verification.json');
    this.csvPath = path.join(this.verificationDirectory, 'verification.csv');
    this.screenshotDirectory = path.join(this.verificationDirectory, 'screenshots');
  }

  static async create({ runtimeRoot, sourceManifest, items, verificationId }) {
    const now = new Date().toISOString();
    const document = {
      schemaVersion: 1,
      verificationId: verificationId ?? createVerificationId(),
      mode: 'READ_ONLY_EXISTING_IMAGE_VERIFICATION',
      state: 'CREATED',
      createdAt: now,
      updatedAt: now,
      sourceManifest,
      safety: {
        enteredEditPage: false,
        setInputFilesCalled: false,
        saveClicked: false,
        saveDialogAccepted: false,
        productionWrite: false,
      },
      items: items.map((item) => ({
        productCode: item.productCode,
        imagePath: item.imagePath,
        status: 'PENDING',
        errorMessage: '',
      })),
    };
    const store = new VerificationStore(runtimeRoot, document);
    await access(store.jsonPath)
      .then(() => {
        throw new Error(`verificationId 已存在，禁止覆盖：${document.verificationId}`);
      })
      .catch((error) => {
        if (error.code !== 'ENOENT') throw error;
      });
    await store.save();
    return store;
  }

  async updateRun(patch) {
    Object.assign(this.document, patch);
    await this.save();
  }

  async updateItem(productCode, patch) {
    const index = this.document.items.findIndex((item) => item.productCode === productCode);
    if (index < 0) throw new Error(`找不到只读验证项目：${productCode}`);
    this.document.items[index] = {
      ...this.document.items[index],
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    await this.save();
  }

  async save() {
    this.document.updatedAt = new Date().toISOString();
    await mkdir(this.screenshotDirectory, { recursive: true });
    await atomicWrite(this.jsonPath, `${JSON.stringify(this.document, null, 2)}\n`);
    await atomicWrite(this.csvPath, this.toCsv());
  }

  toCsv() {
    const headers = [
      'productCode', 'imagePath', 'status', 'errorMessage', 'exactMatch', 'rowCount',
      'remoteImageUrl', 'imageSource', 'complete', 'naturalWidth', 'naturalHeight',
      'screenshotPath', 'remoteFetched', 'responseStatus', 'responseContentType',
      'remoteBytes', 'hashSimilarity', 'normalizedLumaSimilarity', 'visualSimilarity',
      'threshold', 'localPerceptualHash', 'remotePerceptualHash',
      'verificationAttempts', 'verifiedAt', 'updatedAt',
    ];
    const lines = [headers.join(',')];
    for (const item of this.document.items) {
      lines.push(headers.map((header) => csvEscape(item[header])).join(','));
    }
    return `${lines.join('\n')}\n`;
  }
}
