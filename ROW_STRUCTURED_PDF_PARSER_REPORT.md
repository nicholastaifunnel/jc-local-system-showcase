# Row-Structured 1688 PDF Parser Report

## Scope and decision

`deterministic-parser-v7` replaces SKU-anchored buyer-preview parsing with a row-structured state machine. Continuing to add SKU regular-expression exceptions was stopped because it made a non-factual presentation field decide whether a factual product row existed. SKU is now parsed only after a sequence-led row has been confirmed.

The readable PDF text layer remains the sole source of order facts. DeepSeek, OCR, images, database state, and the `货品总量` footer do not create or alter product rows or quantities.

## Old online versus local v6 comparison

The old online reference was read-only at `C:\Users\HP\Desktop\JC SYSTEM\src\lib\order-pdf-deterministic-parser.ts`. Both systems use `pdf-parse` **2.4.5** and `PDFParse.getText()`.

| Copy | Order | `getText()` / normalized lines | Old online result | Local v6 result | Finding |
| --- | --- | --- | --- | --- | --- |
| 211 | 5121770940185006438 | Same 892-character text and same normalized lines | 1 row / 10 | 1 row / 10 | `2 -` was absorbed into row 1 |
| 210 | 5121341283088006438 | Same 1,160-character text and same normalized lines | 5 rows / 150 | 4 rows / 120 | Local v6 rejected `4 T207-` as a row start |
| 183 | 5120964396789015620 | Same 916-character text and same normalized lines | 0 rows / 0 | 0 rows / 0 | Leading-`#` SKU never satisfied the old row anchor |

The raw `getText()` output and line-normalized output were recorded during the comparison. The committed corpus preserves the de-identified product-table portions, including the original sequence/SKU/tail layout, rather than committing private PDFs or buyer details.

Sequence lines were `1 00000` / `2 -` (211), `1 1` through `5 1` including `4 T207-` (210), and `1 #523262` / `2 #523262` (183). Product names are on subsequent lines, not on the SKU line.

The online system was not truly complete for 211 or 183. Its lack of a warning was not proof of completeness: it had no fail-closed Coverage Gate, so a partial import could look ordinary after the fact. Local v6 lost rows at `parseBuyerPreviewRowStart`, where sequence recognition was coupled to the narrow SKU form.

## v7 state machine and SKU design

The buyer-preview parser now follows `TABLE_HEADER → ROW_START(sequence) → ROW_CONTENT → ROW_TAIL → ROW_COMPLETE`.

- `ROW_START` accepts a plausible sequence only inside a confirmed product table. It filters table/footer/page noise and obvious numeric specification fragments, but does not require a SKU.
- `ROW_CONTENT` retains all candidate content until the tail is parsed. Repeated headers, page artifacts, and footer text are ignored.
- `ROW_TAIL` accepts integer, 1- and 2-decimal amounts; `0.00`, negative discounts, and `+0.01` adjustments; and the supported Chinese units, including existing forms such as 张 and 袋.
- `ROW_COMPLETE` requires sequence, name, positive quantity, parseable price, and parseable amount. Failed candidate blocks are retained with sequence, raw block, reason, and line range.

After confirmation, SKU parsing produces `rawSku` and `normalizedSku`. Normal SKU punctuation is `[A-Za-z0-9#._/-]`; a lone hyphen yields `rawSku: "-"`, `normalizedSku: null`, and `sku_placeholder`; an absent/invalid candidate yields `sku_missing`. SKU warnings are non-blocking. The existing `itemNumber` receives `normalizedSku` for compatibility.

Rows are identified by order plus sequence. Repeated SKU values are retained. Duplicate sequences are never deduplicated: they become `duplicate_sequence` and block formal writes.

## Coverage Gate and writes

Each buyer-preview order now exposes `parsedProductCount`, `parsedQuantitySum`, `declaredQuantityTotal`, sequences, duplicate sequences, and unparsed candidate rows. `complete` requires a nonzero row count, exact quantity coverage, no duplicate sequence, and no high-confidence unparsed candidate. Missing text/table is `unsupported`; every other failed condition is `incomplete`.

Formal import writes and repair plans use this gate. An incomplete parser result can be stored only as a failed source-document audit record; it cannot write products. No quantity residual is ever used to create an unknown row or modify a quantity.

## Real-PDF regression corpus

`tests/fixtures/1688-buyer-preview-corpus/` contains de-identified text-layer fixtures and expected JSON for Copy 23, 25, 27, 29, 31, 33, 80, 145, 161, 183, 210, and 211. The source PDFs are not committed. The corpus test asserts order/tracking fixtures, sequence, raw/normalized SKU, quantity, unit price, discount, amount, counts, declared total, and completeness for every fixture.

Target acceptance results:

| Copy | Result |
| --- | --- |
| 211 | 2 rows / 20; sequences `[1,2]`; `00000`, `- → null`; complete |
| 210 | 5 rows / 150; sequences `[1,2,3,4,5]`; `1,1,1,T207-,1`; complete |
| 183 | 2 rows / 40; sequences `[1,2]`; `#523262,#523262`; complete |

Repair remains a preview-only capability in this task. Its existing image reconciliation is retained: numeric filenames map by exact sequence, gaps do not shift mappings, existing images are not overwritten, and ambiguous images are not guessed. No formal Repair was run.

## Test isolation and regression results

Vitest and Playwright now require both `TEST_DB_PATH` and `TEST_STORAGE_PATH`; a missing half or any path inside the formal `data` directory fails closed. The E2E suite uses a new temporary database with two synthetic products and one synthetic shipment. A global before/after snapshot compares formal DB SHA-256, mtime, product count, product-image count, and a storage manifest hash.

Formal snapshot after verification: DB SHA-256 `ec9dfee267965629497b53b5e46383f32a74120726e192a5f39b9481bac53763`; mtime `2026-07-13T05:57:59.859Z`; products `680`; product images `589`. The test guards observed no change.

- `npm run lint`: pass; 8 pre-existing warnings, no new warnings.
- `npm run typecheck`: pass.
- `npm run test`: 29 files, 201 tests passed.
- `npm run test:integration`: 19 files, 95 tests passed.
- `npm run test:e2e`: 36 passed, 8 pre-existing conditional skips, 0 failed.
- `npm run build`: pass (existing Turbopack trace warnings only).
- `git diff --check`: pass.

Modified implementation areas: parser core/version, formal import/repair gates, path isolation, Vitest/Playwright setup, corpus builder/fixtures, and parser/integration regression tests. The pre-existing image reconciliation implementation was regression-tested; no production data, images, shipping matching, receiving, export, DeepSeek, OCR, old online code, or formal Repair was modified or executed.

## Final verdict

| Check | Result |
| --- | --- |
| OLD ONLINE PARSER COMPARISON | PASS |
| ROW STRUCTURED PARSING | PASS |
| SKU OPTIONALITY | PASS |
| PLACEHOLDER SKU | PASS |
| LEADING HASH SKU | PASS |
| TRAILING HYPHEN SKU | PASS |
| REPEATED SKU ROWS | PASS |
| COVERAGE GATE | PASS |
| REAL PDF CORPUS | PASS |
| TEST DB ISOLATION | PASS |
| TEST STORAGE ISOLATION | PASS |
| IMAGE RECONCILIATION REGRESSION | PASS |
| FULL FUNCTION REGRESSION | PASS |

Primary implementation commit: `45f1b821bff07e1ccb49f2ab84c7f18827f329bd` — `refactor: parse PDF products by row structure` (not pushed).
