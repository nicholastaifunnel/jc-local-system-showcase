import { consumeOAuthState, exchangeAuthorizationCode } from '@/lib/google-sheets/oauth';
import { ensureAppReady } from '@/lib/startup';

export const runtime = 'nodejs';

function htmlPage(title: string, body: string): Response {
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"/><title>${title}</title>
<style>body{font-family:Segoe UI,sans-serif;padding:40px;background:#0f172a;color:#e2e8f0}a{color:#93c5fd}</style>
</head><body><h1>${title}</h1><p>${body}</p><p><a href="/export?mode=product-excel">返回产品资料 Excel</a></p>
<script>try{window.opener&&window.opener.postMessage({type:'jc-google-sheets-oauth',ok:${title.includes('成功')?'true':'false'}},'*')}catch(e){}</script>
</body></html>`;
  return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
}

export async function GET(request: Request) {
  ensureAppReady();
  const url = new URL(request.url);
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  const error = url.searchParams.get('error');
  if (error) return htmlPage('Google 授权已取消', '您已取消 Google 授权，可返回系统后重试。');
  if (!code || !state) return htmlPage('授权失败', '缺少 code 或 state。');
  if (!consumeOAuthState(state)) return htmlPage('授权失败', 'OAuth state 无效或已过期，请重新连接。');
  try {
    await exchangeAuthorizationCode(code);
    return htmlPage('Google 连接成功', '授权已完成，可关闭此窗口并返回 JC Local System。');
  } catch {
    return htmlPage('授权失败', '无法完成 Google 授权，请重新连接。');
  }
}
