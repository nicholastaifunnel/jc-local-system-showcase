import fs from 'fs';
import os from 'os';
import path from 'path';

export interface GoogleSheetsOAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export interface GoogleSheetsLocalSettings {
  spreadsheetUrl: string;
  spreadsheetId: string;
  spreadsheetTitle: string;
  connectedEmail: string;
  authMode?: 'oauth' | 'service_account';
  updatedAt: string;
}

function defaultAppDataRoot(): string {
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA?.trim();
    if (local) return path.join(local, 'JC Local System', 'google-sheets');
  }
  return path.join(os.homedir(), '.jc-local-system', 'google-sheets');
}

/** Repo-external app data directory; overridable for tests. */
export function getGoogleSheetsAppDataDir(): string {
  const override = process.env.GOOGLE_SHEETS_APP_DATA_DIR?.trim();
  return override ? path.resolve(override) : defaultAppDataRoot();
}

export function ensureGoogleSheetsAppDataDir(): string {
  const dir = getGoogleSheetsAppDataDir();
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getGoogleSheetsTokenPath(): string {
  return path.join(getGoogleSheetsAppDataDir(), 'oauth-tokens.json');
}

export function getGoogleSheetsSettingsPath(): string {
  return path.join(getGoogleSheetsAppDataDir(), 'settings.json');
}

export function getGoogleSheetsOAuthConfig(): GoogleSheetsOAuthConfig | null {
  const clientId = process.env.GOOGLE_SHEETS_CLIENT_ID?.trim() ?? '';
  const clientSecret = process.env.GOOGLE_SHEETS_CLIENT_SECRET?.trim() ?? '';
  const redirectUri = process.env.GOOGLE_SHEETS_REDIRECT_URI?.trim()
    || 'http://localhost:3847/api/google-sheets/oauth/callback';
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret, redirectUri };
}

export function isGoogleSheetsOAuthConfigured(): boolean {
  return getGoogleSheetsOAuthConfig() !== null;
}

export function isGoogleSheetsFakeMode(): boolean {
  return process.env.GOOGLE_SHEETS_FAKE === '1' || process.env.GOOGLE_SHEETS_FAKE === 'true';
}

export function readLocalSettings(): GoogleSheetsLocalSettings | null {
  const file = getGoogleSheetsSettingsPath();
  if (!fs.existsSync(file)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as GoogleSheetsLocalSettings;
    if (!parsed.spreadsheetId) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function writeLocalSettings(settings: GoogleSheetsLocalSettings): void {
  ensureGoogleSheetsAppDataDir();
  const file = getGoogleSheetsSettingsPath();
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(settings, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
}

export function clearLocalSettings(): void {
  const file = getGoogleSheetsSettingsPath();
  if (fs.existsSync(file)) fs.unlinkSync(file);
}
