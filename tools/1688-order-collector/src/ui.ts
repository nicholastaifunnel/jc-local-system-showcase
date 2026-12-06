import type { NormalizedStatus } from './types.js';

export const RUNTIME_STATUS_LABELS: Record<string, string> = {
  READY: '就绪',
  STARTING: '正在启动',
  LOGIN_REQUIRED: '等待扫码',
  SCANNING: '正在扫描',
  COLLECTING: '正在收集',
  RUNNING: '正在运行',
  PAUSED: '已暂停',
  COMPLETED: '已完成',
  COMPLETED_WITH_EXCEPTIONS: '已完成，有异常',
  COMPLETED_WITH_REVIEW: '已完成，有订单需检查',
  FAILED: '运行失败'
};

export const PHASE_LABELS: Record<string, string> = {
  SCANNING_PAGE_SIZE: '正在确认每页订单数',
  SCANNING_PAGE: '正在扫描订单页',
  SCANNING_BUFFER_PAGE: '正在读取安全缓冲页',
  SELECTING_CANDIDATES: '正在选择可收集订单',
  OPENING_ORDER_DETAIL: '正在打开订单详情',
  PARSING_ORDER_DETAIL: '正在读取订单商品',
  OPENING_SNAPSHOT: '正在打开成交快照',
  DOWNLOADING_IMAGE: '正在下载商品图片',
  VALIDATING_IMAGE: '正在验证商品图片',
  OPENING_PRINT_PAGE: '正在打开订单打印页',
  GENERATING_PDF: '正在生成订单 PDF',
  VALIDATING_PDF: '正在验证订单 PDF',
  WRITING_MANIFEST: '正在保存订单记录',
  ALLOCATING_SYSTEM_ORDER: '正在分配系统订单编号',
  PUBLISHING_SYSTEM_ORDER: '正在发布系统订单文件夹',
  FINALIZING_ORDER: '正在完成本笔订单',
  FINALIZING_RUN: '正在完成本轮任务'
};

export const ERROR_LABELS: Record<string, string> = {
  PRINT_PAGE_STRUCTURE_UNKNOWN: '打印页结构需检查',
  IMAGE_CONTENT_TYPE_INVALID: '商品图片内容无效',
  IMAGE_HTML_RESPONSE: '商品图片返回了网页内容',
  IMAGE_DOWNLOAD_FAILED: '商品图片下载失败',
  IMAGE_FORMAT_UNSUPPORTED: '商品图片格式不受支持',
  LOGIN_EXPIRED: '1688 登录已失效',
  CAPTCHA_REQUIRED: '1688 需要人工验证',
  ORDER_PAGE_TIMEOUT: '等待1688订单页面超时',
  SCANNING_PAGE_SIZE_TIMEOUT: '确认订单列表及分页超时',
  ORDER_PAGE_WRONG_ROUTE: '当前页面不是订单中心',
  ACCOUNT_SWITCH_BLOCKED: '当前账号与绑定账号不一致',
  ORDER_CHANGED: '订单资料发生变化',
  PRODUCT_ORDER_MISMATCH: '商品顺序或数量不一致',
  PDF_PRODUCT_COUNT_MISMATCH: 'PDF 商品内容或分页需检查',
  PRINT_PRODUCT_MATCH_AMBIGUOUS: '打印页商品无法唯一对应',
  PRINT_PRODUCT_ORDINAL_INVALID: '打印页商品序号异常',
  LOCAL_ORDER_FOLDER_MISSING: '本地订单文件夹不存在',
  ORDER_RETRY_NOT_ALLOWED: '当前订单状态不允许重试',
  SYSTEM_ORDER_ALLOCATION_CONFLICT: '系统订单编号分配冲突',
  INTERRUPTED_BY_SHUTDOWN: '上次任务被关机或关闭中断'
};

export const ORDER_STATUS_TONES: Readonly<Record<NormalizedStatus, string>> = Object.freeze({
  WAITING_PAYMENT: 'order-tone-payment',
  WAITING_SHIPMENT: 'order-tone-shipment',
  PARTIALLY_SHIPPED: 'order-tone-neutral',
  READY_TO_COLLECT: 'order-tone-receipt',
  COMPLETED: 'order-tone-neutral',
  WAITING_REVIEW: 'order-tone-neutral',
  CLOSED: 'order-tone-closed',
  REFUND_REVIEW: 'order-tone-refund',
  REFUND_COMPLETED: 'order-tone-neutral',
  UNKNOWN: 'order-tone-neutral'
});

