import path from 'node:path';
import { mkdir } from 'node:fs/promises';
import {
  DEFAULT_PRODUCT_LIST_URL,
  SELECTORS,
} from '../constants.mjs';
import { decideExactMatch } from '../exact-match.mjs';
import { AuthenticationPauseError, SkipItemError } from '../errors.mjs';
import {
  DEFAULT_VISUAL_SIMILARITY_THRESHOLD,
  retryPostSaveVerification,
} from '../verification-model.mjs';
import { compareVisualContent } from '../visual-compare.mjs';

function safeFilePart(value) {
  return String(value).replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
}

function extractCssUrl(value) {
  if (!value || value === 'none') return '';
  const match = /^url\(["']?(.*?)["']?\)$/.exec(value.trim());
  if (match?.[1]) return match[1];
  return /^https?:\/\//i.test(value) ? value : '';
}

export class HotsnetAdapter {
  constructor(page, options = {}) {
    this.page = page;
    this.productListUrl = options.productListUrl ?? DEFAULT_PRODUCT_LIST_URL;
    this.screenshotDirectory = options.screenshotDirectory ?? '';
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.cdnRetryCount = options.cdnRetryCount ?? 4;
    this.cdnRetryDelayMs = options.cdnRetryDelayMs ?? 1_500;
    this.diagnostics = { navigationTimeouts: 0 };
  }

  recordNavigationError(error) {
    if (error?.name === 'TimeoutError' || /timeout/i.test(String(error?.message ?? ''))) {
      this.diagnostics.navigationTimeouts += 1;
    }
  }

  async open() {
    await this.page.goto(this.productListUrl, { waitUntil: 'domcontentloaded' });
  }

  async waitForInitialPageState(timeoutMs = 15_000) {
    const startedAt = Date.now();
    let lastState = await this.detectSecurityState();
    while (Date.now() - startedAt < timeoutMs) {
      lastState = await this.detectSecurityState();
      const searchInputCount = await this.page.locator(SELECTORS.searchInput).count();
      if (lastState.isLoginPage || searchInputCount === 1) return lastState;
      await this.page.waitForTimeout(250);
    }
    return lastState;
  }

  async detectSecurityState() {
    const url = this.page.url();
    const pathname = new URL(url).pathname;
    const title = await this.page.title().catch(() => '');
    const isLoginPage =
      /\/backend\/Login(?:\.html)?/i.test(pathname) || /Admin Login/i.test(title);
    const captchaCount = await this.page
      .locator(
        '.g-recaptcha:visible, .cf-turnstile:visible, iframe[src*="recaptcha"]:visible, iframe[src*="challenges.cloudflare.com"]:visible, [id*="captcha" i]:visible, [class*="captcha" i]:visible, input[placeholder*="verification code" i]:visible, input[placeholder*="验证码"]:visible, input[placeholder*="驗證碼"]:visible',
      )
      .count();
    return {
      isLoginPage,
      hasCaptcha: captchaCount > 0,
    };
  }

  async assertAuthenticated() {
    const state = await this.detectSecurityState();
    if (state.hasCaptcha) {
      throw new AuthenticationPauseError('检测到验证码，运行已暂停。');
    }
    if (state.isLoginPage) {
      throw new AuthenticationPauseError('登录已失效或仍在登录页，运行已暂停。');
    }
  }

  async waitForManualLogin(timeoutMs = 300_000) {
    const startedAt = Date.now();
    let redirectedToProductList = false;
    while (Date.now() - startedAt < timeoutMs) {
      const state = await this.detectSecurityState();
      if (!state.isLoginPage) {
        if (state.hasCaptcha) {
          throw new AuthenticationPauseError('登录后页面仍检测到验证码，未继续自动化。');
        }
        const searchInput = this.page.locator(SELECTORS.searchInput);
        if ((await searchInput.count()) === 1) return;
        if (!redirectedToProductList) {
          redirectedToProductList = true;
          await this.page.goto(this.productListUrl, { waitUntil: 'domcontentloaded' });
          continue;
        }
      }
      await this.page.waitForTimeout(1_000);
    }
    throw new AuthenticationPauseError('等待手动登录超时，运行已暂停。');
  }

  async gotoProductList() {
    if (!this.page.url().startsWith(this.productListUrl.split('?')[0])) {
      await this.page.goto(this.productListUrl, { waitUntil: 'domcontentloaded' });
    } else if (!this.page.url().includes('/backend/Product/productList')) {
      await this.page.goto(this.productListUrl, { waitUntil: 'domcontentloaded' });
    }
    await this.assertAuthenticated();
  }

  async searchProduct(productCode) {
    await this.page.goto(this.productListUrl, { waitUntil: 'domcontentloaded' });
    await this.assertAuthenticated();
    const searchInput = this.page.locator(SELECTORS.searchInput);
    if ((await searchInput.count()) !== 1) {
      throw new Error(`搜索框数量异常：${await searchInput.count()}`);
    }
    await searchInput.fill(productCode);
    const queryButton = this.page.getByRole('button', { name: '查詢', exact: true });
    const navigation = this.page
      .waitForURL((url) => url.searchParams.get('name') === productCode, {
        timeout: this.timeoutMs,
        waitUntil: 'domcontentloaded',
      })
      .catch((error) => {
        this.recordNavigationError(error);
        return null;
      });
    await queryButton.click();
    await navigation;
    await this.assertAuthenticated();
    return this.inspectCurrentSearchResults(productCode);
  }

  async inspectCurrentSearchResults(productCode) {
    const rows = this.page.locator(SELECTORS.productRows);
    const rowCount = await rows.count();
    const rowTexts = [];
    for (let index = 0; index < rowCount; index += 1) {
      rowTexts.push(await rows.nth(index).innerText());
    }
    const decision = decideExactMatch(rowTexts, productCode);
    return {
      ...decision,
      rowCount,
      rowTexts,
      row: decision.matched ? rows.nth(decision.index) : null,
    };
  }

  async openMatchedProduct(searchResult) {
    if (!searchResult?.matched || !searchResult.row) {
      throw new SkipItemError('搜索结果未精确匹配，禁止打开编辑页。');
    }
    const editButton = searchResult.row.locator(SELECTORS.editButton);
    if ((await editButton.count()) !== 1) {
      throw new SkipItemError(`编辑按钮数量异常：${await editButton.count()}`);
    }
    const navigation = this.page.waitForURL(/\/backend\/Product\/edit_productList\//, {
      timeout: this.timeoutMs,
      waitUntil: 'domcontentloaded',
    }).catch((error) => {
      this.recordNavigationError(error);
      throw error;
    });
    await editButton.click();
    await navigation;
    await this.assertAuthenticated();
  }

  async readEditProductCode() {
    const inputs = this.page.locator(SELECTORS.editProductCode);
    const count = await inputs.count();
    const values = [];
    for (let index = 0; index < count; index += 1) {
      values.push((await inputs.nth(index).inputValue()).trim());
    }
    return { count, values };
  }

  async assertEditProductCode(productCode) {
    const identity = await this.readEditProductCode();
    if (identity.count !== 1 || identity.values[0] !== productCode) {
      throw new SkipItemError(
        `编辑页商品编号不一致：预期 ${productCode}，实际 ${identity.values.join(', ') || '(空)'}`,
        'PRODUCT_CODE_MISMATCH',
      );
    }
    return identity.values[0];
  }

  async assertMainImageInput() {
    const input = this.page.locator(SELECTORS.mainImageInput);
    const count = await input.count();
    if (count !== 1 || !(await input.isVisible())) {
      throw new SkipItemError(`主图文件输入框数量或可见性异常：count=${count}`);
    }
    return input;
  }

  async getCurrentEditImageUrl() {
    const input = await this.assertMainImageInput();
    return input.evaluate((element) => {
      const scope = element.parentElement;
      if (!scope) return '';
      for (const candidate of scope.querySelectorAll('*')) {
        const background = getComputedStyle(candidate).backgroundImage;
        if (background && background !== 'none') return background;
      }
      const image = scope.querySelector('img');
      return image?.currentSrc || image?.src || '';
    }).then(extractCssUrl);
  }

  async bindMainImage(imagePath) {
    const input = await this.assertMainImageInput();
    await input.setInputFiles(imagePath);
    return input.evaluate((element) => ({
      files: Array.from(element.files ?? []).map((file) => ({
        name: file.name,
        size: file.size,
        type: file.type,
      })),
      value: element.value,
    }));
  }

  async saveOnce() {
    let dialogResult = null;
    let resolveDialog;
    const dialogPromise = new Promise((resolve) => {
      resolveDialog = resolve;
    });
    const handler = async (dialog) => {
      const message = dialog.message();
      const exactConfirm =
        dialog.type() === 'confirm' && message.trim() === SELECTORS.expectedConfirmText;
      if (exactConfirm) {
        await dialog.accept();
        dialogResult = { accepted: true, message };
      } else {
        await dialog.dismiss();
        dialogResult = {
          accepted: false,
          message,
          type: dialog.type(),
        };
      }
      resolveDialog(dialogResult);
    };
    this.page.once('dialog', handler);

    const saveButton = this.page.getByRole('button', {
      name: SELECTORS.saveButtonText,
      exact: true,
    });
    if ((await saveButton.count()) !== 1) {
      this.page.off('dialog', handler);
      throw new Error(`保存按钮数量异常：${await saveButton.count()}`);
    }

    const navigation = this.page.waitForURL(/\/backend\/Product\/productList/, {
      timeout: this.timeoutMs,
      waitUntil: 'domcontentloaded',
    }).catch((error) => {
      this.recordNavigationError(error);
      throw error;
    });
    await saveButton.click();
    const observedDialog = await Promise.race([
      dialogPromise,
      this.page.waitForTimeout(5_000).then(() => null),
    ]);
    if (!observedDialog) {
      this.page.off('dialog', handler);
      throw new Error('保存时没有出现预期确认框，未继续推断保存结果。');
    }
    if (!observedDialog.accepted) {
      throw new Error(`遇到非预期弹窗，已拒绝：${observedDialog.message}`);
    }
    await navigation;
    await this.assertAuthenticated();
    const successTextObserved = await this.page
      .getByText(SELECTORS.successText, { exact: true })
      .waitFor({ state: 'visible', timeout: 2_000 })
      .then(() => true)
      .catch(() => false);
    return {
      ...dialogResult,
      successTextObserved,
      returnedToProductList: this.page.url().includes('/backend/Product/productList'),
      productListUrl: this.page.url(),
    };
  }

  async getListImageUrl(row) {
    const background = await row.evaluate((element) => {
      for (const candidate of element.querySelectorAll('*')) {
        const value = getComputedStyle(candidate).backgroundImage;
        if (value && value !== 'none') return value;
      }
      const image = element.querySelector('img');
      return image?.currentSrc || image?.src || '';
    });
    return extractCssUrl(background);
  }

  async inspectImageLoad(imageUrl) {
    if (!imageUrl) return { complete: false, naturalWidth: 0, naturalHeight: 0 };
    return this.page.evaluate(
      (url) =>
        new Promise((resolve) => {
          const image = new Image();
          const timeout = setTimeout(
            () => resolve({ complete: image.complete, naturalWidth: 0, naturalHeight: 0 }),
            10_000,
          );
          image.onload = () => {
            clearTimeout(timeout);
            resolve({
              complete: image.complete,
              naturalWidth: image.naturalWidth,
              naturalHeight: image.naturalHeight,
            });
          };
          image.onerror = () => {
            clearTimeout(timeout);
            resolve({ complete: image.complete, naturalWidth: 0, naturalHeight: 0 });
          };
          image.src = `${url}${url.includes('?') ? '&' : '?'}verify=${Date.now()}`;
        }),
      imageUrl,
    );
  }

  async captureListImage(row, productCode, attempt) {
    const descendants = row.locator('*');
    const targetMetadata = await descendants.evaluateAll((elements) => {
      for (let index = 0; index < elements.length; index += 1) {
        const background = getComputedStyle(elements[index]).backgroundImage;
        if (background && background !== 'none') {
          return { index, source: 'background', value: background };
        }
      }
      for (let index = 0; index < elements.length; index += 1) {
        if (elements[index] instanceof HTMLImageElement) {
          return {
            index,
            source: 'img',
            value: elements[index].currentSrc || elements[index].src || '',
          };
        }
      }
      return { index: -1, source: '', value: '' };
    });
    const imageUrl = extractCssUrl(targetMetadata.value);
    const load = await this.inspectImageLoad(imageUrl);
    let verificationScreenshotPath = '';
    if (targetMetadata.index >= 0 && this.screenshotDirectory) {
      await mkdir(this.screenshotDirectory, { recursive: true });
      verificationScreenshotPath = path.join(
        this.screenshotDirectory,
        `${safeFilePart(productCode)}-post-save-attempt-${attempt}-${Date.now()}.png`,
      );
      await descendants
        .nth(targetMetadata.index)
        .screenshot({ path: verificationScreenshotPath })
        .catch(() => {
          verificationScreenshotPath = '';
        });
    }
    return {
      imageUrl,
      imageSource: targetMetadata.source,
      imageComplete: load.complete,
      naturalWidth: load.naturalWidth,
      naturalHeight: load.naturalHeight,
      verificationScreenshotPath,
    };
  }

  async verifySavedImage(productCode, beforeImageUrl, localImagePath, saveEvidence = {}) {
    return retryPostSaveVerification(
      async (attempt) => {
        const result = await this.searchProduct(productCode);
        if (!result.matched) {
          return {
            listMatched: false,
            searchReason: result.reason,
            nonRetryable: true,
            successTextObserved: saveEvidence.successTextObserved,
          };
        }

        const imageEvidence = await this.captureListImage(result.row, productCode, attempt);
        let visual = {};
        if (
          imageEvidence.imageUrl &&
          imageEvidence.imageComplete &&
          imageEvidence.naturalWidth > 0
        ) {
          try {
            const response = await this.page.request.get(imageEvidence.imageUrl, {
              timeout: 15_000,
              headers: {
                'cache-control': 'no-cache',
                referer: this.page.url(),
              },
            });
            if (!response.ok()) throw new Error(`图片 GET HTTP ${response.status()}`);
            const remoteBody = await response.body();
            visual = await compareVisualContent(localImagePath, remoteBody, {
              threshold: DEFAULT_VISUAL_SIMILARITY_THRESHOLD,
            });
            visual.remoteFetched = true;
            visual.responseStatus = response.status();
            visual.responseContentType = response.headers()['content-type'] ?? '';
            visual.remoteBytes = remoteBody.length;
          } catch (error) {
            visual = { remoteFetched: false, visualComparisonError: error.message };
          }
        }

        return {
          listMatched: true,
          successTextObserved: saveEvidence.successTextObserved,
          beforeImageUrl,
          imageUrl: imageEvidence.imageUrl,
          urlChanged: beforeImageUrl ? imageEvidence.imageUrl !== beforeImageUrl : null,
          imageComplete: imageEvidence.imageComplete,
          naturalWidth: imageEvidence.naturalWidth,
          naturalHeight: imageEvidence.naturalHeight,
          imageSource: imageEvidence.imageSource,
          verificationScreenshotPath: imageEvidence.verificationScreenshotPath,
          visualSimilarity: visual.visualSimilarity,
          hashSimilarity: visual.hashSimilarity,
          normalizedLumaSimilarity: visual.normalizedLumaSimilarity,
          localPerceptualHash: visual.localPerceptualHash,
          remotePerceptualHash: visual.remotePerceptualHash,
          visualComparisonError: visual.visualComparisonError,
          remoteFetched: visual.remoteFetched,
          responseStatus: visual.responseStatus,
          responseContentType: visual.responseContentType,
          remoteBytes: visual.remoteBytes,
        };
      },
      {
        attempts: this.cdnRetryCount,
        delayMs: this.cdnRetryDelayMs,
        visualSimilarityThreshold: DEFAULT_VISUAL_SIMILARITY_THRESHOLD,
        wait: (milliseconds) => this.page.waitForTimeout(milliseconds),
      },
    );
  }

  async screenshot(productCode, label) {
    if (!this.screenshotDirectory) return '';
    await mkdir(this.screenshotDirectory, { recursive: true });
    const fileName = `${safeFilePart(productCode)}-${safeFilePart(label)}-${Date.now()}.png`;
    const screenshotPath = path.join(this.screenshotDirectory, fileName);
    await this.page.screenshot({ path: screenshotPath, fullPage: true });
    return screenshotPath;
  }
}
