import fs from 'fs';
import {
  ensureGoogleSheetsAppDataDir,
  getGoogleSheetsTokenPath,
} from './config';

export interface GoogleSheetsTokenSet {
  accessToken: string;
  refreshToken: string;
  expiryDate: number;
  scope: string;
  tokenType: string;
  email?: string;
}

export function readTokens(): GoogleSheetsTokenSet | null {
  const file = getGoogleSheetsTokenPath();
  if (!fs.existsSync(file)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as GoogleSheetsTokenSet;
    if (!parsed.accessToken || !parsed.refreshToken) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function writeTokens(tokens: GoogleSheetsTokenSet): void {
  ensureGoogleSheetsAppDataDir();
  const file = getGoogleSheetsTokenPath();
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(tokens, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
}

export function clearTokens(): void {
  const file = getGoogleSheetsTokenPath();
  if (fs.existsSync(file)) fs.unlinkSync(file);
}

export function hasStoredTokens(): boolean {
  return readTokens() !== null;
}
