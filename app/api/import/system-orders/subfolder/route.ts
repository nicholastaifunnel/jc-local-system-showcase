import { NextResponse } from 'next/server';
import { ensureAppReady } from '@/lib/startup';
import { importSubfolderAsync } from '@/lib/import-service';
import { logger } from '@/lib/logger';
import { readBoundSystemOrderFiles, SystemOrderSourceError } from '@/lib/system-order-import-source';

export const runtime = 'nodejs';

interface BoundImportRequest {
  folderName?: unknown;
  sourceRevision?: unknown;
  importRunId?: unknown;
}

function errorResponse(error: SystemOrderSourceError) {
  return NextResponse.json(
    { success: false, error: error.message, code: error.code },
    { status: error.status },
  );
}

export async function POST(request: Request) {
  let folderName = '';
  try {
    const body = (await request.json().catch(() => null)) as BoundImportRequest | null;
    if (!body || Array.isArray(body) || typeof body !== 'object') {
      return errorResponse(new SystemOrderSourceError('INVALID_BOUND_IMPORT_REQUEST', '导入请求格式无效。'));
    }
    const unknownFields = Object.keys(body).filter(
      (key) => !['folderName', 'sourceRevision', 'importRunId'].includes(key),
    );
    if (unknownFields.length > 0) {
      return errorResponse(
        new SystemOrderSourceError(
          'BOUND_IMPORT_FIELD_NOT_ALLOWED',
          `绑定来源导入不允许客户端提交字段：${unknownFields.join(', ')}`,
        ),
      );
    }

    folderName = typeof body.folderName === 'string' ? body.folderName : '';
    const sourceRevision = typeof body.sourceRevision === 'string' ? body.sourceRevision : '';
    const importRunId = body.importRunId == null ? undefined : Number(body.importRunId);
    if (importRunId !== undefined && (!Number.isInteger(importRunId) || importRunId <= 0)) {
      return errorResponse(new SystemOrderSourceError('INVALID_IMPORT_RUN_ID', '导入运行记录无效。'));
    }

    const source = await readBoundSystemOrderFiles(folderName, sourceRevision);
    ensureAppReady();
    const result = await importSubfolderAsync({
      subfolderName: source.name,
      pdfBuffer: source.pdfBuffer,
      pdfFilename: source.pdfFilename,
      images: source.images,
      importRunId,
    });
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof SystemOrderSourceError) return errorResponse(error);
    const details = error instanceof Error ? error.message : String(error);
    logger.error('Bound system order import API failed', { folderName, details, error });
    return NextResponse.json(
      { success: false, error: '商品导入失败', details },
      { status: 500 },
    );
  }
}
