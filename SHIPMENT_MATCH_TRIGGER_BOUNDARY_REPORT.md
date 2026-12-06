# Shipment Match Trigger Boundary Report

## Result

- Start HEAD: `93c5f39363ba51467e8372967dfc02afcf12a38d`.
- Implementation commit: `a6db32c987c01dce802362a485017c743cf52382` (`fix: separate shipment matching from reads`).
- Migration: not required.

## Boundary

- Old GET chain: `/api/shipments` and `/api/dashboard` called `getShipmentTrackingCoverageCounts`, which ran `analyzeTrackingRow → findAllActiveProductsByExactTracking` for every shipment tracking.
- New read boundary: `readPersistedShipmentMatchSummaries` reads only shipment tracking rows, active PDF–shipment matches, match evidence, manual pulls, shipment links, and receiving-derived workflow state. It imports no matching engine and writes nothing.
- Execution boundary: `executeShipmentMatching` is called only from successful shipment import and confirmed `POST /api/shipments/:id/match`. GET never invokes it.
- Initial matching remains an explicit single call immediately after a newly imported shipment’s tracking rows are committed. An empty result is persisted as empty; page opening does not infer another run.

## Additive target matching

- Candidate PDFs come directly from the target shipment’s tracking aliases. There is no alias-to-alias PDF expansion.
- For each directly matched PDF, current active product shape is selected and `attachSourceDocumentToShipment` is reused by import, rematch, and manual whole-PDF pull.
- The existing `UNIQUE(shipment_id, product_id)`, `UNIQUE(shipment_id, source_document_id)` active match index, transactions, and `INSERT OR IGNORE` provide target-scoped idempotency. Existing links and receiving rows are never updated by rematch.
- Tracking, PDF, and product are not globally locked: all uniqueness remains shipment scoped. Existing cross-shipment matching tests confirm the same tracking/PDF/product can independently enter a second shipment.
- Bundle/split output links are already propagated to affected shipments by the shared transformation path. Added regression coverage confirms rematch adds zero after an already-linked item becomes an active split shape.

## Persisted summary and safety

- Coverage source: a tracking is considered saved-matched only when it has active PDF match evidence or an active manual pull. `unmatchedTrackingCount = trackingCount - savedMatchedTrackingCount`.
- Persisted-summary gap: none. Existing match groups, evidence, manual pulls, links, receiving records, and `last_matched_at` cover the UI fields; no schema change was introduced.
- Ordinary GET evidence: an integration test seeds a valid future match, calls shipments/dashboard GET repeatedly, and proves match/evidence/link/receiving counts do not change; the confirmed POST then creates the saved match.
- Rematch requires `{ shipmentId, confirm: true }`; the UI asks for confirmation, disables while running, and reports additions/skips or a zero-additive success message.

## Performance

| Read path | Before audit | After (5 warmed read-only runs on formal-data connection) |
|---|---:|---:|
| `/api/shipments?workflowStatus=all` | 25.83–27.44s | persisted-summary query 1.57–2.03ms |
| `/api/shipments?workflowStatus=in_progress` | 15.69–16.31s | same read model |
| `/api/dashboard` | 27.20–27.95s | same read model |

The post-change measurement covers six shipments and 416 tracking rows. Candidate analysis remains intentionally available only to the target-shipment write operation.

## Tests

- `npm run lint`: PASS (0 errors; existing warnings include tracked Playwright trace resources).
- `npm run typecheck`: PASS.
- `npm run test`: PASS (30 files, 210 tests).
- `npm run test:integration`: PASS (22 files, 105 tests).
- `npm run build` and `npm run verify`: PASS.
- `git diff --check`: PASS.
- Directed Playwright shipment workflow: PASS (5/5).
- Matching unit/integration coverage includes initial import execution, ordinary GET no-write gate, target additive idempotency, later PDF discovery via rematch, multi-alias PDF deduplication, cross-shipment reuse, completed receiving protection, and active split-shape deduplication.

## Formal data protection

- Start/end business counts: products `1042`; source_documents `332`; shipments `6`; shipment_tracking_items `416`; source_document_shipment_matches `221`; match evidence `236`; shipment_product_links `899`; receiving_records `899`.
- Start/end main DB length: `2,043,904` bytes; mtime: `2026-07-15 09:13:21 UTC`.
- SHA-256 could not be reread because the existing local server holds the main SQLite file without compatible file sharing. The prior read-only SHA was `24E2A69965B8F061889BB663AFD643446510D18701C0A5D15CC7F457D5D7257C`; main-file metadata and all business counts remained unchanged.
- No formal rematch, initial match re-run, manual pull, receiving write, code edit, repair, transformation, export, DeepSeek action, or migration was executed. Not pushed.

## Final gates

- READ PATH DOES NOT MATCH: PASS
- FIRST IMPORT MATCHES ONCE: PASS
- MANUAL REMATCH TARGET SCOPED: PASS
- TARGET SHIPMENT ADDITIVE ONLY: PASS
- EXISTING RECEIVING UNCHANGED: PASS
- COMPLETED RECEIVING UNCHANGED: PASS
- TRACKING CROSS SHIPMENT REUSABLE: PASS
- PDF CROSS SHIPMENT REUSABLE: PASS
- PRODUCT CROSS SHIPMENT REUSABLE: PASS
- SAME SHIPMENT IDEMPOTENT: PASS
- ACTIVE PRODUCT SHAPE DEDUP: PASS
- NO TRANSITIVE PDF EXPANSION: PASS
- PERSISTED SUMMARY READ: PASS
- SHIPMENTS READ PERFORMANCE: PASS
- DASHBOARD READ PERFORMANCE: PASS
- FORMAL BUSINESS DATA UNCHANGED: PASS
