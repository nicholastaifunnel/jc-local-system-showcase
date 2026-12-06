import { botProductDetail, rejectBotWrite } from '@/lib/bot-product-api';

export const runtime = 'nodejs';
export function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  return botProductDetail(request, context, 'original');
}
export const POST = rejectBotWrite;
export const PATCH = rejectBotWrite;
export const PUT = rejectBotWrite;
export const DELETE = rejectBotWrite;
