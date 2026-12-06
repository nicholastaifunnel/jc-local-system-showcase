# Product detail direct manual shipment assignment

document_status: current-task-plan
authority: implementation evidence and Owner task contract; subordinate to current code and docs/00,04,14
task_id: C2C-DIRECT-MANUAL-SHIPMENT-ASSIGNMENT-001

## Baseline and protection

START_HEAD=a9125906e49649b962de2a7ee17edb9bebaf6459
ORIGIN_MAIN=a9125906e49649b962de2a7ee17edb9bebaf6459 (also verified with ls-remote)
BRANCH=master; AHEAD=0; BEHIND=0; pre-existing staged files=0.
Twenty pre-existing modified/untracked files have SHA256 baselines in the local TEMP task evidence directory. They are excluded from task changes and commits.
Single Codex executor; no delegation. C2C reads source and sanitized test evidence through the existing workspace connector. No push, real assignment, Receiving write, Google write, Collector change or 1688 action.
C2C_UPDATE_AVAILABLE_DEFERRED: installed reviewer bridge retained for this task.

## Current architecture (verified from code)

1. `shipment_product_links` has matched_order_id/matched_identifier_id, hiding and restock fields, but no general source/provenance field. NULL matched identifiers are ambiguous (restock also uses NULL).
2. `receiving_records.candidate_source` is nullable TEXT added by migration 014, without CHECK. Current code writes only `pdf_tracking_group_candidate`; other receiving creation leaves NULL. This is a code-level inventory, not a production-data dump.
3. Proposed `PROVENANCE_MODEL=existing_candidate_source`: new Receiving only gets `manual_product_assignment`. No current UPDATE matching flow overwrites candidate_source. `ensureShipmentProductReceiving` and PDF attachment use INSERT OR IGNORE. Permanent assign/remove audit retains lifecycle history after deletion. Assignment requires both link and Receiving to be newly created; malformed orphan pairs fail closed. No migration proposed.
4. Historical whole-order pulls have active/removed ledger plus product membership tables (migration 010). Current `pullWholeOrders` delegates to source-document attachment with `manual_tracking_group` evidence in migration 014 tables. Neither mechanism is reused to create direct assignments.
5. Restock is represented by link.restock_status and target shipment/receiving references. Transfer creates a separate link and Receiving through the shared primitive and retains the source as transferred. Removal checks both the selected link and inbound references to its Receiving, including references from other shipments. Any product restock activity blocks removal conservatively.
6. Formal Export requires confirmed Receiving, code, effective active shape, nonhidden link/Receiving and restock_status=none; it does not whitelist candidate_source. Completion only treats `pdf_tracking_group_candidate` specially. New manual drafts therefore remain normal pending work, without changing tracking counts. Export history must join export_items to export_runs on run ID and filter BOTH product and shipment.
7. Safe removal consults products/effective shape, shipment workflow, full link/Receiving state, export_items/export_runs, source-document matches/evidence/product membership, historical manual pull/membership, current real identifier/PDF alias matching, restock inbound targets, and active transformation involvement. It preserves all original logistics/identifier/tracking tables.
8. No new table is required on the currently observed matching paths. Existing transformation cancellation updates preserved Receiving rows without changing candidate_source and rejects missing original rows. Test split/cancel interactions; if a counterexample defeats durable provenance, return to C2C before adding any migration.

## Planned domain contract

`lib/manual-product-shipment-assignment.ts` owns eligibility, readonly state/options, assignment, removal evaluation, removal, provenance and audit. Allow only effective active import/split_child products; reject unknown source types, bundle, manual_receiving, split_parent/inactive. Known creation types found in current source are import, split_child, split_parent, bundle, manual_receiving.

Assignment is one IMMEDIATE transaction: validate positive IDs; re-read product and target; call assertShipmentWritable; reject completed with feature-specific Chinese 409 without suggesting reopen; inspect all existing product links, including hidden/restock/history links conservatively. Same sole target returns ALREADY_LINKED without changing any row or audit; other target/multiple links block (split-first guidance). Recheck orphan Receiving. Call ensureShipmentProductReceiving once for the selected product, quantity=current_quantity, cost=reference_unit_cost_myr, matched IDs=NULL. Require newly created pair, set source only on the new draft, and insert one audit in the same transaction. Never call document/order attachment or automatic matching execution on assignment.

Removal is another IMMEDIATE transaction with fresh evaluation. Only this feature's explicit marker qualifies. Require in_progress, effective active eligible product, draft, no confirmed_at/code/notes/quantity_mode, received_quantity=default_quantity=current_quantity, unmodified cost, no hidden/downstream/restock/transfer/export/active consumption evidence. Creation audit records only IDs, schema/source, quantity/cost baseline and time (no names, tracking or PII); compare when evaluating untouched state. Reject nonmanual, inconsistent and unknown provenance rather than deleting.

