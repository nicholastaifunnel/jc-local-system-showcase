import { NextResponse } from 'next/server';

export function jsonOk<T>(data: T, status = 200) {
  return NextResponse.json(data, { status });
}

export function jsonError(message: string, status = 400, details?: string) {
  return NextResponse.json({ success: false, error: message, details }, { status });
}

export function parseId(value: string): number | null {
  const id = parseInt(value, 10);
  return Number.isFinite(id) && id > 0 ? id : null;
}
