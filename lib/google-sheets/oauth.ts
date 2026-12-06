import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  ensureGoogleSheetsAppDataDir,
  getGoogleSheetsAppDataDir,
  getGoogleSheetsOAuthConfig,
  isGoogleSheetsFakeMode,
} from './config';
import { clearTokens, readTokens, writeTokens, type GoogleSheetsTokenSet } from './token-store';

const SCOPES = [
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/userinfo.email',
].join(' ');

interface OAuthStateRecord {
  state: string;
  createdAt: number;
}

function stateFilePath(): string {
  return path.join(getGoogleSheetsAppDataDir(), 'oauth-state.json');
}

export function createOAuthState(): string {
  ensureGoogleSheetsAppDataDir();
  const state = crypto.randomBytes(24).toString('hex');
  const record: OAuthStateRecord = { state, createdAt: Date.now() };
  fs.writeFileSync(stateFilePath(), `${JSON.stringify(record)}\n`, 'utf8');
  return state;
}

export function consumeOAuthState(state: string): boolean {
  const file = stateFilePath();
  if (!fs.existsSync(file)) return false;
  try {
    const record = JSON.parse(fs.readFileSync(file, 'utf8')) as OAuthStateRecord;
    fs.unlinkSync(file);
    if (!record.state || record.state !== state) return false;
    if (Date.now() - record.createdAt > 15 * 60 * 1000) return false;
    return true;
  } catch {
    return false;
  }
}

export function buildGoogleAuthorizationUrl(): { url: string; state: string } {
  const config = getGoogleSheetsOAuthConfig();
  if (!config) throw new Error('尚未配置 Google Sheets OAuth（缺少 CLIENT_ID / CLIENT_SECRET）');
  const state = createOAuthState();
  if (isGoogleSheetsFakeMode()) {
    return {
      state,
      url: `http://localhost:3847/api/google-sheets/oauth/callback?code=fake-code&state=${state}`,
    };
  }
  const params = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: 'code',
    scope: SCOPES,
    access_type: 'offline',
    prompt: 'consent',
    state,
  });
  return {
    state,
    url: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`,
  };
}

export async function exchangeAuthorizationCode(code: string): Promise<GoogleSheetsTokenSet> {
  if (isGoogleSheetsFakeMode()) {
    const tokens: GoogleSheetsTokenSet = {
      accessToken: 'fake-access-token',
      refreshToken: 'fake-refresh-token',
      expiryDate: Date.now() + 3600_000,
      scope: SCOPES,
      tokenType: 'Bearer',
      email: 'fake-user@example.com',
    };
    writeTokens(tokens);
    return tokens;
  }
  const config = getGoogleSheetsOAuthConfig();
  if (!config) throw new Error('尚未配置 Google Sheets OAuth');
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: config.clientId,
      client_secret: config.clientSecret,
      redirect_uri: config.redirectUri,
      grant_type: 'authorization_code',
    }),
  });
  const body = await response.json() as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    scope?: string;
    token_type?: string;
    error?: string;
    error_description?: string;
  };
  if (!response.ok || !body.access_token) {
    throw new Error('Google 授权失败，请重新连接');
  }
  const existing = readTokens();
  const tokens: GoogleSheetsTokenSet = {
    accessToken: body.access_token,
    refreshToken: body.refresh_token || existing?.refreshToken || '',
    expiryDate: Date.now() + (body.expires_in ?? 3600) * 1000,
    scope: body.scope || SCOPES,
    tokenType: body.token_type || 'Bearer',
  };
  if (!tokens.refreshToken) throw new Error('未取得 refresh token，请重新授权并勾选 offline access');
  try {
    const me = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
      headers: { Authorization: `Bearer ${tokens.accessToken}` },
    });
    if (me.ok) {
      const profile = await me.json() as { email?: string };
      if (profile.email) tokens.email = profile.email;
    }
  } catch {
    // email is optional display info
  }
  writeTokens(tokens);
  return tokens;
}

export async function getValidAccessToken(): Promise<string> {
  if (isGoogleSheetsFakeMode()) {
    const tokens = readTokens();
    if (!tokens) throw new Error('Google 尚未连接');
    return tokens.accessToken;
  }
  const tokens = readTokens();
  if (!tokens) throw new Error('Google 尚未连接');
  if (tokens.expiryDate > Date.now() + 60_000) return tokens.accessToken;
  const config = getGoogleSheetsOAuthConfig();
  if (!config) throw new Error('尚未配置 Google Sheets OAuth');
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      refresh_token: tokens.refreshToken,
      grant_type: 'refresh_token',
    }),
  });
  const body = await response.json() as {
    access_token?: string;
    expires_in?: number;
    token_type?: string;
  };
  if (!response.ok || !body.access_token) {
    clearTokens();
    throw new Error('Google 授权已失效，请重新连接');
  }
  const next: GoogleSheetsTokenSet = {
    ...tokens,
    accessToken: body.access_token,
    expiryDate: Date.now() + (body.expires_in ?? 3600) * 1000,
    tokenType: body.token_type || tokens.tokenType,
  };
  writeTokens(next);
  return next.accessToken;
}

export function disconnectGoogleAccount(): void {
  clearTokens();
}
