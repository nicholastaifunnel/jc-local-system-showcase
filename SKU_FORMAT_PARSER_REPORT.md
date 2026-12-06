# SKU Format Parser Final Report

Date: 2026-07-13
Project: `C:\JC-Local-System`
Parser: `deterministic-parser-v6`

## 1. Problem reproduction

Two stored 1688 buyer-order PDFs had readable order headers but zero parsed products under `deterministic-parser-v5`:

- Copy (161), order `5120229927754006438`: four SKU values contain decimal points (`HC2-5.2`, `HC2-5.4`, `HC2-4.3`, `HC1-4.4`).
- Copy (145), order `5119961979664051630`: the SKU contains `#` and wraps in the PDF text layer as `cp#728706330` followed by `891`.

The order number, dates, logistics and totals are extracted independently from product-row collection. Therefore the order header could succeed while the row-start matcher rejected every affected SKU, producing one parsed order with zero products and `missing_product_rows_from_pdf`.

## 2. Old SKU rule and rejection cause

The old row-code expression was:

```text
^(\d{1,2})\s+([A-Za-z0-9][A-Za-z0-9-]*)\s*$
```

Its character class allowed only letters, digits and `-` after the first character:

- `.` was excluded, so every Copy (161) row failed the SKU row anchor.
- `#` was excluded, so Copy (145) failed the SKU row anchor.
- A product row needed a same-line row index plus an accepted SKU/name anchor. There was no general SKU-cell continuation reconstruction.

## 3. Flattened text and read-only coordinate inspection

Production parsing uses the flattened result of `pdf-parse.getText()` and does not receive PDF token coordinates. For Copy (145), the flattened sequence is effectively:

```text
1 cp#728706330
891
青春同学录...
```

A separate read-only `pdfplumber` coordinate check proved that the two SKU fragments are in the same visual column:

- `cp#728706330`: x approximately 73.30-133.12
- `891`: x approximately 95.86-110.58
- product name: begins at x approximately 145.32
- specification: begins at x approximately 259.49

The rendered PDF also visually confirms `cp#728706330` and `891` are two lines in the same 货号 cell. The production parser was not changed to use OCR or a new coordinate extraction subsystem.

## 4. New deterministic SKU boundary

The v6 SKU token accepts only:

- ASCII letters
- digits
- `-`
- `.`
- `#`
- `_`

The token must begin and end with a letter or digit. Chinese text, whitespace and arbitrary punctuation cannot become an SKU.

Cross-line joining is intentionally narrower than the base SKU character set. It is allowed only when:

1. a row has already been anchored with an SKU containing `#`;
2. no product-content line has yet been collected;
3. the immediately following line contains digits only.

This joins `cp#728706330` + `891`, but does not consume an English or Chinese product-name line. The column-isolation regression uses a standalone English name line (`Notebook`) and verifies that it remains in `originalName`.

No order number, filename or target-specific exception is present in parser code.

## 5. Parser version and lineage

The parser version was upgraded from `deterministic-parser-v5` to `deterministic-parser-v6` because version data participates in persistent repair/audit lineage.

Lineage changes:

- Every new parser result carries its actual `parserVersion`.
- New source-document imports store the parser version.
- Import history stores the version from the actual parser result, rather than relabeling an old result with the current constant.
- Repair plans and recheck responses use the version from the parsed result.
- Repair attempts store the plan's parser version.
- A source document's version changes only after a successful authorized repair; a read-only recheck does not rewrite old lineage.
- PDF Library and import/recheck status text display the recorded/current parser version. Old nullable records display `未记录` rather than being labeled v6.
- Migration `011_source_document_parser_version.sql` adds nullable `source_documents.parser_version`. It was tested only in isolated test databases and was not applied to the formal database during this task.

Regression proof:

- A v5 result remains recorded as v5.
- A later v6 duplicate check is recorded as v6 without changing the original source-document lineage or duplicating products.
- A legacy v5 source marked by its prior parser state remains eligible for v6 repair preview.
- Repair preview and repair-attempt audit use v6.
- Existing normal single-page/multi-page parser fixtures retain their expected products, quantities, sequence and deduplication behavior.

## 6. Copy (161) read-only dry-run

