# 1688 Order Collector Review Recovery Report

## Outcome

- Start HEAD: `c4a8cdf`
- Fix commit: `02de507` — `fix: recover remaining collector review orders`
- Review orders identified: 2
- Eligible orders before recovery: 51
- Completed before recovery: 49
- Completed after recovery: 51
- Review after recovery: 0
- Failed after recovery: 0
- Real recovery scope: only the two review orders
- Production JC database: unchanged
- Push: not performed

## Review orders and root causes

### `5125546730328060812`

- Initial state: `REVIEW_REQUIRED`
- Initial internal error: `PRINT_PAGE_STRUCTURE_UNKNOWN`
- Products / verified images: 4 / 4
- Initial PDF: `FAILED`
- Initial Manifest: `COMPLETE`
- Retry scope: `PDF_AND_PUBLISH`
- Published result: `系统订单 50`
- Final PDF: 1 page

The current real print page was not the older 1+5+2 or 5+3 split-table
template. It contained one visible product table with four rows and standard
headers. Two item codes contained spaces and descriptive text. The old detail
parser stopped the item code at the first whitespace, so valid print facts
could not match the complete detail facts. The strict matcher rejected the
page, and the second page-validation attempt wrapped that reason as
`PRINT_PAGE_STRUCTURE_UNKNOWN`.

The fix reads the full trailing value after the final `货号:` marker and removes
that same complete value when deriving the specification core. It does not
loosen one-to-one product matching.

### `5125376413873006438`

- Initial state: `REVIEW_REQUIRED`
- Initial internal error: `PDF_PRODUCT_COUNT_MISMATCH`
- Products / verified images: 6 / 6
- Initial PDF: `FAILED`
- Initial Manifest: `COMPLETE`
- Retry scope: `PDF_AND_PUBLISH`
- Published result: `系统订单 51`
- Final PDF: 2 pages

The current real print page also contained one visible product table, this time
with six rows. All six DOM rows matched the detail products. The generated A4
PDF split the sixth product row across the page boundary. Chromium repeated the
table header on page 2, so the PDF text layer placed header text inside the
split product facts and the strict contiguous-content validation failed.

The fix applies print-only CSS that repeats the table header but keeps each
product row intact across page boundaries. PDF normalization also accounts for
the Skia radical glyph used for simplified `页`. The product, order and text
layer checks remain fail-closed.

## Real-page evidence

The two current pages were inspected sequentially using the existing persistent
1688 profile. No transaction action was clicked.

- URL host/path and `order_id`: valid for both orders
- Redirect to login or verification: none
- Captcha signals: none
- iframe/shadow product table: none
- Hidden product template: none
- Real structure: one visible product table per order
- Product rows: 4 and 6
- Corrected mappings: `[0,1,2,3]` and `[0,1,2,3,4,5]`
- Read-only corrected PDF validation: passed for 1 page and 2 pages

## Review actions

The detail dialog and backend now use the backend `retryScope`:

- `PDF_AND_PUBLISH` → `重试 PDF 与发布`
- `MANIFEST_AND_PUBLISH` → `重试 Manifest 与发布`
- `PUBLISH_ONLY` → `重新发布系统订单`

The backend rejects an action whose requested scope does not match the current
safe policy. The folder action now opens the first populated location in this
order:

1. published system order;
2. staging;
3. failure evidence;
4. otherwise returns `LOCAL_ORDER_FOLDER_MISSING`.

The existing confirmation for manual ignore remains in place. Manual ignore was
not used for either recovery.

## Verified file reuse

All ten images were decoded and hashed before recovery. Both retry runs emitted
one `EXISTING_IMAGE_REUSED` event per image, no
`IMAGE_DOWNLOAD_VERIFIED` event, and no snapshot-opening event.

| Order | Image | SHA256 before and after |
|---|---:|---|
| `5125546730328060812` | 1 | `02F2A7C38304A39F8ECBD7DC0A456612529BD2333793CE614386C36A025C22DB` |
| `5125546730328060812` | 2 | `AA4E39E1A7914DAA7CEECFDC4C030270A70F49ECB32814D2A66AE38E09E41514` |
| `5125546730328060812` | 3 | `CE7C1C8DE6DB88EC1A110A3A02B2294CD0013AD6E1A1DB3C41D99C138691A729` |
| `5125546730328060812` | 4 | `EDED4437371F2279ED257CFEA30285022B77128EC06FFA84A473B436BAE8F73E` |
| `5125376413873006438` | 1 | `3AF1367A316E0444EADF571F2496DC73637B5C68595CED1793A5F8DC81934A8F` |
| `5125376413873006438` | 2 | `0A3C19559B214FD43CB7D42FB7D706329B7117E268466F97E2FEDDC24DD5AE2C` |
| `5125376413873006438` | 3 | `E62C63716A64603E99E6230A35BA4B168E019D3C43CF2CEBEAD8CB6F617F15A8` |
| `5125376413873006438` | 4 | `D6DEC5C383AFDC17794D50BB975F21887889E85E03DAB31FBD7EAFC17B3408C7` |
| `5125376413873006438` | 5 | `5647EDD1BC9EE1BA139A0C8A43FFE7E4BA0BE50DC17E81368C4D117237F99CBB` |
| `5125376413873006438` | 6 | `6CA884246E08AE62C72DA366670B2F4F4AF4707C38E60FCFF418D5D8151AB38D` |

