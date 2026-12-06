# Net Product Cost V2 Isolated UI Acceptance Report

Date: 2026-07-16  
Result: `READY_FOR_FORMAL_NET_COST_BACKFILL_CONFIRMATION`

## Runtime

- HEAD: `c17b3f580aad89df85ca41f97d5a78bc42969fba`
- Worktree: dirty before and after; existing task changes and unrelated pre-existing dirty files were preserved.
- Isolated service: `http://127.0.0.1:3850`
- Resolved database: `C:\JC-Local-System\tmp\net-cost-ui\net-cost-ui.db`
- Formal database rejected by path comparison: isolated and formal paths were different.
- Startup command: `npx next start -p 3850` with `TEST_DB_PATH`, `TEST_STORAGE_PATH`, and `JC_LOCAL_DATA_ROOT` pointing to the isolated UI directory.
- Health GET: `{"ok":true,"version":"1.0.0"}`.
- The existing service on port 3847 was not stopped or replaced.

## Product Pool acceptance

At 1366×768, the in-shipment Product Pool was filtered to Shipment 3 and the stable short-name prefix `帆布包-`.

| Product | Short name | Quantity | Displayed cost | Active shape |
|---:|---|---:|---:|---|
| 579 | 帆布包-划桨星星人-27*25*10 | 20 | RM1.72 | active import |
| 580 | 帆布包-星星人-27*25*10 | 20 | RM1.72 | active import |

Both rows remained in the “已入海运 / 点货” tab, showed A5937/A5938, and did not show RM3.62. Reload retained the filter context and both RM1.72 values. Focus image GETs for Product 579 and 580 returned HTTP 200. The UI copy intentionally included only the two focus images; initial unfiltered pages therefore logged expected 404 GETs for non-focus images, without any database write.

Product Pool screenshot: `C:\JC-Local-System\output\playwright\net-cost-v2-isolated-products-1366.png`.

## Receiving acceptance

Shipment 3 (`60984616｜15/7到货`) was opened on the confirmed tab and filtered by `A593`.

| Receiving | Product | Cost | Purchase qty | Received qty | Code | Status | confirmed_at |
|---:|---:|---:|---:|---:|---|---|---|
| 1681 | 579 | RM1.72 | 20 | 20 | A5937 | confirmed | 2026-07-15 07:40:07 |
| 1682 | 580 | RM1.72 | 20 | 20 | A5938 | confirmed | 2026-07-15 07:40:14 |

Reload retained both RM1.72 values. The “修改编号” entry remained present but was not used. Next suggested code remained A6104. Shipment workflow remained `in_progress` and `completed_at` remained null. No save, confirm, code change, cost edit, add-product, or transformation action was invoked.

Receiving screenshot: `C:\JC-Local-System\output\playwright\net-cost-v2-isolated-receiving-1366.png`.

## New Export Preview

Only `GET /api/export/preview?shipmentId=3` was called; Formal Export was not invoked.

| Product | Code | Quantity | Preview cost | Shipment |
|---:|---|---:|---:|---:|
| 579 | A5937 | 20 | RM1.72 | 3 |
| 580 | A5938 | 20 | RM1.72 | 3 |

Preview eligible count remained 187. `export_runs` remained 8 and `export_items` remained 339; no Export file or record was created.

## Historical Export protection

Before and after UI/Preview reads:

- export_runs full-row hash: `eb82a6aed44594bb71d9fc16c0eaf353def18191d0bf265eb9f4cf71a7c6e282`
- export_items full-row hash: `ffffc259d93bfae7f7be85c06683508f3085cdea262fdef36e554cb96214e6bc`
- snapshot_json ordered hash: `4bc3bbe1e274f216ed141a8cd57494a56e558e9699413ebbd29f678af672dc69`
- changedExportRuns: 0
- changedExportItems: 0
- Runs 7 and 8 retained RM3.62 for Products 579 and 580.

## Network audit

The clean Playwright network audit recorded only GET requests:

- Product Pool document/RSC GETs
- `GET /api/shipments?workflowStatus=in_progress`
- `GET /api/products?filter=in_shipment&search=...&shipmentId=3`
- Receiving document/RSC GETs
- `GET /api/receiving?shipmentId=3`
- `GET /api/export/preview?shipmentId=3`
- image GETs and Next.js link-prefetch GETs

POST: 0; PATCH: 0; DELETE: 0. No matching, Repair, Formal Export, cost write, or repeating API request loop occurred. Next.js link prefetch produced finite GET variants only.

## Layout and context

Viewport was 1366×768. Product Pool and Receiving each reported document `scrollWidth=1366` and `clientWidth=1366`, so neither page overflowed horizontally. RM1.72 was fully visible. Product Pool filter/tab/shipment context survived reload. Existing fixed/bulk-action layout was not changed or invoked.

## Database start/end checks

Isolated UI database counts were unchanged:

| Table | Start | End |
|---|---:|---:|
| products | 1,052 | 1,052 |
| receiving_records | 923 | 923 |
| product_transformations | 25 | 25 |
| shipment_product_links | 923 | 923 |
| export_runs | 8 | 8 |
| export_items | 339 | 339 |

Formal database start/end evidence was identical:

- SHA-256: `d3bfd5f613e1ff1fe918761961d5e87d446afe39e897bc3e239cd0cbb1f005e8`
- mtime UTC: `2026-07-16T05:04:37.0353685Z`
- length: 2,183,168 bytes
- counts: orders 332; products 1,052; receiving_records 923; product_transformations 25; shipment_product_links 923; export_runs 8; export_items 339.

## Change and operation statement

`NO_CODE_CHANGE_DURING_UI_ACCEPTANCE`. This round added only this report and Playwright screenshot artifacts. No full test matrix rerun was required. No formal backfill, Formal Export, commit, or push was performed.

READY_FOR_FORMAL_NET_COST_BACKFILL_CONFIRMATION
