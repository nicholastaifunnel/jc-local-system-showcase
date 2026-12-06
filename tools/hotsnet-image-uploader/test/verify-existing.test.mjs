import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { once } from 'node:events';
import sharp from 'sharp';
import { chromium } from 'playwright';
import { HotsnetReadOnlyVerifier } from '../src/adapters/hotsnet-readonly-verifier.mjs';
import { VerificationStore } from '../src/verification-store.mjs';
import { runExistingVerification } from '../src/verify-existing-runner.mjs';

const testDirectory = path.dirname(fileURLToPath(import.meta.url));

test('专用只读 adapter 不包含编辑、选图、保存或内部保存接口动作', async () => {
  const source = await readFile(
    path.join(testDirectory, '..', 'src', 'adapters', 'hotsnet-readonly-verifier.mjs'),
    'utf8',
  );
  for (const forbidden of ['setInputFiles', '编辑储存', 'goodsStockEditSave', 'openMatchedProduct']) {
    assert.equal(source.includes(forbidden), false, `只读 adapter 不应包含 ${forbidden}`);
  }
});

test('fixture 只读验证取得列表图并通过视觉比较，不进入编辑页或保存', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'hotsnet-readonly-'));
  const browser = await chromium.launch({ headless: true });
  let server;
  try {
    const localImagePath = path.join(directory, 'A6103.jpg');
    const image = await sharp({
      create: { width: 80, height: 80, channels: 3, background: '#9a3412' },
    }).jpeg().toBuffer();
    await writeFile(localImagePath, image);
    server = createServer((request, response) => {
      response.writeHead(200, { 'content-type': 'image/jpeg' });
      response.end(image);
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const remoteUrl = `http://127.0.0.1:${server.address().port}/before.jpg`;
    const page = await browser.newPage();
    await page.setContent(
      (await readFile(path.join(testDirectory, 'fixtures', 'hotsnet-mock.html'), 'utf8'))
        .replace('https://cdn.example.test/before.jpg', remoteUrl),
    );
    const verifier = new HotsnetReadOnlyVerifier(page, {
      productListUrl: page.url(),
      screenshotDirectory: path.join(directory, 'screenshots'),
      cdnRetryCount: 1,
    });
    verifier.searchProduct = async (productCode) => {
      await page.locator('input[name="txtProdName"]').fill(productCode);
      await page.getByRole('button', { name: '查詢', exact: true }).click();
      const row = page.locator('tbody tr:has(button[title="编辑"])');
      return { matched: true, rowCount: 1, rowText: await row.innerText(), row };
    };
    const result = await verifier.verifyExisting('A6103', localImagePath);
    assert.equal(result.status, 'PASS');
    assert.equal(result.remoteFetched, true);
    assert.equal(result.complete, true);
    assert.ok(result.naturalWidth > 0);
    assert.ok(result.visualSimilarity >= result.threshold);
    assert.equal(await page.evaluate(() => window.editClickCount), 0);
    assert.equal(await page.evaluate(() => window.saveClickCount), 0);
  } finally {
    if (server) server.close();
    await browser.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('独立验证记录逐件保存，并在首个 FAILED 后停止', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'hotsnet-verification-store-'));
  try {
    const items = [
      { productCode: 'A1', imagePath: 'A1.jpg' },
      { productCode: 'A2', imagePath: 'A2.jpg' },
    ];
    const store = await VerificationStore.create({
      runtimeRoot: directory,
      sourceManifest: 'manifest.csv',
      items,
    });
    const calls = [];
    const verifier = {
      async verifyExisting(productCode) {
        calls.push(productCode);
        return { status: 'FAILED', errorMessage: '测试停止' };
      },
    };
    const result = await runExistingVerification({ verifier, store, items });
    assert.equal(result.state, 'STOPPED_ON_FAILURE');
    assert.deepEqual(calls, ['A1']);
    assert.equal(result.items[0].status, 'FAILED');
    assert.equal(result.items[1].status, 'PENDING');
    const persisted = JSON.parse(await readFile(store.jsonPath, 'utf8'));
    assert.equal(persisted.safety.productionWrite, false);
    assert.equal(persisted.safety.enteredEditPage, false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('集成层可指定稳定 verificationId，且已有记录禁止覆盖', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'hotsnet-fixed-verification-'));
  try {
    const options = {
      runtimeRoot: directory,
      sourceManifest: 'manifest.csv',
      items: [{ productCode: 'A1', imagePath: 'A1.jpg' }],
      verificationId: 'verify-fixed-001',
    };
    const store = await VerificationStore.create(options);
    assert.equal(store.document.verificationId, 'verify-fixed-001');
    await assert.rejects(() => VerificationStore.create(options), /禁止覆盖/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