Before deleting, resolve independent evidence read-only: (a) real order/inherited identifiers matching actual target tracking, (b) current source-document PDF aliases matching actual target tracking, (c) active source-document membership plus evidence, (d) active historical manual whole-order membership. Reuse existing read-only resolvers, never execute matching (which would attach siblings). If independently supported, remove the manual source marker only, retain both rows and business fields, and retain/record the correct real source classification; if evidence cannot be safely represented, block and preserve. Otherwise delete only the selected Receiving and link, and retain removed history in audit. Audit failure rolls back all writes. Repeated assignment/removal cannot spam audits.

Read state returns every existing shipment with workflow, explicit relationship source (manual assignment, automatic identifier, source-document automatic/manual, historical whole-order, restock, or unknown), Receiving status and safe-remove reason. Unknown NULL evidence is never guessed automatic.

## API and UI plan

STEP 1: domain, TEMP tests, independent C2C PASS then precise domain commit.
STEP 2: product-specific GET options, POST/DELETE shipment-assignment, product detail source/state; strict integer/body validation; 404/409 errors; API and concurrent request tests; independent C2C PASS then precise API commit.
STEP 3: only ProductDetailModal and focused component/helpers; region between original logistics and shipment relations; in_progress selector ordered by existing shipmentListOrderSql; confirmation showing product/name/quantity/target; busy duplicate protection; reload detail without closing; manual source and removal confirmation with blocked reasons; show all legacy links and block new assignment. Original logistics absent text remains truthful: 无（PDF 未提供物流资料）. No tracking input, partial quantity allocation or move button. UI tests then independent C2C PASS and precise UI commit.

## Acceptance and deployment gates

TEMP tests cover all 20 Owner domain cases, all listed UI cases, multi-link legacy, malformed pair rollback, audit failure rollback, receiving edits, inbound restock, real split children, independent automatic evidence before and after explicit matching, and concurrency. Verify exact unchanged snapshots of products, source logistics, order/inherited identifiers and tracking items. No same-order sibling attachment is allowed through either assign or remove.
Full lint/typecheck/unit/integration/build and isolated E2E. Build/E2E use a TEMP source copy with separate build/data/ports. Final reviewer independently checks complete commits/diff/test evidence with P0=P1=P2=0. Only then inspect active jobs/startup maintenance before a safe main-app-only deployment. No production migrations are authorized. Runtime smoke is read-only; Owner performs the first real assignment. Final state only after completion: READY_FOR_OWNER_REAL_ASSIGNMENT_TEST, PUSHED=false.

## STEP 0 independent decision

PLAN_C2C_PASS=true; P0=0; P1=0; P2=0.
Reviewer: https://chatgpt.com/c/6aabd23b-7940-83ec-ae03-5de3a23215ab
PROVENANCE_MODEL=existing_candidate_source (with existing lightweight_audit_logs).
SCHEMA_MIGRATION_CREATED=false.

Mandatory approved refinement: transformation cancellation must reject result-product Receiving/link IDs absent from afterSnapshot.createdReceivingRecordIds/createdShipmentLinkIds. This protects any later relationship, including manual assignment and subsequent matching, and permits cancellation after safe manual removal. It is part of STEP 1, not an optional test finding.

Evidence-preservation precedence: active document membership with verified evidence, active legacy pull membership, unique actual identifier hit, then actual document alias hit. Reject inconsistent or ambiguous evidence. Identifier preservation can set actual matched IDs; persisted document membership uses existing pdf_tracking_group_candidate semantics; legacy/current-alias preservation clears manual ownership and records evidence kind/IDs in removal audit without executing matching or manufacturing memberships. Audit creation baseline is required in addition to the marker for deletion authorization.

## STEP 1 implementation evidence

Domain implemented in lib/manual-product-shipment-assignment.ts; shared creation primitive is unchanged. Added general post-transformation relationship dependency guard in lib/transformation-cancel.ts, after the pre-existing completed-shipment guard.
TEMP domain/primary workflow tests: 95 passed in 5 files. Additional transformation/receiving/matching compatibility: 26 passed in 6 files. Total relevant integration: 121 passed. Focused ESLint and typecheck passed. Initial existing-message precedence failure was corrected and rerun; both failed and passing results are retained through C2C execution records.
Independent SQLite process tests cover simultaneous same/different targets. Exact immutable snapshots, real split child, unconfirm history, creation-baseline checks, orphan pairs, failure rollback, persisted/raw/legacy evidence, scoped export and inbound restock are covered. No migration or production business writes.
STEP_1_C2C_PASS=true; P0=0; P1=0; P2=0; PRECISE_COMMIT_GO=true.

STEP 1 first review found two P1 issues; both repaired before commit. Cancellation now also checks same-row restock/targets/hiding, Receiving provenance, active document/legacy memberships and inbound restock references. Removal uses a logistics-type-only read resolver (tracking_no/logistics_order_no); the old automatic matcher is unchanged. Existing matched metadata must agree with chosen identifier/document/raw/legacy evidence. Added 13 regressions; all 134 relevant tests across 11 files, typecheck and focused lint passed. Second independent STEP 1 review passed after actual seven-file review and execution output 93 verification. Existing 20 workspace files remain byte-identical to their baseline.

