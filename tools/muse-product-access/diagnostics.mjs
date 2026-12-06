import fs from 'node:fs';
export const codes = JSON.parse(fs.readFileSync(new URL('./diagnostic-codes.json', import.meta.url), 'utf8'));
export function diagnostic(stage, error) {
  const allowed = Object.hasOwn(codes, stage) ? codes[stage] : null;
  if (!allowed) return 'SESSION_RUNTIME:SESSION_RUNTIME_FAILED';
  const code = allowed.includes(error?.message) ? error.message : allowed[0];
  return `${stage}:${code}`;
}
