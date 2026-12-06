import path from 'node:path';
import { mkdir } from 'node:fs/promises';
import { DEFAULT_PRODUCT_LIST_URL, SELECTORS } from '../constants.mjs';
import { decideExactMatch } from '../exact-match.mjs';
import { AuthenticationPauseError } from '../errors.mjs';
import { DEFAULT_VISUAL_SIMILARITY_THRESHOLD } from '../verification-model.mjs';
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

export class HotsnetReadOnlyVerifier {
  constructor(page, options = {}) {
    this.page = page;
    this.productListUrl = options.productListUrl ?? DEFAULT_PRODUCT_LIST_URL;
    this.screenshotDirectory = options.screenshotDirectory ?? '';
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.cdnRetryCount = options.cdnRetryCount ?? 4;
    this.cdnRetryDelayMs = options.cdnRetryDelayMs ?? 1_500;
    this.visualSimilarityThreshold =
      options.visualSimilarityThreshold ?? DEFAULT_VISUAL_SIMILARITY_THRESHOLD;
    this.unexpectedDialogs = [];
    this.page.on('dialog', async (dialog) => {
      this.unexpectedDialogs.push({ type: dialog.type(), message: dialog.message() });
      await dialog.dismiss().catch(() => {});
    });
  }

  async open() {
    await this.page.goto(this.productListUrl, { waitUntil: 'domcontentloaded' });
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
    return { isLoginPage, hasCaptcha: captchaCount > 0 };
  }

  async waitForInitialPageState(timeoutMs = 15_000) {
    const startedAt = Date.now();
    let state = await this.detectSecurityState();
    while (Date.now() - startedAt < timeoutMs) {
      state = await this.detectSecurityState();
      if (state.isLoginPage || (await this.page.locator(SELECTORS.searchInput).count()) === 1) {
        return state;
      }
      await this.page.waitForTimeout(250);
    }
    return state;
  }

  async assertAuthenticated() {
    const state = await this.detectSecurityState();
    if (state.hasCaptcha) throw new AuthenticationPauseError('检测到验证码，只读验证已停止。');
    if (state.isLoginPage) throw new AuthenticationPauseError('登录已失效，只读验证已停止。');
  }

  async waitForManualLogin(timeoutMs = 300_000) {
    const startedAt = Date.now();
    let redirected = false;
    while (Date.now() - startedAt < timeoutMs) {
      const state = await this.detectSecurityState();
      if (!state.isLoginPage) {
        if (state.hasCaptcha) {
          throw new AuthenticationPauseError('登录后仍检测到验证码，只读验证已停止。');
        }
        if ((await this.page.locator(SELECTORS.searchInput).count()) === 1) return;
        if (!redirected) {
          redirected = true;
          await this.page.goto(this.productListUrl, { waitUntil: 'domcontentloaded' });
          continue;
        }
      }
      await this.page.waitForTimeout(1_000);
    }
    throw new AuthenticationPauseError('等待手动登录超时，只读验证已停止。');
  }

  assertNoUnexpectedDialog() {
    if (this.unexpectedDialogs.length > 0) {
      const latest = this.unexpectedDialogs.at(-1);
      throw new Error(`只读流程出现意外弹窗，已拒绝：${latest.type} ${latest.message}`);
    }
  }

  async searchProduct(productCode) {
    await this.page.goto(this.productListUrl, { waitUntil: 'domcontentloaded' });
    await this.assertAuthenticated();
    const input = this.page.locator(SELECTORS.searchInput);
    if ((await input.count()) !== 1) throw new Error(`搜索框数量异常：${await input.count()}`);
    await input.fill(productCode);
    const button = this.page.getByRole('button', { name: '查詢', exact: true });
    if ((await button.count()) !== 1) throw new Error(`查询按钮数量异常：${await button.count()}`);
    const navigation = this.page
      .waitForURL((url) => url.searchParams.get('name') === productCode, {
        timeout: this.timeoutMs,
        waitUntil: 'domcontentloaded',
      })
      .catch(() => null);
    await button.click();
    await navigation;
    this.assertNoUnexpectedDialog();
    await this.assertAuthenticated();

    const rows = this.page.locator(SELECTORS.productRows);
    const rowCount = await rows.count();
    const rowTexts = [];
    for (let index = 0; index < rowCount; index += 1) rowTexts.push(await rows.nth(index).innerText());
    const decision = decideExactMatch(rowTexts, productCode);
    return {
      ...decision,
      rowCount,
      rowText: decision.matched ? rowTexts[decision.index] : '',
      row: decision.matched ? rows.nth(decision.index) : null,
    };
  }