## STEP 2 API evidence

STEP 1 commit: d6f871004d7e6dd0aab0786ea95772fde4351910.
GET/POST/DELETE /api/products/[id]/shipment-assignment delegate to the approved domain. Strict positive safe-integer product/shipments IDs and exact one-field mutation body; domain conflicts return 409, missing objects 404, malformed input 400; unexpected errors return generic 500 without SQL/private details. Product detail retains existing shipment fields and adds provenance/workflow/removal eligibility plus assignment state. No mutation is performed by either read route.
API plus domain, transformation-cancel and existing manual-receiving-delete regression: 128 tests across 4 files PASS; focused lint and typecheck PASS. A test-only TypeScript assertion initially used a nonexistent driver property; changed to SQLite total_changes() and reran successfully. HTTP tests cover read-only state, strict validation, product-only creation, pristine Receiving fields, repeated/concurrent requests, stale completed target, legacy multiple links, ineligible sources, safe remove, confirmed/restock/export blocking, alternative-evidence preservation and audit-failure rollback.
STEP_2_C2C_PASS=true; P0=0; P1=0; P2=0; PRECISE_COMMIT_GO=true. Independent reviewer verified all four files and execution output 94. No additional findings.

## STEP 3 UI evidence

STEP 2 commit: 3f91db1ac1135a5f5479d5a6df8f7d3bb2d4429a.
Only ProductDetailModal UI changes. Added product-specific server-filtered selection, blank initial choice, product/quantity/target confirmation, immediate ref-based busy guard, duplicate/escape protection while saving, in-place detail refresh and explicit conflict/network handling. Original logistics remain separate and unchanged. Every relation displays source/workflow; only manual source exposes safe removal, with server-provided reason and preservation explanation. No tracking/partial quantity/move controls.
TEMP worktree established from accepted STEP 2 commit; only candidate modal/test files overlaid for pre-commit UI validation, with source hashes matched to workspace. Independent .next/data/port 3848, Google/Hotsnet fake, startup maintenance skipped. Production build PASS, focused lint/typecheck PASS, 14 browser tests PASS (11 new + 3 existing deletion/unconfirm). Visual inspection identified a narrow selector; widened to the full region, added a width assertion, rebuilt and reran all 14 successfully. Existing source-image-reconciliation Turbopack NFT tracing warning retained; no build error.
Tests cover valid options/completed exclusion, blank selection, confirmation details/cancel/Escape, busy buttons, successful refresh without closing, single-product Receiving/sibling isolation, stale different-target conflict, same-target ALREADY_LINKED, separate original PDF logistics, completed target race, processed removal reasons, all legacy links, real-evidence preservation, network/options retry and empty options. Existing 20 workspace files remain unchanged.
STEP_3_C2C_PASS=true; P0=0; P1=0; P2=0; PRECISE_COMMIT_GO=true. Independent reviewer checked actual UI, shared component contracts and execution output 95; no findings. Final build/E2E will be repeated from the precise accepted commit with no candidate overlay.

## Final regression and fixture isolation

STEP 3 commit: 6eed0db209511cbaca251387d07332ffebc350fc. Clean committed-source full checks: lint PASS (11 existing warnings, no errors); unit 520/66 PASS; integration 449/49 PASS; typecheck and isolated build PASS. First full E2E: 98 passed, 3 existing conditional skips, 2 fixture-isolation failures; all 11 new feature tests passed.
One old Google Sheets date-group test left September 16/17 orders in the shared TEMP DB, contaminating the following recent-seven-day expectation (5 instead of 3). Google business code and this spec were unchanged from START_HEAD. C2C approved test-only teardown of the owning source document with foreign_keys ON; deactivation was rejected because original purchase eligibility intentionally ignores active status. Exact order/count/date/rerun assertions remain unchanged.
The new assignment E2E also left its synthetic completed shipments in the shared suite DB, triggering an old single-option locator's strict-mode failure. Added afterEach cleanup using only IDs created by each new test (export runs, shipments, owned product audit and source document). No shared fixtures or business assertions changed. Focused sequential Google Sheets + assignment + shipment-workflow E2E: 20/20 PASS; lint/typecheck PASS. Full committed-source E2E closure pending after the test-only correction commit.
FIXTURE_REPAIR_C2C_PASS=true; P0=0; P1=0; P2=0; PRECISE_COMMIT_GO=true. Independent review checked outputs 97/98, both teardown scopes, unchanged assertions and three-file commit boundary.
Readonly production snapshots taken around final checks match across all 35 tables; manual assignment audit count remains 0; migrations remain 17. No active import/repair/short-name batches or Hotsnet process observed. Main console contains only its own node and two startup cmd processes. Automatic approval rejected a console-signal graceful-stop probe with only "blocked by policy" supplied; temporary probe was cleaned up separately. Main production process has not been stopped or deployed.