## 51/51 integrity audit

Before zero reset:

- Orders in current retained set: 67
- Eligible: 51
- `COLLECTED_COMPLETE`: 51
- `REVIEW_REQUIRED`: 0
- `FAILED`: 0
- `COLLECTING`: 0
- Active runs: 0
- Allocations: 51
- Published folders: 51
- Index allocations: 51
- Index last allocated number: 51
- Pending folders: 0
- `.part` files: 0
- PDF files validated: 51
- PDF text layers and order numbers: passed
- Images decoded: 159
- Image ordinals: continuous in every folder
- Folder shape: exactly one PDF plus `1.ext` through `N.ext`

## Automated verification

- Collector lint: PASS
- Collector typecheck: PASS
- Collector build: PASS
- Collector unit: 14 files / 157 tests PASS
- Collector integration: 4 files / 74 tests PASS
- Collector Playwright: 11 tests PASS
- Main-system unit smoke: 7 files / 69 tests PASS
- Main-system integration smoke: 6 files / 50 tests PASS
- `git diff --check`: PASS

Coverage added includes:

- complete item codes containing spaces;
- current four-row real print facts;
- six-row A4 boundary rendering;
- current single-table print structure;
- PDF-only retry with verified image reuse;
- Manifest-and-publish policy;
- publish-only policy;
- folder fallback priority;
- dynamic Review button labels and actions.

## Zero reset

The authorized dry run found no unknown item.

Before reset:

- DB rows: orders 67, revisions 51, runs 4, events 2096,
  processed history 0, allocations 51
- Metadata: 51 files / 143,745 bytes
- System order folders: 51
- System order PDFs: 51
- System order images: 159
- System order bytes: 68,451,913
- Index last allocated number: 51
- Profile: 1,809 files / 450,010,205 bytes
- Account binding: present

The confirmed reset removed Collector operational records, staging metadata,
runtime evidence, all 51 `系统订单 N` folders, the permanent index and all
allocations. It preserved the browser profile and account binding. The reset
audit was stored outside the cleared operational directories.

After reset:

- orders / revisions / runs / events / processed history / allocations: 0
- staging / metadata / partial / failures / runtime / logs / locks: 0
- system order folders / PDFs / images: 0
- permanent index: absent
- unknown items: 0
- next system order: `系统订单 1`
- active run / last scan / recent error: none
- profile: preserved
- account binding: preserved

The latest management page was opened read-only after reset. It showed READY,
all six counters as 0, an empty order list, no allocated or permanently
processed orders, and next system order `系统订单 1`. No scan was started.
Collector was then stopped, the stale process lock was removed, and port 3858
was verified free.

## Production and external boundaries

Production JC database before and after:

- Size: `3,551,232`
- mtime UTC: `2026-07-22T06:34:43.6997160Z`
- SHA256: `54EE0D9E2624714059F6532554EEFB109F7D533431DB29B6A72A41E221D6F1C5`
- Migration max: 17
- `PRAGMA integrity_check`: `ok`
- `PRAGMA foreign_key_check`: 0

Real 1688 print pages were accessed for read-only diagnosis and the two
authorized PDF recoveries. No product image was downloaded again. No full
seven-day scan was rerun.

- PRODUCTION JC DATABASE WAS NOT MODIFIED
- NO REAL JC IMPORT
- GOOGLE SHEETS UNCHANGED
- FORMAL EXPORT UNCHANGED
- HOTSNET UNCHANGED
- NO MIGRATION
- NOT PUSHED

## Final state

- ALL CURRENT REVIEW ORDERS WERE IDENTIFIED
- REVIEW ROOT CAUSES WERE FIXED
- RETRY ACTIONS ARE FUNCTIONAL
- VERIFIED FILES WERE REUSED
- SUCCESSFUL IMAGES WERE NOT REDOWNLOADED
- ALL 51 ELIGIBLE ORDERS REACHED COLLECTED_COMPLETE
- REVIEW COUNT IS ZERO
- FAILED COUNT IS ZERO
- ALL COLLECTOR DATA WAS CLEARED AFTER VALIDATION
- ALL SYSTEM ORDER FOLDERS WERE DELETED
- NEXT SYSTEM ORDER IS 系统订单 1
- LOGIN PROFILE WAS PRESERVED
- ACCOUNT BINDING WAS PRESERVED
- READY_FOR_USER_CLEAN_COLLECTOR_FROM_ZERO_TEST
