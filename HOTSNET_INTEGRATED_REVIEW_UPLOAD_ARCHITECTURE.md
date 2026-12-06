# Hotsnet integrated review and upload — architecture baseline

Date: 2026-09-23
Document status: task architecture analysis; current code is authoritative.
Start HEAD: `4fbb785629c200f30626eec54471f81bf03b02c9` (`master`, `origin/main` 0 ahead / 0 behind).

## Current path

The standard page runs Prepare, a separate Dry Run, then a large-job plan and a second start request. `processDryRunItem()` searches and opens each product, checks the edit-page code and main-image input, and records `MATCHED`. `processUploadItem()` repeats the same browser search and checks before binding and saving. Thus **CURRENT_BROWSER_SEARCHES_PER_SUCCESSFUL_ITEM=2** (one Dry Run, one upload). The page requires the import checkbox, typed `UPLOAD`, and a confirmation modal after planning. The Dry Run also acts as an earlier manual stage; **CURRENT_OWNER_WRITE_APPROVAL_STAGES=2** in the owner workflow.

## Target path

Prepare and Preflight remain. One explicit **开始审核并上传** action submits the import checkbox and the internal `UPLOAD` sentinel to one server endpoint. That endpoint validates, freezes the plan, takes the existing global lock, and starts one large job. Each child run uses the existing `processUploadItem()`; it records `MATCHED` and immediately continues on the same browser page to backup, bind, pre-save code recheck, one save, and saved-image verification. **NEW_BROWSER_SEARCHES_PER_SUCCESSFUL_ITEM=1** and **NEW_OWNER_WRITE_APPROVAL_STAGES=1**.

## Safety boundary

Retain READY-only selection, blocking Preflight, Formal Export/Excel/ZIP/summary hashes, prepared manifest and image integrity, prior SUCCESS/manual success exclusions, `SAVED_UNVERIFIED` and `saveAttempted` exclusions, unique exact search result, edit-page product-code check, main-image input check, existing-image backup, exactly one bound file with name/size/MIME checks, pre-save product-code recheck, save-attempt persistence before the click, `saveOnce()`, post-save verification, and no automatic retry after an uncertain save. Zero, ambiguous, and non-exact results remain `SKIPPED` with no bind or save. The old independent Dry Run round trip and its `MATCHED` selection prerequisite are the redundant parts.

## Compatibility and idempotency

New parent documents should use `schemaVersion: 3`, `validationMode: inline-exact-match`, and no `dryRunId`. Existing schema 1/2 documents keep their exact frozen-plan and Dry Run validation contracts, including `WAITING_CONFIRMATION`; the application must never auto-start historical waiting jobs. Keep all legacy Dry Run routes, records, viewers, and single-batch APIs.

The new idempotency identity must include prepare ID, Export run ID, frozen source artifact hashes, sorted selected codes, item failure policy, and validation mode. A repeated request returns the same parent. A `PREPARED` parent with no live coordinator can continue startup; a live parent is returned without another spawn. Source revalidation immediately before spawn and the global active lock remain mandatory. Child batches stay capped at 10, parent at 200/20, and execute serially. No SQLite migration is needed.

## Baseline protection

The initial worktree had 4 modified tracked reports, 18 untracked files, and no staged files. Their paths and SHA-256 values were recorded before implementation; none are in the intended Hotsnet code path. No production Hotsnet save or Collector action is part of development or verification.
