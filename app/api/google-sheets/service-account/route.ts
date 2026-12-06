import { jsonError, jsonOk } from '@/lib/api-utils';
import {
  importServiceAccountCredential,
  MAX_SERVICE_ACCOUNT_FILE_BYTES,
  readServiceAccountMetadata,
  recordInvalidInitialCredential,
} from '@/lib/google-sheets/service-account-store';

export const runtime = 'nodejs';

export async function GET() {
  const metadata = readServiceAccountMetadata();
  return jsonOk({
    credentialStatus: metadata.credentialStatus,
    connectionStatus: metadata.connectionStatus,
    clientEmail: metadata.clientEmail,
    projectId: metadata.projectId,
    active: metadata.active,
  });
}

export async function POST(request: Request) {
  const contentType = request.headers.get('content-type') ?? '';
  if (!contentType.toLowerCase().startsWith('multipart/form-data')) {
    return jsonError('只接受浏览器上传的 JSON 文件，不接受路径', 415);
  }
  const contentLength = Number(request.headers.get('content-length') ?? 0);
  if (Number.isFinite(contentLength) && contentLength > MAX_SERVICE_ACCOUNT_FILE_BYTES + 16 * 1024) {
    return jsonError(`服务账号凭证文件过大（上限 ${MAX_SERVICE_ACCOUNT_FILE_BYTES / 1024} KB）`, 413);
  }
  try {
    const formData = await request.formData();
    const uploaded = formData.get('credential');
    if (!(uploaded instanceof File)) {
      return jsonError('请选择 Google 下载的 Service Account JSON 文件');
    }
    if (uploaded.size > MAX_SERVICE_ACCOUNT_FILE_BYTES) {
      return jsonError(`服务账号凭证文件过大（上限 ${MAX_SERVICE_ACCOUNT_FILE_BYTES / 1024} KB）`);
    }
    const bytes = new Uint8Array(await uploaded.arrayBuffer());
    const metadata = importServiceAccountCredential(bytes, uploaded.name);
    return jsonOk({
      credentialStatus: metadata.credentialStatus,
      connectionStatus: metadata.connectionStatus,
      clientEmail: metadata.clientEmail,
      projectId: metadata.projectId,
      active: metadata.active,
      message: '服务账号凭证已安全导入。测试连接成功后，请自行删除 Downloads 中的原始 JSON。',
    });
  } catch (error) {
    recordInvalidInitialCredential();
    return jsonError(error instanceof Error ? error.message : '导入服务账号凭证失败');
  }
}
