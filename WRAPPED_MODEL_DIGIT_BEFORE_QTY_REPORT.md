# Wrapped Model Digit Before Quantity Tail — Implementation Report

## 1. Git

| Item | Value |
| --- | --- |
| Start HEAD | `627dd35` |
| Finish HEAD | (this commit) |
| Commit message | `fix: join wrapped model digits before quantity tails` |
| Parser version | `deterministic-parser-v10` → **`deterministic-parser-v11`** |
| Push | **NOT PUSHED** |

## 2. Root cause (Copy 401)

Not missing seller item code. `--` already normalizes to `itemNumber = null`.

PDF text soft-wraps 规格 as:

```text
型号：4*5*2.
5 100 0.72 元/个 0.00 72.00
```

Column truth (user-confirmed):

| Token | Column | Result |
| --- | --- | --- |
| `5` | 规格 | join → `型号：4*5*2.5` |
| `100` | 数量 | `quantity = 100` |

Old collector treated `5 100 0.72…` as a new sequence-5 row → row 3 `tail_parse_failed`, coverage `2:600:700`.

## 3. Fix

In `collectBuyerPreviewRowBlocksInRange`, before opening a plausible new row:

- Active row has **no** extractable price tail
- Candidate rest matches standalone quantity/price tail
- Previous line looks like truncated labeled 型号/规格 (or ends with `.*-_/#`)

Then:

1. Append leading digit to previous line (`型号：4*5*2.` + `5`)
2. Push remaining tail as same-row content (`100 0.72 元/个 …`)

Also:

- Soft-wrap join allows `*` + alnum (`12*18*` + `7mm`)
- Single-letter unit wraps join (`2.5m` + `m DIY` → `2.5mm DIY`) while multi-letter English words still keep a space

## 4. Results for Copy 401 text

| Check | Result |
| --- | --- |
| Products | 3 |
| Sequences | 1,2,3 |
| SKUs | null / null / null (`rawSku` `--`) |
| Specs | `型号:12*18*7mm-合金帽`, `型号:12*13*7mm-透明`, `型号:4*5*2.5` |
| Quantities | 300, 300, **100** |
| Coverage | complete / 700 |
| Gate | passes |

## 5. Tests / gates

| Suite | Result |
| --- | --- |
| Unit | **PASS** 289 |
| Integration | **PASS** 199 |
| typecheck | **PASS** |
| lint | **PASS** (0 errors) |
| build | **PASS** |
| `git diff --check` | **PASS** |

## 6. Production safety

Formal DB start=end:

- size `3444736`
- mtime `2026-07-21T06:38:05.939Z`
- SHA256 `32189058b645ef4abe19734ecb1fb7376b43daec4993c41a6773749957c9450b`
- migration **17**

- PRODUCTION DB UNCHANGED
- NO REAL COPY 401 IMPORT EXECUTED
- NO PRODUCTION ORDER OR PRODUCT CREATED
- NO MIGRATION
- NOT PUSHED

## 7. Files

- `lib/pdf-parser-core.ts`
- `lib/import-parser-version.ts`
- `tests/fixtures/buyer-preview-parser-text.ts`
- `tests/unit/buyer-preview-parser-regression.test.ts`
- `tests/unit/multi-page-pdf-parser.test.ts`
- `WRAPPED_MODEL_DIGIT_BEFORE_QTY_REPORT.md`

## 8. User next step

On formal UI (`localhost:3847`), re-import **订单 - Copy (401)** and confirm 3 products / Gate pass. Agent did not perform that write.
