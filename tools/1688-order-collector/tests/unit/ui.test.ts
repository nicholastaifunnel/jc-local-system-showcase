import { describe, expect, it } from 'vitest';
import vm from 'node:vm';
import {
  collectorHtml,
  ERROR_LABELS,
  ORDER_STATUS_TONES,
  PHASE_LABELS,
  RUNTIME_STATUS_LABELS
} from '../../src/ui.js';

describe('collector management UI', () => {
  it('labels snapshot recovery as a single-order image action with explicit manual confirmation', () => {
    const html = collectorHtml();
    const source = html.split('\n').find(line => line.startsWith('function retryAction('))!;
    const action = vm.runInNewContext(`(${source})`);
    expect(action({ retryScope: 'IMAGES_AND_PUBLISH' })).toEqual({
      action: 'retry-snapshot-images', label: '仅恢复此订单的缺失图片'
    });
    expect(html).toContain('确认已人工检查此订单的真实快照主图');
    expect(html).toContain("confirmSnapshot:orderAction==='retry-snapshot-images'?'CONFIRMED':undefined");
  });
  it('renders the terminal error instead of stale waiting progress', () => {
    const notice = collectorHtml().split('\n').find(line => line.startsWith('function runtimeNotice('))!;
    const render = vm.runInNewContext(`(${notice})`, { errorSummary: (code: string) => ERROR_LABELS[code] ?? code });
    expect(render({ status: 'FAILED', lastError: 'SCANNING_PAGE_SIZE_TIMEOUT',
      waitProgress: { step: '正在等待订单列表加载', elapsedMs: 99000, timeoutMs: 30000 } }))
      .toBe('最近异常：确认订单列表及分页超时');
  });
  it('renders exactly three primary dashboard panels and collapses diagnostics', () => {
    const html = collectorHtml();
    expect(html.match(/primary-panel/g)).toHaveLength(3);
    expect(html).toContain('data-panel="run"');
    expect(html).toContain('data-panel="stats"');
    expect(html).toContain('data-panel="system"');
    expect(html).toContain('<details class="advanced" id="advanced">');
    expect(html).not.toContain('<details class="advanced" id="advanced" open>');
    expect(html).toContain('<summary>高级诊断</summary>');
    expect(html).toContain('Collector 已就绪，目前没有运行中的任务。');
  });

  it('reuses the JC dark tokens and applies the brighter token only to key information', () => {
    const html = collectorHtml();

    for (const token of [
      'color-scheme:dark',
      '--canvas:#07101f',
      '--sidebar:#060d19',
      '--surface:#101b2e',
      '--surface-elevated:#142238',
      '--soft:#0b1628',
      '--hover:#172842',
      '--selected:#102b4d',
      '--line:#1a2b43',
      '--line-strong:#263a55',
      '--border-strong:#3a5576',
      '--ink:#e7edf5',
      '--secondary:#a9b8ca',
      '--muted:#75869d',
      '--disabled:#516177',
      '--accent:#2f7ddf',
      '--green:#4ea77a',
      '--orange:#d29b45',
      '--red:#c6535b'
    ]) {
      expect(html).toContain(token);
    }
    expect(html).not.toContain('color-scheme:light');
    expect(html).not.toContain('--canvas:#f3f5f1');
    expect(html).not.toMatch(/#fff(?:fff)?\b/i);
    expect(html).not.toMatch(/color:\s*white\b/i);
    expect(html).toContain('body{margin:0;background:var(--canvas);color:var(--secondary)');
    expect(html).toContain('header h1{margin:0;font-size:26px');
    expect(html).toContain('color:var(--ink)');
    expect(html).toContain('.value{color:var(--secondary)');
    expect(html).toContain('.stat b{display:block;font-size:19px;line-height:1.15;color:var(--ink)}');
    expect(html).toContain('.system-summary b{display:block;font-size:17px;color:var(--ink)}');
    expect(html).toContain(
      '.dashboard{display:grid;grid-template-columns:1.15fr 1fr 1.2fr;gap:12px}'
    );
    expect(html).toContain('@media(max-width:1120px)');
    expect(html).toContain('@media(max-width:760px)');
    expect(html).toContain('@media(max-width:430px)');
  });

  it('keeps focus, disabled and dialog states readable in the dark theme', () => {
    const html = collectorHtml();

    expect(html).toContain('button:focus-visible,details.advanced>summary:focus-visible');
    expect(html).toContain('box-shadow:var(--focus-ring)');
    expect(html).toContain(
      'button:disabled{color:var(--disabled);border-color:var(--line);background:var(--selected)'
    );
    expect(html).toContain('dialog::backdrop{background:rgba(2,7,16,.76)}');
    expect(html).toContain('.drawer-head{position:sticky;top:0;background:var(--surface-elevated)');
  });

  it('applies only the approved copy cleanup and hides only duplicate ordinary completion', () => {
    const html = collectorHtml();

    expect(html).not.toContain('独立工具 · 用户主动启动 · 不会自动写入 JC 正式系统');
    expect(html).not.toContain('高级资料与诊断');
    expect(html).toContain('高级诊断');
    expect(html).toContain("+' 笔｜表格：最新优先｜收集：最旧优先'");
    expect(html).toContain(
      "notice.hidden=s.status==='COMPLETED'&&!hasWarnings&&noticeText==='最近 7 天收集已经结束。'"
    );
    expect(html).toContain("if(s.status==='PAUSED')return 'Collector 已暂停。原因：'");
    expect(html).toContain(
      "if(s.status==='LOGIN_REQUIRED')return '请在 1688 专用窗口完成扫码登录。'"
    );
    expect(html).toContain("if(s.lastError)return '最近异常：'");
  });

  it('keeps every order number complete on desktop and mobile without changing other columns', () => {
    const html = collectorHtml();
    for (const heading of [
      '订单',
      '下单时间',
      '1688 状态',
      '收集状态',
      '商品',
      '图片',
      'PDF',
      '系统订单',
      '最近检查',
      '操作'
    ]) {
      expect(html).toContain(`<th>${heading}</th>`);
    }
    expect(html).toContain('white-space:nowrap;word-break:keep-all;writing-mode:horizontal-tb');
    expect(html).toContain('.mobile-orders{display:none');
    expect(html).toContain('.table-wrap{display:none}.mobile-orders{display:grid}');
    expect(html).toContain('table{border-collapse:separate;border-spacing:0;width:100%;min-width:1224px;table-layout:fixed}');
    expect(html).toContain('col.order{width:184px}col.time{width:108px}');
    expect(html).toContain('.order-number{display:block;max-width:100%;color:var(--ink)');
    expect(html).toContain('font-variant-numeric:tabular-nums;white-space:nowrap');
    expect(html).toContain('.order-card .order-number{overflow-x:auto');
    expect(html).toContain("<span class=\"order-number\">'+esc(o.order_number)+'</span>");
    expect(html).not.toContain('shortOrder');
    expect(html).not.toContain('order-short');
    expect(html).not.toContain('text-overflow:ellipsis');
    expect(html).not.toContain("text.slice(0,4)+'…'+text.slice(-4)");
    expect(html).toContain('data-order-view=');
    expect(html).toContain('<dialog id="order-dialog">');
  });

  it('maps every real normalized 1688 status to an exact visual tone with a neutral fallback', () => {
    expect(ORDER_STATUS_TONES).toEqual({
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

    const html = collectorHtml();
    expect(html).toContain(
      "function orderStatusTone(status){return orderStatusTones[status]||'order-tone-neutral'}"
    );
    expect(html.match(/orderStatusTone\(o\.normalized_status\)/g)).toHaveLength(2);
  });

  it('uses the approved dark status colors and the existing completion success token', () => {
    const html = collectorHtml();

    expect(html).toContain('--success-text:#8bd2aa;--success-bg:#153426');
    expect(html).toContain(
      '.tone-ready,.tone-complete{color:var(--success-text);background:var(--success-bg)}'
    );
    expect(html).toContain(
      '.order-tone-receipt{color:var(--success-text);background:var(--success-bg)}'
    );
    expect(html).toContain(
      '.order-tone-shipment{color:#fbbf24;background:rgba(245,158,11,.16)}'
    );
    expect(html).toContain(
      '.order-tone-closed{color:#f87171;background:rgba(239,68,68,.16)}'
    );
    expect(html).toContain(
      '.order-tone-payment{color:#93c5fd;background:rgba(59,130,246,.12)}'
    );
    expect(html).toContain(
      '.order-tone-refund{color:#c084fc;background:rgba(168,85,247,.16)}'
    );
    expect(html).toContain(
      '.order-tone-neutral{color:#cbd5e1;background:rgba(100,116,139,.16)}'
    );
  });

  it('preserves status text, badge geometry, table layout, filters and collection status tones', () => {
    const html = collectorHtml();

    expect(html).toContain(
      "const normalizedLabels={WAITING_PAYMENT:'待付款',WAITING_SHIPMENT:'待发货',PARTIALLY_SHIPPED:'部分发货',READY_TO_COLLECT:'待收货',COMPLETED:'交易完成',WAITING_REVIEW:'待评价',CLOSED:'交易关闭',REFUND_REVIEW:'退款需检查',REFUND_COMPLETED:'退款完成',UNKNOWN:'状态未知'}"
    );
    expect(html).toContain(
      '.status-badge,.pill{display:inline-flex;align-items:center;min-height:24px;padding:3px 8px;border-radius:999px;font-size:12px;font-weight:650;white-space:nowrap}'
    );
    expect(html).toContain(
      'table{border-collapse:separate;border-spacing:0;width:100%;min-width:1224px;table-layout:fixed}'
    );
    expect(html).toContain(
      'col.order{width:184px}col.time{width:108px}col.status{width:108px}col.collect{width:125px}'
    );
    expect(html).toContain(
      'th,td{text-align:left;padding:9px 10px;border-bottom:1px solid rgba(38,58,85,.34);vertical-align:middle'
    );
    expect(html).toContain(
      '.filters button{padding:6px 10px;font-size:12px}.filters button.active{background:var(--selected);color:var(--ink);border-color:var(--accent)}'
    );
    expect(html).toContain(
      "const filters=['全部','待付款','待发货','可收集','已完成','交易关闭','退款检查','未知','失败','需检查']"
    );
    expect(html).toContain(
      "function collectionTone(status){if(['COLLECTED_COMPLETE','LEGACY_IMPORTED'].includes(status))return 'tone-complete';if(status==='COLLECTING')return 'tone-running';if(status==='REVIEW_REQUIRED')return 'tone-review';if(status==='FAILED')return 'tone-failed';return 'tone-neutral'}"
    );
    expect(html).toContain(
      '.tone-running,.tone-scanning{color:#8dc0f4;background:#142d4b}'
    );
    expect(html).toContain('.tone-review{color:#e4bd64;background:#382b11}');
    expect(html).toContain('.tone-failed{color:#e98a91;background:#3c1d24}');
    expect(html).toContain("data-order-view=\"'+esc(o.order_number)+'\"");
    expect(html).toContain('表格：最新优先｜收集：最旧优先');
  });

  it('exposes friendly Chinese status, phase and error mappings', () => {
    expect(RUNTIME_STATUS_LABELS).toMatchObject({
      READY: '就绪',
      SCANNING: '正在扫描',
      COLLECTING: '正在收集',
      PAUSED: '已暂停',
      COMPLETED: '已完成',
      COMPLETED_WITH_REVIEW: '已完成，有订单需检查',
      FAILED: '运行失败'
    });
    expect(PHASE_LABELS).toMatchObject({
      SCANNING_PAGE: '正在扫描订单页',
      OPENING_ORDER_DETAIL: '正在打开订单详情',
      DOWNLOADING_IMAGE: '正在下载商品图片',
      GENERATING_PDF: '正在生成订单 PDF',
      PUBLISHING_SYSTEM_ORDER: '正在发布系统订单文件夹'
    });
    expect(ERROR_LABELS).toMatchObject({
      PRINT_PAGE_STRUCTURE_UNKNOWN: '打印页结构需检查',
      PDF_PRODUCT_COUNT_MISMATCH: 'PDF 商品内容或分页需检查',
      IMAGE_FORMAT_UNSUPPORTED: '商品图片格式不受支持',
      IMAGE_CONTENT_TYPE_INVALID: '商品图片内容无效',
      ACCOUNT_SWITCH_BLOCKED: '当前账号与绑定账号不一致',
      SYSTEM_ORDER_ALLOCATION_CONFLICT: '系统订单编号分配冲突'
    });
  });

  it('renders real backend progress fields without manufacturing idle dash cards', () => {
    const html = collectorHtml();
    expect(html).toContain('s.completedOrderCount');
    expect(html).toContain('s.targetOrderCount');
    expect(html).toContain('s.currentProductOrdinal');
    expect(html).toContain('s.phaseElapsedSeconds');
    expect(html).toContain('s.orderElapsedSeconds');
    expect(html).toContain('处理顺序');
    expect(html).toContain('最旧订单 → 最新订单');
    expect(html).toContain("['扫描顺序','最新 → 最旧']");
    expect(html).toContain("['收集队列','最旧 → 最新']");
    expect(html).toContain("['索引存储','Collector内部资料']");
    expect(html).not.toContain(
      'C:\\\\jc-local-system\\\\data\\\\1688-order-collector\\\\.jc-system-order-index.json'
    );
    expect(html).toContain('s.queueCandidateCount');
    expect(html).toContain('s.oldestCandidateTime');
    expect(html).toContain('s.newestCandidateTime');
    expect(html).not.toContain("['当前阶段',s.currentPhase?.name||'-']");
  });

  it('shows explicit PDF retry, confirmation and visible order-action feedback', () => {
    const html = collectorHtml();
    expect(html).toContain('重试 PDF 与发布');
    expect(html).toContain('retry-pdf-publish');
    expect(html).toContain('重试 Manifest 与发布');
    expect(html).toContain('retry-manifest-publish');
    expect(html).toContain('重新发布系统订单');
    expect(html).toContain('republish-system-order');
    expect(html).toContain('人工忽略后，该订单不会再自动收集，也不会生成系统订单。是否继续？');
    expect(html).toContain('id="action-feedback"');
    expect(html).toContain('data-order-action="open-folder"');
    expect(html).toContain('>打开系统文件夹</button>');
    expect(html).toContain('订单操作失败：');
  });

  it('wires both root-folder buttons to one loading, deduplicated and visible-feedback action', () => {
    const html = collectorHtml();
    expect(html.match(/type="button" data-action="open-system-orders"/g)).toHaveLength(2);
    expect(html).toContain("if(action==='open-system-orders'){if(folderActionBusy)return");
    expect(html).toContain("setRootFolderBusy(true)");
    expect(html).toContain("feedback(result.message||'已打开系统订单文件夹。')");
    expect(html).toContain("finally{folderActionBusy=false;setRootFolderBusy(false)}");
    expect(html).toContain("button.textContent=busy?'正在打开…':'打开系统订单文件夹'");
    expect(html).not.toContain('window.open("file://');
    expect(html).not.toContain("location.href = 'C:");
  });

  it('closes the detail dialog from the empty boolean data attribute without a backend call', () => {
    const html = collectorHtml();
    expect(html).toContain('type="button" class="close-button" data-dialog-close');
    expect(html).toContain("target.hasAttribute('data-dialog-close')");
    expect(html).toContain('function closeOrderDialog(){const dialog=q(\'#order-dialog\');if(dialog.open)dialog.close()}');
    expect(html).not.toContain('if(target.dataset.dialogClose)');
  });

  it('preserves native Escape and optional backdrop closing without trapping focus', () => {
    const html = collectorHtml();
    expect(html).toContain('<dialog id="order-dialog">');
    expect(html).toContain("if(e.target===q('#order-dialog'))closeOrderDialog()");
    expect(html).not.toContain("addEventListener('cancel'");
    expect(html).not.toMatch(/dialog[^{]*\{[^}]*pointer-events:\s*none/);
    expect(html).not.toMatch(/drawer-(?:head|body)[^{]*\{[^}]*pointer-events:\s*none/);
  });

  it('restores modal actions after success or failure and preserves backend retry policy', () => {
    const html = collectorHtml();
    expect(html).toContain("data-policy-disabled=\"'+(!canRetry)+'\"");
    expect(html).toContain("button.disabled=busy||button.dataset.policyDisabled==='true'");
    expect(html).toContain("active.dataset.orderAction==='export-print-diagnostic'");
    expect(html).toContain("'处理中…'");
    expect(html).toContain('finally{actionBusy=false;setOrderActionsBusy(target,false)}');
    expect(html).toContain("if(!orderAction||!order||actionBusy)return");
  });

  it('copies the full order number and exposes readable Chinese failures', () => {
    const html = collectorHtml();
    expect(html).toContain("orderAction==='copy'?order:");
    expect(html).toContain("orderAction==='copy'?'已复制完整订单号。'");
    expect(html).toContain('复制失败，请允许浏览器使用剪贴板后重试。');
    expect(html).toContain('当前订单没有可打开的本地资料文件夹。');
    expect(html).toContain('该本地路径不在允许范围内。');
    expect(html).toContain('无法打开Windows文件资源管理器，请稍后重试。');
    expect(html).toContain("error.userMessage=j.message||''");
    expect(html).toContain("box.setAttribute('role',error?'alert':'status')");
  });

  it('does not label an expired active session as currently verified', () => {
    const html = collectorHtml();
    expect(html).toContain("s.pauseReason==='LOGIN_EXPIRED'?'需要重新登录'");
  });

  it('shows a read-only sanitized print diagnostic workflow only for eligible orders', () => {
    const html = collectorHtml();
    expect(html).toContain('导出脱敏打印页诊断包');
    expect(html).toContain('export-print-diagnostic');
    expect(html).toContain('打开诊断文件夹');
    expect(html).toContain('copy-diagnostic-summary');
    expect(html).toContain('复制诊断摘要');
    expect(html).toContain('打印页中的商品结构与已经读取的');
    expect(html).toContain('项商品不一致，尚未生成PDF。');
    expect(html).toContain('正在只读检查打印页，不会重新下载或发布订单。');
    expect(html).toContain('诊断包已生成：');
    expect(html).toContain('const busy=Boolean(s.runActive||s.diagnosticActive)');
    expect(html).toContain("if(!orderAction||!order||actionBusy)return");
  });
});
