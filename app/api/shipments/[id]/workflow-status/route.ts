import { ensureAppReady } from '@/lib/startup';
import {
  computeCompletionSummary,
  isValidWorkflowStatus,
  setShipmentWorkflowStatus,
  type ShipmentWorkflowStatus,
} from '@/lib/shipment-workflow';
import { jsonError, jsonOk, parseId } from '@/lib/api-utils';

export const runtime = 'nodejs';

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(_request: Request, context: RouteContext) {
  ensureAppReady();
  const id = parseId((await context.params).id);
  if (!id) return jsonError('无效 ID', 400);

  try {
    const summary = computeCompletionSummary(id);
    return jsonOk({ summary });
  } catch (err) {
    return jsonError(err instanceof Error ? err.message : String(err), 404);
  }
}

export async function PATCH(request: Request, context: RouteContext) {
  ensureAppReady();
  const id = parseId((await context.params).id);
  if (!id) return jsonError('无效 ID', 400);

  const body = (await request.json()) as { status?: string; force?: boolean };
  if (!isValidWorkflowStatus(body.status)) {
    return jsonError('非法海运状态', 400);
  }

  try {
    const result = setShipmentWorkflowStatus(id, body.status as ShipmentWorkflowStatus, {
      force: !!body.force,
    });

    if (result.requiresConfirmation) {
      return jsonOk({
        requiresConfirmation: true,
        summary: result.summary,
        workflowStatus: result.workflowStatus,
        completedAt: result.completedAt,
        message: '该批次仍有未完成资料，请确认后仍然标记已完成。',
      });
    }

    return jsonOk({
      shipmentId: result.shipmentId,
      workflowStatus: result.workflowStatus,
      completedAt: result.completedAt,
      summary: result.summary,
      changed: result.changed,
    });
  } catch (err) {
    return jsonError(err instanceof Error ? err.message : String(err));
  }
}