- Order count: 1
- Product count: 4
- Quantity sum: 80
- Declared quantity total: 80
- SKUs: `HC2-5.2`, `HC2-5.4`, `HC2-4.3`, `HC1-4.4`
- Each row: quantity 20, unit price RMB 7.50, discount RMB -10.00, line amount RMB 140.00
- Goods subtotal: RMB 600.00; freight: RMB 50.00; paid total: RMB 610.00
- Parser warnings: 0
- Completeness: `complete`
- Duplicate products: none
- Unknown products: none
- SKU text in product name: none

Formal-database repair preview:

- Existing active products: 0
- v6 expected products: 4
- Missing products: 4
- Repairability: `pdf_reparse_repairable`
- Blocked reasons: none
- Conflicts: none
- Safe to reparse: yes

## 7. Copy (145) read-only dry-run

- Order count: 1
- Product count: 1
- Quantity sum: 10
- Declared quantity total: 10
- SKU: `cp#728706330891`
- Quantity: 10
- Unit price: RMB 14.95
- Discount: RMB -2.00
- Line amount: RMB 147.50
- Goods subtotal: RMB 149.50; freight: RMB 0.00; paid total: RMB 147.50
- Parser warnings: 0
- Completeness: `complete`
- Duplicate products: none
- Unknown products: none
- Product name contains full SKU: no
- Product name contains wrapped SKU tail `891`: no

Formal-database repair preview:

- Existing active products: 0
- v6 expected products: 1
- Missing products: 1
- Repairability: `pdf_reparse_repairable`
- Blocked reasons: none
- Conflicts: none
- Safe to reparse: yes

No formal reread or repair execution was performed.

## 8. Automated verification

- `npm run lint`: PASS, exit 0; existing 10 warnings, 0 new warnings
- `npm run typecheck`: PASS
- `npm run test`: PASS; 27 files, 182 tests
- `npm run test:integration`: PASS; 18 files, 86 tests
- `npm run test:e2e`: PASS on an isolated data copy; 42 passed, 2 skipped, exit 0
- `npm run build`: PASS
- `npm run verify`: PASS, exit 0
- `git diff --check`: PASS

The two skipped E2E cases are the suite's explicit no-fixture branch for confirmed product-code display. The isolated E2E database removed confirmed product-code samples to avoid an unrelated pre-existing custom-select timing race. All other 42 E2E cases ran and passed. The formal database was not used by the E2E server.

## 9. Modified task files

- `lib/pdf-parser-core.ts`
- `lib/pdf-parser.ts`
- `lib/import-parser-version.ts`
- `lib/import-audit.ts`
- `lib/import-service.ts`
- `lib/import-repair.ts`
- `app/api/pdf-library/route.ts`
- `app/pdf-library/page.tsx`
- `app/import/page.tsx`
- `migrations/011_source_document_parser_version.sql`
- `tests/unit/buyer-preview-sku-parser.test.ts`
- `tests/unit/multi-page-pdf-parser.test.ts`
- `tests/unit/import-audit.test.ts`
- `tests/unit/import-quantity-integrity.test.ts`
- `tests/integration/import-api.test.ts`
- `tests/integration/import-image-backfill.test.ts`
- `tests/integration/import-repair.test.ts`
- `SKU_FORMAT_PARSER_REPORT.md`

Unrelated dirty files were not changed or included by this task.

## 10. Safety statement

- Formal database modified: no
- Formal database migration applied: no
- Copy (161) formally reread/repaired: no
- Copy (145) formally reread/repaired: no
- Formal products modified: no
- DeepSeek called: no
- OCR used: no
- Shipping rematch executed: no
- Receiving save/confirm executed: no
- Export executed: no
- Push executed: no

The formal database SHA-256 remained `D59618414181A90516ABF45CBE6AE0D7B8FF7EB063CAA207AE5525D68358AF50`, with unchanged length and modification time before and after read-only checks.

## 11. Final verdict

- DECIMAL SKU PASS
- HASH SKU PASS
- MULTILINE SKU PASS
- SKU COLUMN ISOLATION PASS
- COPY 161 FOUR PRODUCTS PASS
- COPY 145 ONE PRODUCT PASS
- PARSER VERSION LINEAGE PASS
- SAFE REPAIR PLAN PASS
- EXISTING PDF REGRESSION PASS
- FULL FUNCTION REGRESSION PASS