  async inspectRowImage(row, productCode, attempt) {
    const candidates = row.locator('img, *');
    const metadata = await candidates.evaluateAll((elements) => {
      const imageIndex = elements.findIndex(
        (element) =>
          element instanceof HTMLImageElement &&
          Boolean(element.currentSrc || element.src),
      );
      if (imageIndex >= 0) {
        const image = elements[imageIndex];
        return {
          index: imageIndex,
          source: 'img',
          value: image.currentSrc || image.src,
          complete: image.complete,
          naturalWidth: image.naturalWidth,
          naturalHeight: image.naturalHeight,
        };
      }
      for (let index = 0; index < elements.length; index += 1) {
        const background = getComputedStyle(elements[index]).backgroundImage;
        if (background && background !== 'none' && /https?:\/\//i.test(background)) {
          return { index, source: 'background', value: background };
        }
      }
      return { index: -1, source: '', value: '' };
    });
    const remoteImageUrl = extractCssUrl(metadata.value);
    let load = {
      complete: metadata.complete === true,
      naturalWidth: Number(metadata.naturalWidth ?? 0),
      naturalHeight: Number(metadata.naturalHeight ?? 0),
    };
    if (metadata.source === 'background' && remoteImageUrl) {
      load = await this.page.evaluate(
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
        remoteImageUrl,
      );
    }

    let screenshotPath = '';
    if (metadata.index >= 0 && this.screenshotDirectory) {
      await mkdir(this.screenshotDirectory, { recursive: true });
      screenshotPath = path.join(
        this.screenshotDirectory,
        `${safeFilePart(productCode)}-readonly-attempt-${attempt}-${Date.now()}.png`,
      );
      await candidates.nth(metadata.index).screenshot({ path: screenshotPath }).catch(() => {
        screenshotPath = '';
      });
    }
    return {
      remoteImageUrl,
      imageSource: metadata.source,
      complete: load.complete,
      naturalWidth: load.naturalWidth,
      naturalHeight: load.naturalHeight,
      screenshotPath,
    };
  }

  async fetchRemoteImage(remoteImageUrl) {
    const response = await this.page.request.get(remoteImageUrl, {
      timeout: 15_000,
      headers: {
        'cache-control': 'no-cache',
        referer: this.page.url(),
      },
    });
    const responseStatus = response.status();
    const responseContentType = response.headers()['content-type'] ?? '';
    if (!response.ok()) throw new Error(`图片 GET HTTP ${responseStatus}`);
    const body = await response.body();
    return {
      body,
      remoteFetched: true,
      responseStatus,
      responseContentType,
      remoteBytes: body.length,
    };
  }

  async verifyExisting(productCode, localImagePath) {
    let lastEvidence = null;
    for (let attempt = 1; attempt <= this.cdnRetryCount; attempt += 1) {
      const search = await this.searchProduct(productCode);
      if (!search.matched) {
        return {
          productCode,
          status: 'FAILED',
          errorMessage: `搜索结果未唯一精确匹配：${search.reason}，rowCount=${search.rowCount}`,
          exactMatch: false,
          rowCount: search.rowCount,
          verificationAttempts: attempt,
        };
      }

      const image = await this.inspectRowImage(search.row, productCode, attempt);
      lastEvidence = {
        productCode,
        exactMatch: true,
        rowCount: search.rowCount,
        rowText: search.rowText,
        ...image,
        remoteFetched: false,
        verificationAttempts: attempt,
        threshold: this.visualSimilarityThreshold,
      };
      if (image.remoteImageUrl && image.complete && image.naturalWidth > 0) {
        try {
          const fetched = await this.fetchRemoteImage(image.remoteImageUrl);
          const visual = await compareVisualContent(localImagePath, fetched.body, {
            threshold: this.visualSimilarityThreshold,
          });
          lastEvidence = {
            ...lastEvidence,
            remoteFetched: fetched.remoteFetched,
            responseStatus: fetched.responseStatus,
            responseContentType: fetched.responseContentType,
            remoteBytes: fetched.remoteBytes,
            hashSimilarity: visual.hashSimilarity,
            normalizedLumaSimilarity: visual.normalizedLumaSimilarity,
            visualSimilarity: visual.visualSimilarity,
            threshold: visual.threshold,
            localPerceptualHash: visual.localPerceptualHash,
            remotePerceptualHash: visual.remotePerceptualHash,
          };
          if (visual.matched) {
            return { ...lastEvidence, status: 'PASS', errorMessage: '' };
          }
          lastEvidence.errorMessage = '远端主图与本地图片的视觉相似度低于门槛。';
        } catch (error) {
          lastEvidence.errorMessage = `远端图片读取或视觉比较失败：${error.message}`;
        }
      } else {
        lastEvidence.errorMessage = '主图 URL 为空或图片未成功加载。';
      }
      if (attempt < this.cdnRetryCount) await this.page.waitForTimeout(this.cdnRetryDelayMs);
    }
    return { ...lastEvidence, status: 'FAILED' };
  }
}
