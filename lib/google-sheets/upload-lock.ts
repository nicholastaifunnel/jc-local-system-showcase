export const GOOGLE_SHEETS_UPLOAD_ALREADY_RUNNING = 'GOOGLE_SHEETS_UPLOAD_ALREADY_RUNNING';

let activeOperation: string | null = null;

export function getActiveGoogleSheetsUpload(): string | null {
  return activeOperation;
}

export function acquireGoogleSheetsUploadLock(operation: string): () => void {
  if (activeOperation) {
    throw new Error(`${GOOGLE_SHEETS_UPLOAD_ALREADY_RUNNING}: 另一个 Google Sheets 上传任务正在执行`);
  }
  activeOperation = operation;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (activeOperation === operation) activeOperation = null;
  };
}

export async function withGoogleSheetsUploadLock<T>(
  operation: string,
  action: () => Promise<T>,
): Promise<T> {
  const release = acquireGoogleSheetsUploadLock(operation);
  try {
    return await action();
  } finally {
    release();
  }
}

export function resetGoogleSheetsUploadLockForTests(): void {
  activeOperation = null;
}