export function collectorHtml(): string {
  const statusLabels = JSON.stringify(RUNTIME_STATUS_LABELS);
  const phaseLabels = JSON.stringify(PHASE_LABELS);
  const errorLabels = JSON.stringify(ERROR_LABELS);
  const orderStatusTones = JSON.stringify(ORDER_STATUS_TONES);
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='7' fill='%2317664c'/%3E%3C/svg%3E">
<title>1688 已发货订单收集器</title>
<style>
:root{
  color-scheme:dark;--ink:#e7edf5;--secondary:#a9b8ca;--muted:#75869d;--disabled:#516177;
  --canvas:#07101f;--sidebar:#060d19;--surface:#101b2e;--surface-elevated:#142238;--soft:#0b1628;--hover:#172842;--selected:#102b4d;
  --line:#1a2b43;--line-strong:#263a55;--border-strong:#3a5576;--accent:#2f7ddf;--accent-dark:#246ac0;--blue:#5c9fe8;
  --green:#4ea77a;--orange:#d29b45;--yellow:#d29b45;--red:#c6535b;--success-text:#8bd2aa;--success-bg:#153426;--shadow:0 14px 34px rgba(0,0,0,.18);--focus-ring:0 0 0 3px rgba(47,125,223,.26);--radius:14px
}
*{box-sizing:border-box}html{background:var(--canvas)}body{margin:0;background:var(--canvas);color:var(--secondary);font:14px/1.45 "Segoe UI","Microsoft YaHei",sans-serif}
button,input{font:inherit}button{white-space:nowrap}
::-webkit-scrollbar{width:6px;height:6px}::-webkit-scrollbar-track{background:var(--canvas)}::-webkit-scrollbar-thumb{background:var(--line-strong);border-radius:3px}::-webkit-scrollbar-thumb:hover{background:var(--border-strong)}
header{background:var(--sidebar);color:var(--secondary);border-bottom:1px solid var(--line)}
.header-inner{width:min(1560px,calc(100% - 40px));margin:auto;padding:24px 0 18px;display:flex;justify-content:space-between;align-items:flex-end;gap:24px}
header h1{margin:0;font-size:26px;line-height:1.2;letter-spacing:-.02em;color:var(--ink)}
.main-actions{display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end}
main{width:min(1560px,calc(100% - 40px));margin:18px auto 52px}
button{border:1px solid var(--line-strong);background:var(--surface-elevated);border-radius:9px;padding:8px 12px;cursor:pointer;color:var(--secondary);transition:transform .12s ease,background .12s ease,border-color .12s ease,color .12s ease}
button:hover:not(:disabled){border-color:var(--border-strong);background:var(--hover);color:var(--ink)}button:active:not(:disabled){transform:translateY(1px)}
button:focus-visible,details.advanced>summary:focus-visible{outline:0;box-shadow:var(--focus-ring)}
button.primary{background:var(--accent);color:var(--ink);border-color:var(--accent)}button.primary:hover:not(:disabled){background:#3f8ff2;border-color:#3f8ff2}
button.warn{color:#f0bd6c;border-color:#73552e;background:#241d15}button.warn:hover:not(:disabled){border-color:var(--orange);background:#302417}
button.danger{color:#e17b82;border-color:#69383d;background:#25161b}button.danger:hover:not(:disabled){border-color:var(--red);background:#321a20}
button:disabled{color:var(--disabled);border-color:var(--line);background:var(--selected);opacity:.72;cursor:not-allowed}
.dashboard{display:grid;grid-template-columns:1.15fr 1fr 1.2fr;gap:12px}.panel{background:var(--surface);border:1px solid var(--line);border-radius:var(--radius);padding:16px;box-shadow:var(--shadow);min-width:0}
.panel-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:12px}.panel h2{font-size:14px;margin:0;color:var(--ink)}
.status-badge,.pill{display:inline-flex;align-items:center;min-height:24px;padding:3px 8px;border-radius:999px;font-size:12px;font-weight:650;white-space:nowrap}
.tone-ready,.tone-complete{color:var(--success-text);background:var(--success-bg)}.tone-running,.tone-scanning{color:#8dc0f4;background:#142d4b}.tone-paused{color:#efbd73;background:#382714}.tone-review{color:#e4bd64;background:#382b11}.tone-failed{color:#e98a91;background:#3c1d24}.tone-neutral{color:var(--secondary);background:#1a293c}
.order-tone-receipt{color:var(--success-text);background:var(--success-bg)}.order-tone-shipment{color:#fbbf24;background:rgba(245,158,11,.16)}.order-tone-closed{color:#f87171;background:rgba(239,68,68,.16)}.order-tone-payment{color:#93c5fd;background:rgba(59,130,246,.12)}.order-tone-refund{color:#c084fc;background:rgba(168,85,247,.16)}.order-tone-neutral{color:#cbd5e1;background:rgba(100,116,139,.16)}
.idle-message{margin:0;color:var(--secondary);min-height:58px;display:flex;align-items:center}.run-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px 14px}.run-grid .wide{grid-column:1/-1}
.label{display:block;color:var(--muted);font-size:12px;margin-bottom:2px}.value{color:var(--secondary);font-weight:650;overflow-wrap:anywhere}.value.mono{font-family:"Cascadia Mono",Consolas,monospace}
.progress-track{height:7px;border-radius:999px;background:var(--line);overflow:hidden;margin-top:6px}.progress-bar{height:100%;background:var(--blue);width:0;transition:width .25s ease}
.stat-strip{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:1px;background:var(--line);border:1px solid var(--line);border-radius:10px;overflow:hidden}.stat{background:var(--soft);padding:9px 10px;min-width:0}.stat b{display:block;font-size:19px;line-height:1.15;color:var(--ink)}.stat span{font-size:12px;color:var(--muted);white-space:nowrap}
.output-path{font-family:"Cascadia Mono",Consolas,monospace;font-size:12px;color:var(--secondary);background:var(--soft);border-radius:8px;padding:8px;overflow-wrap:anywhere}
.system-summary{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin:12px 0}.system-summary b{display:block;font-size:17px;color:var(--ink)}.system-summary span{color:var(--muted);font-size:12px}
.notice{margin:12px 0;padding:11px 13px;border:1px solid #604a2b;border-left:4px solid var(--orange);border-radius:10px;background:#211b13;color:#dfc291}.notice[hidden]{display:none}
.action-feedback{position:fixed;right:20px;bottom:20px;z-index:20;max-width:min(440px,calc(100% - 40px));padding:11px 14px;border-radius:10px;background:var(--surface-elevated);color:var(--ink);border:1px solid var(--border-strong);box-shadow:var(--shadow);opacity:0;pointer-events:none;transform:translateY(8px);transition:.18s ease}.action-feedback.show{opacity:1;transform:translateY(0)}.action-feedback.error{background:#3c1d24;border-color:var(--red)}
.tools{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:13px 0}.daily-tools{display:flex;gap:8px;flex-wrap:wrap}
details.advanced{background:var(--surface);border:1px solid var(--line);border-radius:var(--radius);margin:12px 0;box-shadow:var(--shadow)}
details.advanced>summary{cursor:pointer;padding:13px 15px;font-weight:650;list-style:none}details.advanced>summary::-webkit-details-marker{display:none}
details.advanced>summary::after{content:"展开";float:right;color:var(--muted);font-size:12px;font-weight:400}details.advanced[open]>summary::after{content:"收起"}
.advanced-body{border-top:1px solid var(--line);padding:14px}.diagnostics{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px}
.diagnostic{padding:9px 10px;background:var(--soft);border-radius:9px;min-width:0}.advanced-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:13px}
.reset-note{margin-top:13px;padding:11px;border:1px solid #5b3037;background:#25161b;border-radius:9px;color:#dfa0a5}.reset-note code{font-family:"Cascadia Mono",Consolas,monospace}
.orders-head{display:flex;align-items:flex-end;justify-content:space-between;gap:14px;margin:20px 0 10px}.orders-head h2{font-size:18px;margin:0;color:var(--ink)}.orders-head p{margin:3px 0 0;color:var(--muted)}
.filters{display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end}.filters button{padding:6px 10px;font-size:12px}.filters button.active{background:var(--selected);color:var(--ink);border-color:var(--accent)}
.table-wrap{overflow:auto;max-height:65vh;background:var(--surface);border:1px solid var(--line);border-radius:var(--radius);box-shadow:var(--shadow)}
table{border-collapse:separate;border-spacing:0;width:100%;min-width:1224px;table-layout:fixed}
col.order{width:184px}col.time{width:108px}col.status{width:108px}col.collect{width:125px}col.count{width:70px}col.pdf{width:80px}col.system{width:130px}col.checked{width:108px}col.action{width:76px}
th,td{text-align:left;padding:9px 10px;border-bottom:1px solid rgba(38,58,85,.34);vertical-align:middle;word-break:normal;overflow-wrap:normal}
th{position:sticky;top:0;z-index:3;background:var(--sidebar);font-size:12px;color:var(--muted);white-space:nowrap;word-break:keep-all;writing-mode:horizontal-tb}
tbody tr:hover td{background:rgba(23,40,66,.42)}tbody tr:last-child td{border-bottom:0}
th:last-child,td:last-child{position:sticky;right:0;z-index:2;background:var(--surface);box-shadow:-8px 0 12px rgba(0,0,0,.16)}th:last-child{z-index:4;background:var(--sidebar)}tbody tr:hover td:last-child{background:#15243a}
.order-number{display:block;max-width:100%;color:var(--ink);font-family:"Cascadia Mono",Consolas,monospace;font-weight:650;font-variant-numeric:tabular-nums;white-space:nowrap}.date-time{display:flex;flex-direction:column;white-space:nowrap}.date-time .time{color:var(--muted)}
.count-cell,.pdf-cell{white-space:nowrap}.system-cell strong{display:block;color:var(--ink);white-space:nowrap}.system-cell span{font-size:12px;color:var(--muted);white-space:nowrap}.status-note{display:block;color:var(--muted);font-size:12px;margin-top:2px;white-space:normal}
.empty{padding:40px 20px;text-align:center;color:var(--muted)}
.mobile-orders{display:none;gap:10px}.order-card{background:var(--surface);border:1px solid var(--line);border-radius:var(--radius);padding:13px;box-shadow:var(--shadow)}
.order-card-head{display:flex;align-items:flex-start;justify-content:space-between;gap:10px}.order-card-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px 12px;margin:12px 0}
dialog{width:min(700px,calc(100% - 28px));max-height:88vh;border:1px solid var(--line-strong);border-radius:16px;padding:0;background:var(--surface);box-shadow:0 28px 90px rgba(0,0,0,.46);color:var(--ink)}dialog::backdrop{background:rgba(2,7,16,.76)}
.drawer-head{position:sticky;top:0;background:var(--surface-elevated);border-bottom:1px solid var(--line);padding:16px 18px;display:flex;align-items:flex-start;justify-content:space-between;gap:12px;z-index:2}.drawer-head h2{margin:0;font-size:18px;color:var(--ink)}.drawer-body{padding:16px 18px;overflow:auto}
.detail-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.detail{padding:9px 10px;background:var(--soft);border-radius:9px;min-width:0}.detail.wide{grid-column:1/-1}.detail .value{word-break:break-word}
.diagnostic-note{margin-top:12px;padding:12px;border:1px solid #745b2c;background:#241f14;border-radius:10px;color:#f0d69a}.diagnostic-result{margin-top:10px;padding:10px;background:#111a28;border:1px solid var(--line);border-radius:9px;white-space:pre-wrap;word-break:break-all}
.drawer-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:15px}.close-button{padding:5px 9px}
@media(max-width:1120px){.dashboard{grid-template-columns:1fr 1fr}.panel.system-panel{grid-column:1/-1}.diagnostics{grid-template-columns:repeat(3,minmax(0,1fr))}}
@media(max-width:760px){
  .header-inner{width:calc(100% - 24px);padding:18px 0 14px;display:block}.main-actions{justify-content:flex-start;margin-top:14px}.main-actions button{flex:1 1 calc(50% - 6px)}
  main{width:calc(100% - 24px);margin-top:12px}.dashboard{grid-template-columns:1fr}.panel.system-panel{grid-column:auto}.stat-strip{grid-template-columns:repeat(2,minmax(0,1fr))}
  .diagnostics{grid-template-columns:repeat(2,minmax(0,1fr))}.tools,.orders-head{align-items:stretch;flex-direction:column}.filters{justify-content:flex-start}
  .table-wrap{display:none}.mobile-orders{display:grid}.order-card-head>div:first-child{min-width:0}.order-card .order-number{overflow-x:auto;padding-bottom:2px}.order-card .date-time{align-items:flex-end;flex:0 0 auto}.daily-tools button{flex:1 1 auto}.detail-grid{grid-template-columns:1fr}.detail.wide{grid-column:auto}
}
@media(max-width:430px){header h1{font-size:22px}.run-grid{grid-template-columns:1fr}.run-grid .wide{grid-column:auto}.diagnostics{grid-template-columns:1fr}.main-actions button{flex-basis:100%}}
</style></head>
<body>
<header><div class="header-inner">
  <div><h1>1688 已发货订单收集器</h1></div>
  <div class="main-actions" aria-label="主要操作">
    <button class="primary" data-action="collect">开始收集</button>
    <button data-action="one-order">测试收集 1 单</button>
    <button data-action="scan-only">只扫描不下载</button>
    <button class="warn" data-action="pause">暂停</button>
    <button data-action="resume">继续</button>
  </div>
</div></header>
<main>
  <section class="dashboard" aria-label="Collector 总览">
    <article class="panel primary-panel run-panel" data-panel="run"><div class="panel-head"><h2>运行</h2><span id="runtime-badge" class="status-badge tone-neutral">读取中</span></div><div id="runtime-panel"></div></article>
    <article class="panel primary-panel stats-panel" data-panel="stats"><div class="panel-head"><h2>本轮统计</h2></div><div id="stats-panel" class="stat-strip"></div></article>
    <article class="panel primary-panel system-panel" data-panel="system"><div class="panel-head"><h2>系统订单</h2></div><div id="system-panel"></div></article>
  </section>
  <div class="notice" id="notice" role="status">正在读取 Collector 状态…</div>
  <div class="action-feedback" id="action-feedback" role="status" aria-live="polite"></div>
  <div class="tools"><div class="daily-tools"><button type="button" data-action="open-1688">打开 1688</button><button type="button" data-action="open-system-orders">打开系统订单文件夹</button></div></div>
  <details class="advanced" id="advanced"><summary>高级诊断</summary><div class="advanced-body">
    <div class="diagnostics" id="diagnostics"></div>
    <div class="advanced-actions">
      <button data-action="retry-failed">只重试失败</button><button data-action="open-staging">打开 staging</button>
      <button data-action="clear-logs">清理已完成运行日志</button><button data-action="cleanup-preview">预览清理过期失败证据</button>
      <button class="danger" data-action="cleanup-confirm" disabled>确认清理过期失败证据</button>
    </div>
    <div class="reset-note"><strong>清理说明</strong><br>普通 reset:data 会保留永久编号和已处理记录。彻底归零会删除 Collector 订单资料及已确认属于 Collector 的“系统订单 N”，但保留登录 Profile、账号绑定和正式 JC 资料。彻底归零必须先做 Dry Run，再输入 <code>RESET_COLLECTOR_TO_ZERO</code>。</div>
  </div></details>
  <section>
    <div class="orders-head"><div><h2>订单</h2><p><span id="order-count">正在读取…</span></p></div><div class="filters" id="filters"></div></div>
    <div class="table-wrap"><table aria-label="订单列表"><colgroup><col class="order"><col class="time"><col class="status"><col class="collect"><col class="count"><col class="count"><col class="pdf"><col class="system"><col class="checked"><col class="action"></colgroup>
      <thead><tr><th>订单</th><th>下单时间</th><th>1688 状态</th><th>收集状态</th><th>商品</th><th>图片</th><th>PDF</th><th>系统订单</th><th>最近检查</th><th>操作</th></tr></thead>
      <tbody id="orders"></tbody></table></div>
    <div class="mobile-orders" id="mobile-orders"></div>
  </section>
</main>
<dialog id="order-dialog"><div class="drawer-head"><div><span class="label">订单详情</span><h2 id="dialog-title"></h2></div><button type="button" class="close-button" data-dialog-close>关闭</button></div><div class="drawer-body" id="dialog-body"></div></dialog>
<script>
const statusLabels=${statusLabels},phaseLabels=${phaseLabels},errorLabels=${errorLabels},orderStatusTones=${orderStatusTones};
const normalizedLabels={WAITING_PAYMENT:'待付款',WAITING_SHIPMENT:'待发货',PARTIALLY_SHIPPED:'部分发货',READY_TO_COLLECT:'待收货',COMPLETED:'交易完成',WAITING_REVIEW:'待评价',CLOSED:'交易关闭',REFUND_REVIEW:'退款需检查',REFUND_COMPLETED:'退款完成',UNKNOWN:'状态未知'};
const collectionLabels={DISCOVERED:'已发现',SCANNED:'已扫描',COLLECTING:'正在收集',COLLECTED_COMPLETE:'已完成',FAILED:'失败',REVIEW_REQUIRED:'需检查',MANUALLY_IGNORED:'人工忽略',LEGACY_IMPORTED:'已处理跳过'};
const filters=['全部','待付款','待发货','可收集','已完成','交易关闭','退款检查','未知','失败','需检查'];
let currentFilter='全部',cleanupToken=null,latest=[],latestRuntime=null,actionBusy=false,folderActionBusy=false,feedbackTimer=null;
const q=s=>document.querySelector(s),esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const formatBytes=n=>!Number.isFinite(Number(n))?'0 B':n<1024?n+' B':n<1048576?(n/1024).toFixed(1)+' KB':(n/1048576).toFixed(1)+' MB';
const localParts=value=>{if(!value)return null;const raw=String(value).trim();const normalized=/[zZ]|[+-]\\d\\d:?\\d\\d$/.test(raw)?raw:raw.replace(' ','T')+'+08:00';const d=new Date(normalized);if(Number.isNaN(d.getTime()))return {date:raw,time:''};const parts=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Kuala_Lumpur',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(d);const pick=t=>parts.find(p=>p.type===t)?.value||'';return {date:pick('year')+'-'+pick('month')+'-'+pick('day'),time:pick('hour')+':'+pick('minute')+':'+pick('second')}};
const dateHtml=value=>{const p=localParts(value);return p?'<span class="date-time"><span>'+esc(p.date)+'</span><span class="time">'+esc(p.time)+'</span></span>':'-'};
const dateText=value=>{const p=localParts(value);return p?(p.date+' '+p.time):'无'};
const duration=seconds=>seconds==null?'0 秒':seconds<60?seconds+' 秒':Math.floor(seconds/60)+' 分 '+String(seconds%60).padStart(2,'0')+' 秒';
const errorCode=value=>String(value||'').split(':')[0];
const errorSummary=value=>{const code=errorCode(value);return errorLabels[code]||code||''};
function runtimeTone(status){if(['READY','COMPLETED'].includes(status))return 'tone-ready';if(['SCANNING','COLLECTING','RUNNING','STARTING'].includes(status))return 'tone-running';if(status==='PAUSED')return 'tone-paused';if(['COMPLETED_WITH_REVIEW','COMPLETED_WITH_EXCEPTIONS'].includes(status))return 'tone-review';if(status==='FAILED')return 'tone-failed';return 'tone-neutral'}
function collectionTone(status){if(['COLLECTED_COMPLETE','LEGACY_IMPORTED'].includes(status))return 'tone-complete';if(status==='COLLECTING')return 'tone-running';if(status==='REVIEW_REQUIRED')return 'tone-review';if(status==='FAILED')return 'tone-failed';return 'tone-neutral'}
function orderStatusTone(status){return orderStatusTones[status]||'order-tone-neutral'}
function matches(o){if(currentFilter==='全部')return true;if(currentFilter==='待付款')return o.normalized_status==='WAITING_PAYMENT';if(currentFilter==='待发货')return o.normalized_status==='WAITING_SHIPMENT';if(currentFilter==='可收集')return ['READY_TO_COLLECT','COMPLETED','WAITING_REVIEW'].includes(o.normalized_status);if(currentFilter==='已完成')return o.collection_status==='COLLECTED_COMPLETE';if(currentFilter==='交易关闭')return o.normalized_status==='CLOSED';if(currentFilter==='退款检查')return String(o.normalized_status).includes('REFUND');if(currentFilter==='未知')return o.normalized_status==='UNKNOWN';if(currentFilter==='失败')return o.collection_status==='FAILED';if(currentFilter==='需检查')return o.collection_status==='REVIEW_REQUIRED';return true}
function renderFilters(){q('#filters').innerHTML=filters.map(f=>'<button class="'+(f===currentFilter?'active':'')+'" data-filter="'+f+'">'+f+'</button>').join('')}
function stateForOrder(o){return o.handled_status||o.collection_status}
function systemOrderHtml(o){if(!o.system_order_number)return '<span class="system-cell"><span>未分配</span></span>';const moved=o.system_order_folder_state==='MOVED_OR_MISSING';return '<span class="system-cell"><strong>系统订单 '+o.system_order_number+'</strong><span>'+(moved?'文件夹已移动':'已完成')+'</span></span>'}
function retryable(o){return Boolean(o.retryable)}
function retryAction(o){if(o.retryScope==='IMAGES_AND_PUBLISH')return {action:'retry-snapshot-images',label:'仅恢复此订单的缺失图片'};if(o.retryScope==='MANIFEST_AND_PUBLISH')return {action:'retry-manifest-publish',label:'重试 Manifest 与发布'};if(o.retryScope==='PUBLISH_ONLY')return {action:'republish-system-order',label:'重新发布系统订单'};return {action:'retry-pdf-publish',label:'重试 PDF 与发布'}}
function suggestion(o){if(o.collection_status==='COLLECTED_COMPLETE')return '无需操作，订单资料已完成。';if(retryable(o))return o.retryReason||'可复用现有图片，只重试 PDF 与发布。';if(errorCode(o.last_error)==='CAPTCHA_REQUIRED')return '请在 1688 专用窗口完成人工验证后再继续。';if(errorCode(o.last_error)==='ACCOUNT_SWITCH_BLOCKED')return '请切回首次绑定的 1688 账号。';return o.retryReason||'请先检查订单详情和内部错误码。'}
function diagnosticExplanation(o){return o.diagnostic_error==='PRODUCT_ORDER_MISMATCH'?'打印页中的商品结构与已经读取的'+o.product_line_count+'项商品不一致，尚未生成PDF。':o.diagnostic_eligible?'打印页结构尚未确认，尚未生成PDF。':''}
function renderOrders(){const shown=latest.filter(matches);q('#order-count').textContent=(shown.length===latest.length?latest.length:shown.length+' / '+latest.length)+' 笔｜表格：最新优先｜收集：最旧优先';if(!shown.length){q('#orders').innerHTML='<tr><td colspan="10" class="empty">目前没有符合条件的订单</td></tr>';q('#mobile-orders').innerHTML='<div class="empty order-card">目前没有符合条件的订单</div>';return}
q('#orders').innerHTML=shown.map(o=>{const state=stateForOrder(o),note=errorSummary(o.last_error);return '<tr><td><span class="order-number">'+esc(o.order_number)+'</span></td><td>'+dateHtml(o.order_time)+'</td><td><span class="pill '+orderStatusTone(o.normalized_status)+'">'+esc(normalizedLabels[o.normalized_status]||o.normalized_status)+'</span></td><td><span class="pill '+collectionTone(state)+'">'+esc(collectionLabels[state]||state)+'</span>'+(note?'<span class="status-note">'+esc(note)+'</span>':'')+'</td><td class="count-cell">'+o.product_line_count+' 项</td><td class="count-cell">'+o.image_complete_count+' / '+o.product_line_count+'</td><td class="pdf-cell">'+(o.pdf_status==='COMPLETE'?'完成':esc(o.pdf_status))+'</td><td>'+systemOrderHtml(o)+'</td><td>'+dateHtml(o.last_checked_at)+'</td><td><button type="button" data-order-view="'+esc(o.order_number)+'">查看</button></td></tr>'}).join('');
q('#mobile-orders').innerHTML=shown.map(o=>{const state=stateForOrder(o),note=errorSummary(o.last_error);return '<article class="order-card"><div class="order-card-head"><div><span class="label">订单</span><span class="order-number">'+esc(o.order_number)+'</span></div>'+dateHtml(o.order_time)+'</div><div class="order-card-grid"><div><span class="label">1688 状态</span><span class="pill '+orderStatusTone(o.normalized_status)+'">'+esc(normalizedLabels[o.normalized_status]||o.normalized_status)+'</span></div><div><span class="label">收集状态</span><span class="pill '+collectionTone(state)+'">'+esc(collectionLabels[state]||state)+'</span></div><div><span class="label">商品 / 图片</span><span class="value">'+o.product_line_count+' 项 · '+o.image_complete_count+' / '+o.product_line_count+'</span></div><div><span class="label">PDF</span><span class="value">'+(o.pdf_status==='COMPLETE'?'完成':esc(o.pdf_status))+'</span></div><div><span class="label">系统订单</span>'+systemOrderHtml(o)+'</div>'+(note?'<div><span class="label">状态说明</span><span class="value">'+esc(note)+'</span></div>':'')+'</div><button type="button" data-order-view="'+esc(o.order_number)+'">查看详情</button></article>'}).join('')}
function renderDialog(orderNumber){const o=latest.find(x=>x.order_number===orderNumber);if(!o)return;const state=stateForOrder(o),internal=o.diagnostic_error||errorCode(o.last_error),retry=retryAction(o),canRetry=retryable(o),diagnosticNote=diagnosticExplanation(o),result=o.diagnostic_result;const diagnosticButtons=(o.diagnostic_eligible?'<button type="button" data-order-action="export-print-diagnostic" data-order="'+esc(o.order_number)+'">导出脱敏打印页诊断包</button>':'')+(result?'<button type="button" data-order-action="open-diagnostic-folder" data-order="'+esc(o.order_number)+'">打开诊断文件夹</button><button type="button" data-order-action="copy-diagnostic-summary" data-order="'+esc(o.order_number)+'">复制诊断摘要</button>':'');q('#dialog-title').textContent=o.order_number;const fields=[['完整订单号',o.order_number],['下单时间',dateText(o.order_time)],['raw status',o.raw_status],['normalized status',o.normalized_status],['Collector status',state],['revision',o.revision],['商品行',o.product_line_count+' 项'],['图片状态',o.image_complete_count+' / '+o.product_line_count],['PDF 状态',o.pdf_status],['Manifest 状态',o.manifest_status],['系统订单编号',o.system_order_number?'系统订单 '+o.system_order_number:'未分配'],['系统订单路径',o.system_order_folder||'无'],['文件夹状态',o.system_order_folder_state==='MOVED_OR_MISSING'?'已移动或未找到':o.system_order_folder?'存在':'无'],['疑似已导入',o.possible_jc_import?'是':'否'],['最近错误',errorSummary(internal)||'无'],['内部错误码',internal||'无'],['错误阶段',internal&&(/PRINT|PRODUCT_ORDER_MISMATCH/.test(internal))?'打印页':'无'],['商品 ordinal',o.product_line_count?('1 - '+o.product_line_count):'无'],['最近检查',dateText(o.last_checked_at)],['是否可重试',canRetry?'是':'否'],['建议操作',suggestion(o)]];q('#dialog-body').innerHTML='<div class="detail-grid">'+fields.map((f,i)=>'<div class="detail '+([0,11,14,20].includes(i)?'wide':'')+'"><span class="label">'+esc(f[0])+'</span><span class="value '+(i===0||i===11?'mono':'')+'">'+esc(f[1])+'</span></div>').join('')+'</div>'+(diagnosticNote?'<div class="diagnostic-note"><strong>错误：'+esc(internal)+'</strong><br>'+esc(diagnosticNote)+'</div>':'')+(result?'<div class="diagnostic-result">诊断包已生成：\\n'+esc(result.outputDirectory)+'</div>':'')+'<div class="drawer-actions"><button type="button" data-order-action="copy" data-order="'+esc(o.order_number)+'">复制订单号</button><button type="button" data-order-action="open-remote" data-order="'+esc(o.order_number)+'">打开 1688 订单详情</button><button type="button" data-order-action="open-folder" data-order="'+esc(o.order_number)+'">打开系统文件夹</button>'+diagnosticButtons+'<button type="button" data-order-action="'+retry.action+'" data-order="'+esc(o.order_number)+'" data-policy-disabled="'+(!canRetry)+'" title="'+esc(o.retryReason||'')+'" '+(canRetry?'':'disabled')+'>'+retry.label+'</button><button type="button" data-order-action="'+(o.manual_ignored?'unignore':'ignore')+'" data-order="'+esc(o.order_number)+'">'+(o.manual_ignored?'取消人工忽略':'人工忽略')+'</button></div>';const dialog=q('#order-dialog');if(!dialog.open)dialog.showModal();if(actionBusy)setOrderActionsBusy(null,true)}
function closeOrderDialog(){const dialog=q('#order-dialog');if(dialog.open)dialog.close()}
function setOrderActionsBusy(active,busy){document.querySelectorAll('[data-order-action]').forEach(button=>{button.disabled=busy||button.dataset.policyDisabled==='true';button.setAttribute('aria-busy',String(Boolean(busy&&button===active)))});if(!active)return;if(busy){active.dataset.idleLabel=active.textContent||'';active.textContent=active.dataset.orderAction==='export-print-diagnostic'?'正在只读检查打印页，不会重新下载或发布订单。':'处理中…'}else{active.textContent=active.dataset.idleLabel||active.textContent;delete active.dataset.idleLabel}}
function setRootFolderBusy(busy){document.querySelectorAll('[data-action="open-system-orders"]').forEach(button=>{button.disabled=busy;button.setAttribute('aria-busy',String(busy));button.textContent=busy?'正在打开…':'打开系统订单文件夹'})}
function requestUserMessage(error){return error&&typeof error==='object'&&error.userMessage?String(error.userMessage):''}
function orderActionError(error,action){const direct=requestUserMessage(error);if(direct)return direct;const code=errorCode(error instanceof Error?error.message:error);if(['copy','copy-diagnostic-summary'].includes(action)||code==='CLIPBOARD_WRITE_FAILED')return '复制失败，请允许浏览器使用剪贴板后重试。';const messages={LOCAL_DIRECTORY_NOT_FOUND:'当前订单没有可打开的本地资料文件夹。',LOCAL_DIRECTORY_NOT_ALLOWED:'该本地路径不在允许范围内。',WINDOWS_EXPLORER_START_FAILED:'无法打开Windows文件资源管理器，请稍后重试。',ORDER_RETRY_NOT_ALLOWED:'当前订单状态不允许重试。',COLLECTOR_ALREADY_RUNNING:'Collector 正在执行其它任务，请稍后再试。',DIAGNOSTIC_ALREADY_RUNNING:'另一笔订单的只读诊断正在运行，请稍后再试。',PRINT_DIAGNOSTIC_NOT_ALLOWED:'当前订单状态不允许导出打印页诊断。',PRINT_DIAGNOSTIC_NOT_FOUND:'尚未生成诊断包。',READ_ONLY_DIAGNOSTIC_MODIFIED_STATE:'只读诊断检测到状态变化，已停止。',ORDER_NOT_FOUND:'找不到这笔订单，请刷新页面后重试。',ORDER_DETAIL_HOST_BLOCKED:'1688 订单详情地址未通过安全检查。',ORDER_NUMBER_INVALID:'订单号无效，无法执行操作。',NAVIGATION_HOST_BLOCKED:'1688 订单详情地址未通过安全检查。'};return messages[code]||errorLabels[code]||('订单操作失败：'+(code||'未知错误'))}
function folderActionError(error){const direct=requestUserMessage(error);if(direct)return direct;const code=errorCode(error instanceof Error?error.message:error);const messages={SYSTEM_ORDER_ROOT_NOT_FOUND:'系统订单根目录不存在。',LOCAL_DIRECTORY_NOT_ALLOWED:'该本地路径不在允许范围内。',WINDOWS_EXPLORER_START_FAILED:'无法打开Windows文件资源管理器，请稍后重试。'};return messages[code]||('打开系统订单文件夹失败：'+(code||'未知错误'))}
function feedback(message,error=false){const box=q('#action-feedback');box.textContent=message;box.className='action-feedback show'+(error?' error':'');box.setAttribute('role',error?'alert':'status');clearTimeout(feedbackTimer);feedbackTimer=setTimeout(()=>box.className='action-feedback',4500)}
async function post(url,body={}){const r=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});const j=await r.json();if(!r.ok){const error=new Error(j.code||j.error||'请求失败');error.userMessage=j.message||'';throw error}return j}
function runtimeNotice(s){const x=s.lastIssue;if(x?.code==='ORDER_SORT_UNKNOWN')return x.message+' 页码：'+x.pageNumber+'；前一订单尾号：…'+x.previousOrderSuffix+'；后一订单尾号：…'+x.nextOrderSuffix+'。尚未开始下载，未写入文件。'+x.recovery;if(x?.code==='ORDER_TIME_PARSE_FAILED')return x.message+' 页码：'+x.pageNumber+'；订单尾号：…'+x.orderSuffix+'。'+x.recovery;if(x?.code==='PAGE_SIZE_100_NOT_CONFIRMED'||x?.code==='NEXT_PAGE_NOT_CONFIRMED')return x.message+' 已等待：'+Math.ceil((x.waitedMs||0)/1000)+' 秒；当前页：'+(x.pageNumber||'-')+'。尚未下载或写入文件。'+x.recovery;if(s.status==='LOGIN_REQUIRED')return '请在 1688 专用窗口完成扫码登录。';if(s.status==='PAUSED'&&s.pauseReason==='INTERRUPTED_BY_SHUTDOWN')return '上次收集被中断，原有最旧优先队列已保留。点击“继续”会从原 queuePosition 恢复。';if(s.status==='PAUSED')return 'Collector 已暂停。原因：'+errorSummary(s.pauseReason||s.lastError||'未知');if(s.lastError)return '最近异常：'+errorSummary(s.lastError);if(s.waitProgress)return s.waitProgress.step+' 已等待 '+Math.ceil(s.waitProgress.elapsedMs/1000)+' 秒，最长 '+Math.ceil(s.waitProgress.timeoutMs/1000)+' 秒。';if(['COMPLETED','COMPLETED_WITH_REVIEW','COMPLETED_WITH_EXCEPTIONS'].includes(s.status))return s.lastStableMessage||'最近 7 天收集已经结束。';if(s.lastStableMessage)return s.lastStableMessage;return 'Collector 已就绪，目前没有运行中的任务。'}
function renderDashboard(s){latestRuntime=s;const stable=['READY','COMPLETED','COMPLETED_WITH_REVIEW','COMPLETED_WITH_EXCEPTIONS','FAILED'].includes(s.status);const badge=q('#runtime-badge');badge.textContent=statusLabels[s.status]||s.status;badge.className='status-badge '+runtimeTone(s.status);const mode=s.runMode==='one-order'?'测试收集 1 单':s.runMode==='scan-only'?'只扫描':s.runMode==='retry-failed'?'只重试失败':s.runMode==='collect'?'完整收集':'恢复原队列';const loginText=s.pauseReason==='LOGIN_EXPIRED'?'需要重新登录':s.status==='LOGIN_REQUIRED'?'等待扫码':'已验证';const total=s.targetOrderCount||0,done=s.completedOrderCount||0,percent=total?Math.min(100,Math.round(done/total*100)):0;const current=latest.find(o=>o.order_number===s.currentOrder);const orderRule='<div class="wide"><span class="label">处理顺序</span><span class="value">最旧订单 → 最新订单</span></div>';q('#runtime-panel').innerHTML=stable?'<p class="idle-message">'+(s.status==='READY'?'Collector 已就绪，目前没有运行中的任务。':'最近 7 天收集已经结束。')+'</p><div class="run-grid"><div><span class="label">Collector 版本</span><span class="value mono">'+esc(s.buildCommit||'UNBUILT')+'</span></div><div><span class="label">1688 登录</span><span class="value">'+(loginText==='已验证'?'已验证 / 待运行':loginText)+'</span></div><div class="wide"><span class="label">绑定账号</span><span class="value">'+esc(s.boundAccount||'未绑定')+'</span></div>'+orderRule+'</div>':'<div class="run-grid"><div><span class="label">Collector 版本</span><span class="value mono">'+esc(s.buildCommit||'UNBUILT')+'</span></div><div><span class="label">1688 登录</span><span class="value">'+loginText+'</span></div><div class="wide"><span class="label">绑定账号</span><span class="value">'+esc(s.boundAccount||'未绑定')+'</span></div>'+orderRule+'<div><span class="label">运行模式</span><span class="value">'+mode+'</span></div><div><span class="label">当前阶段</span><span class="value">'+esc(phaseLabels[s.currentPhase?.name]||s.currentPhase?.name||'准备中')+'</span></div><div><span class="label">当前订单</span><span class="value">'+(s.currentOrder?'…'+esc(s.currentOrder.slice(-6)):'尚未选择')+'</span></div><div><span class="label">当前订单日期</span><span class="value">'+dateText(current?.order_time)+'</span></div><div><span class="label">当前商品</span><span class="value">'+(s.currentProductOrdinal?(s.currentProductOrdinal+' / '+(current?.product_line_count||'?')):'尚未处理')+'</span></div><div><span class="label">阶段耗时</span><span class="value">'+duration(s.phaseElapsedSeconds)+'</span></div><div><span class="label">本单耗时</span><span class="value">'+duration(s.orderElapsedSeconds)+'</span></div><div class="wide"><span class="label">正在处理第 '+(s.currentOrderIndex||done||0)+' / '+(total||'?')+' 单 · '+percent+'%</span><div class="progress-track"><div class="progress-bar" style="width:'+percent+'%"></div></div></div></div>';
const sum=s.summary||{};const stats=[['最近 7 天发现',sum.recentOrders||0],['可收集',sum.eligibleOrders||0],['完成',sum.collectedComplete||0],['已处理跳过',sum.alreadyComplete||0],['需检查',sum.reviewRequired||0],['失败',sum.failed||0]];q('#stats-panel').innerHTML=stats.map(x=>'<div class="stat"><b>'+x[1]+'</b><span>'+x[0]+'</span></div>').join('');const so=s.systemOrders||{};q('#system-panel').innerHTML='<span class="label">正式输出目录</span><div class="output-path">'+esc(so.root||'未配置')+'</div><div class="system-summary"><div><b>'+(so.nextNumber?'系统订单 '+so.nextNumber:'需检查')+'</b><span>下一个系统订单</span></div><div><b>'+(so.allocatedCount||0)+'</b><span>已分配</span></div><div><b>'+(s.processedOrderCount||0)+'</b><span>永久已处理</span></div></div><button type="button" data-action="open-system-orders">打开系统订单文件夹</button>';setRootFolderBusy(folderActionBusy);
const diagnostics=[['Chromium',s.browserOpen?'已打开':'未打开'],['只读诊断',s.diagnosticActive?'正在检查订单尾号…'+String(s.diagnosticOrder||'').slice(-6):'未运行'],['runId',s.runId||'无'],['扫描顺序','最新 → 最旧'],['收集队列','最旧 → 最新'],['队列建立时间',dateText(s.queueCreatedAt)],['队列候选',s.queueCandidateCount||0],['队列最早订单',dateText(s.oldestCandidateTime)],['队列最新订单',dateText(s.newestCandidateTime)],['表格显示','最新优先'],['上次扫描',dateText(s.lastScanAt)],['每页订单',s.activePageSize+(s.pageSizeFallback?'（安全降级）':'')],['缓冲页读取',sum.bufferOrdersReadNotPersisted||0],['历史追踪',sum.historicalTracked||0],['索引存储','Collector内部资料'],['staging 待发布',s.stagingOrderCount||0],['metadata',s.metadataFileCount||0],['partial',s.partialFileCount||0],['failures 订单',s.failureOrderCount||0],['runtime',formatBytes(s.runtimeBytes||0)],['logs',formatBytes(s.logBytes||0)],['locks',s.lockFileCount||0],['内部资料',formatBytes(s.stagingBytes||0)],['正式资料',formatBytes(so.formalBytes||0)],['phase timeout',s.currentPhase?.timeoutSeconds?s.currentPhase.timeoutSeconds+' 秒':'无'],['原始状态',s.status]];q('#diagnostics').innerHTML=diagnostics.map(x=>'<div class="diagnostic"><span class="label">'+x[0]+'</span><span class="value">'+esc(x[1])+'</span></div>').join('');const notice=q('#notice'),noticeText=s.diagnosticActive?'正在只读检查打印页，不会重新下载或发布订单。':runtimeNotice(s),hasWarnings=Boolean(so.warnings?.length&&!s.lastError);notice.textContent=noticeText;if(hasWarnings)notice.textContent+=' 编号警告：'+so.warnings.join('；');notice.hidden=s.status==='COMPLETED'&&!hasWarnings&&noticeText==='最近 7 天收集已经结束。';const busy=Boolean(s.runActive||s.diagnosticActive),recoverable=s.status==='PAUSED'&&s.pauseReason==='INTERRUPTED_BY_SHUTDOWN';document.querySelectorAll('[data-action="collect"],[data-action="one-order"],[data-action="scan-only"],[data-action="retry-failed"]').forEach(b=>b.disabled=busy||recoverable);q('[data-action="pause"]').disabled=!s.runActive||s.status==='PAUSED';q('[data-action="resume"]').disabled=s.diagnosticActive||s.status!=='PAUSED'||(!s.runActive&&!recoverable)||['ORDER_SORT_UNKNOWN','PAGE_SIZE_100_NOT_CONFIRMED','NEXT_PAGE_NOT_CONFIRMED'].includes(s.pauseReason)}
async function refresh(){try{const d=await fetch('/api/status').then(r=>r.json());latest=d.orders;renderDashboard(d.runtime);renderOrders()}catch(e){q('#notice').textContent='无法读取状态：'+e.message}}
document.addEventListener('click',async e=>{const target=e.target instanceof Element?e.target.closest('button'):null;if(!target)return;if(target.hasAttribute('data-dialog-close')){closeOrderDialog();return}if(target.dataset.orderView){renderDialog(target.dataset.orderView);return}const filter=target.dataset.filter;if(filter){currentFilter=filter;renderFilters();renderOrders();return}const action=target.dataset.action;if(action){if(action==='open-system-orders'){if(folderActionBusy)return;folderActionBusy=true;setRootFolderBusy(true);try{const result=await post('/api/open-system-orders');feedback(result.message||'已打开系统订单文件夹。')}catch(err){const message=folderActionError(err);feedback(message,true);q('#notice').textContent=message}finally{folderActionBusy=false;setRootFolderBusy(false)}return}try{if(['collect','scan-only','one-order','retry-failed'].includes(action))await post('/api/start',{mode:action});else if(action==='pause')await post('/api/pause');else if(action==='resume')await post('/api/resume');else if(action==='open-1688')await post('/api/open-1688');else if(action==='open-staging')await post('/api/open-staging');else if(action==='clear-logs')await post('/api/clear-completed-logs');else if(action==='cleanup-preview'){const x=await post('/api/failures/preview');cleanupToken=x.token;q('[data-action="cleanup-confirm"]').disabled=!x.count;q('#notice').textContent='可清理 '+x.count+' 个文件，占用 '+formatBytes(x.bytes)}else if(action==='cleanup-confirm'){if(!cleanupToken)return;const x=await post('/api/failures/confirm',{token:cleanupToken});cleanupToken=null;target.disabled=true;q('#notice').textContent='已清理 '+x.deleted+' 个过期失败证据'}await refresh()}catch(err){q('#notice').textContent=err.message}return}const orderAction=target.dataset.orderAction,order=target.dataset.order;if(!orderAction||!order||actionBusy)return;if(orderAction==='ignore'&&!confirm('人工忽略后，该订单不会再自动收集，也不会生成系统订单。是否继续？'))return;actionBusy=true;setOrderActionsBusy(target,true);try{if(['copy','copy-diagnostic-summary'].includes(orderAction)){if(!navigator.clipboard?.writeText)throw new Error('CLIPBOARD_WRITE_FAILED');const current=latest.find(x=>x.order_number===order);await navigator.clipboard.writeText(orderAction==='copy'?order:(current?.diagnostic_result?.summaryText||''));feedback(orderAction==='copy'?'已复制完整订单号。':'已复制脱敏诊断摘要。');return}if(orderAction==='retry-snapshot-images'&&!confirm('确认已人工检查此订单的真实快照主图？本次仅恢复此订单；再次失败后停止，不自动重试。'))return;const result=await post('/api/order/action',{action:orderAction,orderNumber:order,confirmSnapshot:orderAction==='retry-snapshot-images'?'CONFIRMED':undefined,reason:orderAction==='ignore'?'用户在订单详情中确认人工忽略':undefined});feedback(result.message||'操作已完成。');if(result.result){const current=latest.find(x=>x.order_number===order);if(current)current.diagnostic_result=result.result;renderDialog(order)}if(['retry-snapshot-images','retry-pdf-publish','retry-manifest-publish','republish-system-order','ignore','unignore'].includes(orderAction))closeOrderDialog();await refresh()}catch(err){const message=orderActionError(err,orderAction);feedback(message,true);q('#notice').textContent=message}finally{actionBusy=false;setOrderActionsBusy(target,false)}});
q('#order-dialog').addEventListener('click',e=>{if(e.target===q('#order-dialog'))closeOrderDialog()});
renderFilters();refresh();setInterval(refresh,1500);
</script></body></html>`;
}
