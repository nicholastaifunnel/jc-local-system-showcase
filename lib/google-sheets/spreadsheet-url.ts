const SPREADSHEET_ID_RE = /^[a-zA-Z0-9-_]{20,200}$/;

export interface ParsedSpreadsheetUrl {
  spreadsheetId: string;
  canonicalUrl: string;
}

/**
 * Accept only legitimate Google Spreadsheet links and extract spreadsheetId safely.
 */
export function parseGoogleSpreadsheetUrl(raw: unknown): ParsedSpreadsheetUrl {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new Error('请提供 Google Sheets 链接');
  }
  const trimmed = raw.trim();
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error('Google Sheets 链接无效');
  }
  if (url.protocol !== 'https:') {
    throw new Error('Google Sheets 链接必须使用 https');
  }
  const host = url.hostname.toLowerCase();
  if (host !== 'docs.google.com' && host !== 'sheets.google.com') {
    throw new Error('只接受 Google Sheets 官方链接');
  }
  // https://docs.google.com/spreadsheets/d/{id}/edit...
  const match = url.pathname.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (!match) {
    throw new Error('无法从链接解析 Spreadsheet ID');
  }
  const spreadsheetId = match[1];
  if (!SPREADSHEET_ID_RE.test(spreadsheetId)) {
    throw new Error('Spreadsheet ID 无效');
  }
  if (spreadsheetId.includes('..') || spreadsheetId.includes('/') || spreadsheetId.includes('\\')) {
    throw new Error('Spreadsheet ID 无效');
  }
  return {
    spreadsheetId,
    canonicalUrl: `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`,
  };
}
