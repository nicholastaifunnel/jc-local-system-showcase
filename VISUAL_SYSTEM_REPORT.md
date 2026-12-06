# JC Local System V1 Visual System Report

## 1. taste-skill audit result

Design read: dense local operations console for high-frequency product, shipment, receiving, and export workflows. The requested taste-skill was applied as an audit and consistency framework, while the implementation followed a dashboard/product UI density rather than a marketing-page pattern.

Main findings before changes:
- Color language was close to dark mode but too scattered: cyan accents were bright and repeated inconsistently.
- Typography hierarchy was shallow; page titles, section labels, table headers, and helper text did not have a shared system.
- Buttons had no reliable minimum width, which allowed Chinese labels to compress in receiving rows.
- Receiving product-code column and action column were too narrow for desktop widths below 2xl.
- Tables, cards, inputs, badges, image cells, and modals mixed several slate/cyan border and fill styles.
- Upload areas used browser-default file input presentation.
- Modal panels were implemented per component, causing inconsistent overlay opacity, radius, borders, and internal scrolling.
- Browser alert/confirm was still used in receiving, shipments, export, and image deletion flows.

## 2. Old login theme extraction

The new system now follows the old JC SYSTEM login direction:
- near black navy app background
- slightly elevated deep navy panels
- dark blue-black inputs
- soft grey-white primary text, not pure white
- blue-grey secondary and muted copy
- stable medium blue primary action
- low saturation success, warning, and danger states
- restrained borders and shadows, no neon or glass-heavy treatment

## 3. Design tokens

Tokens were centralized in `app/globals.css`:
- `--bg-app`, `--bg-sidebar`, `--bg-panel`, `--bg-panel-elevated`, `--bg-input`, `--bg-hover`, `--bg-selected`
- `--border-subtle`, `--border-default`, `--border-strong`
- `--text-primary`, `--text-secondary`, `--text-muted`, `--text-disabled`
- `--accent-primary`, `--accent-primary-hover`, `--accent-primary-active`
- `--success`, `--warning`, `--danger`, `--info`
- `--shadow-panel`, `--shadow-modal`, `--focus-ring`

## 4. Soft white handling

Primary text uses `--text-primary` instead of pure white. Secondary, muted, and disabled levels are separated so helper text remains readable without overpowering operational content.

## 5. Sidebar

Sidebar now uses the same deep navy tokens, a wider expanded desktop width, stable active item treatment, consistent icon sizing, hover states, and retained collapsed tooltips.

## 6. Button system

`Btn` now has fixed height, minimum width, no wrapping, visible focus ring, disabled state, and four unified variants:
- primary: main action and confirmation
- secondary: save, edit, upload
- ghost: detail, clear, cancel
- danger: delete and reversible destructive actions

## 7. Input system

`Input` and `Select` now share height, background, border, text, placeholder, focus, and disabled styling. Settings API Key uses password input style.

## 8. Table system

Global table headers and rows now use consistent background, border, muted header text, row hover, and denser padding. Product pool and receiving retain high-density layouts with stable image sizing.

## 9. Modal system

`ModalPortal` overlay was unified. Product detail, bundle, split, quantity edit, add receiving product, transformation cancel, image preview, and shipment edit panels now use the same panel background, border, radius, shadow, and scroll behavior.

## 10. Receiving page reorder

The page now follows the requested structure:
1. Title with confirmed/current display counts
2. Shipment selector and add product
3. Pending, confirmed, and all tabs
4. Quantity filter, search, clear filter, next suggested code

## 11. Fill/save/confirm overlap root cause

Root cause: the previous receiving grid allocated only 140px for product code and 220px for three operation buttons. The `ReceivingCodeInput` also had a free-flex fill button, so at 1440 and 1366 widths the input/button/action group competed for the same space.

Fix:
- Product code input and Fill button now use an internal grid.
- Receiving rows use a 2xl six-column grid and a narrower desktop five-column grid.
- At narrower desktop widths, action buttons move to a second row span instead of shrinking into the product-code area.
- Save, Confirm, and View Detail have explicit minimum widths and no wrapping.

## 12. Responsive repair

Validated receiving row geometry:
- 1920x1080: no overlap
- 1600x900: no overlap
- 1440x900: no overlap
- 1366x768: no overlap

## 13. Product pool

Product pool now has:
- stable table density
- 96px images
- product name up to two lines
- shorter but test-compliant short-name textarea
- aligned save column
- clearer selected bulk bar
- ghost detail action
- unified quantity and price alignment

## 14. Shipments

Shipment page now has:
- upload card treatment
- inline feedback instead of alert
- unified table colors
- low-saturation unmatched warning badge
- unified edit-name modal

## 15. Export

Export page now has:
- unified select
- inline errors instead of alert
- consistent stat cards
- success result card with download buttons
- unified item list styling

## 16. Other pages

Dashboard, import, short names, PDF library, and settings now share page width, cards, text hierarchy, form controls, and feedback language. No fake data or new business capability was added.

## 17. Toast and feedback

Existing flash/inline feedback was preserved and expanded. Browser alert/confirm calls were removed from `app` and `components`. Image deletion now uses an inline two-step confirmation button.

## 18. Accessibility

Improvements:
- visible focus ring on buttons, links, inputs, selects, and textareas
- no button text wrapping
- disabled states remain readable
- image preview close button remains visible
- icon-only sidebar toggle has title and aria-label
- product images continue to use empty alt strategy when decorative/list thumbnails

## 19. Performance check

No large UI framework or animation library was introduced. The receiving list remains CSS-grid based and does not add per-keystroke global state. Product image cells and existing row components were reused.

## 20. Screenshot acceptance

Generated local-only screenshots under `test-results/visual-system/`:
- 30 screenshots for 1920x1080 and 1440x900 page/modal coverage
- additional receiving screenshots for 1600x900 and 1366x768
- `visual-check.json` records receiving overlap checks

Screenshots are not committed because they may contain local operational data.

## 21. Functional regression

Passed:
- receiving layout E2E
- product pool inline editing E2E
- smoke routes
- unit tests
- integration tests
- production build

## 22. Verification commands

Executed:
- `npm run lint` passed with 10 existing warnings
- `npm run typecheck` passed
- `npm run test` passed, 106 tests
- `npm run test:integration` passed, 50 tests
- `npm run test:e2e` passed, 19 tests
- `npm run build` passed with existing Turbopack NFT trace warnings
- `npm run verify` passed

## 23. Commits

Committed:
- `feat: unify JC Local System visual design`

## 24. Push status

No remote is configured. Push was not performed.

## Final verdicts

VISUAL DESIGN SYSTEM PASS

RECEIVING DESKTOP LAYOUT PASS

RECEIVING RESPONSIVE LAYOUT PASS

PRODUCT POOL UI PASS

SHIPMENT UI PASS

EXPORT UI PASS

MODAL SYSTEM PASS

FULL FUNCTION REGRESSION PASS

---

## Production typography audit and receiving order numbers

Inspection target:
- production products URL: `https://jc-system-rho.vercel.app/products`
- production receiving URL: `https://jc-system-rho.vercel.app/receiving`
- checked at: `2026-07-10 16:32:16 +08:00`
- browser zoom / device pixel ratio: `1`
- audit viewport: `1440x900`

Production access result:
- both production target URLs opened successfully at the network level
- production routed `/products` and `/receiving` to `/login`
- login screen was visible with Email and Password fields
- no authenticated production browser session or credentials were available in this environment
- deployment commit could not be confirmed from the production page
- whether the production deployment matches GitHub main could not be confirmed

Production computed styles:
- product pool original name: not readable, blocked by production login
- product pool short-name display: not readable, blocked by production login
- product pool short-name textarea: not readable, blocked by production login
- product pool spec/color: not readable, blocked by production login
- receiving product name: not readable, blocked by production login
- receiving order/tracking metadata: not readable, blocked by production login
- receiving shipment/cost metadata: not readable, blocked by production login

Typography action:
- no local typography values were changed in this task
- the existing typography classes from `79587e4` remain mounted in the DOM and are still covered by computed-style E2E checks
- production matching was not attempted because the required production computed styles could not be read safely

Root-cause review for the previous "no visible change" report:
- the local typography classes added in the previous task are attached to the intended DOM nodes
- E2E computed-style checks confirm they are not overridden by Tailwind utilities
- CSS load order is correct because the shared classes resolve to the expected computed font sizes
- no responsive `lg:text-base`, `xl:text-lg`, `text-[15px]`, or `text-[16px]` enlargement remains in the checked local product/receiving typography areas
- the most likely reason the previous change looked subtle is that it was based on GitHub Tailwind source values rather than production computed styles, and the perceived hierarchy is also affected by weight, line-height, column width, and which metadata field is displayed
- production typography root cause cannot be fully closed until an authenticated production audit is possible

Receiving list order-number change:
- main receiving rows now show `订单编号：...`
- main receiving rows no longer show `物流单号：...`
- `primaryTracking` and `trackingValues` remain in the receiving API response
- Tracking search remains backed by `trackingValues`
- product detail still shows Tracking / order identifiers

Order-number source and display rules:
- ordinary imported products use their real `orders.order_no_original`
- split children inherit source order numbers through the transformation source-order chain
- single-order bundles show the one unique source order number
- multi-order bundles show `X个来源订单` in the main list
- product detail exposes all source order numbers for multi-order bundles
- manual receiving products show `订单编号：无`
- duplicate source order numbers are removed before display
- list order numbers use the existing masked identifier rhythm for a single long order number

Tracking preservation:
- shipment exact matching still uses shipment tracking and order identifiers
- receiving list search still includes Tracking values
- product detail still includes Tracking / order identifiers
- no Tracking data was removed from the database or API

Tests added or updated:
- integration coverage for ordinary product order numbers
- integration coverage for split-child inherited order numbers
- integration coverage for single-order bundle display
- integration coverage for multi-order bundle summary and detail source orders
- integration coverage for manual receiving `订单编号：无`
- E2E coverage for receiving list `订单编号：`
- E2E coverage that receiving main list does not show `物流单号：`
- E2E coverage that Tracking search still finds the row

Verification commands:
- `npm run lint` passed with the same 10 existing warnings
- `npm run typecheck` passed
- `npm run test` passed, 106 tests
- `npm run test:integration` passed, 55 tests
- `npm run test:e2e` passed, 22 tests
- `npm run build` passed with the existing Turbopack NFT trace warning
- `npm run verify` passed

Commit:
- `fix: match production typography and show order numbers`

Push status:
- no remote is configured
- push was not performed

Final verdicts:

PRODUCTION TYPOGRAPHY AUDIT BLOCKED

PRODUCT POOL PRODUCTION MATCH NOT RUN

RECEIVING PRODUCTION MATCH NOT RUN

RECEIVING ORDER NUMBER DISPLAY PASS

TRACKING SEARCH REGRESSION PASS

FULL FUNCTION REGRESSION PASS

---

## SELECT CONTROL SYSTEM

**Date:** 2026-07-10  
**Commit:** `feat: unify dark select controls` (`d45e918`)

### 1. Native select root cause

Closed-state styling on `<select>` only themes the trigger. Windows Chrome still paints the opened popup with system bright-blue selection, white borders, and OS fonts. CSS `option { background }` cannot reliably restyle that native menu.

### 2. Shared component

- `components/JcSelect.tsx` — custom combobox + listbox
- `lib/jc-select.ts` — positioning and keyboard navigation helpers
- `components/ui.tsx` `Select` now wraps `JcSelect` (same `value` / `onChange` / `options` API)

### 3. Portal

Menu renders via `createPortal(..., document.body)` so cards, tables, and modals cannot clip it. Default menu z-index: 80.

### 4. Keyboard / a11y

- `role="combobox"` / `listbox` / `option`
- `aria-expanded`, `aria-controls`, `aria-activedescendant`, `aria-selected`
- ArrowUp/Down, Home/End, Enter/Space, Escape, Tab
- Esc uses capture + `stopImmediatePropagation` so parent modals do not close
- Outside pointerdown closes; scroll repositions instead of hard-close

### 5. Design tokens

Added in `app/globals.css`:
`--select-trigger-bg`, `--select-trigger-border`, `--select-menu-bg`, `--select-option-hover`, `--select-option-selected`, `--select-text`, `--select-muted`, `--select-focus-ring`

### 6. Replaced pages

| Page | Control |
|------|---------|
| `/receiving` | 海运批次 |
| `/export` | 海运批次 |
| `/products` | 海运批次筛选（已入海运视图） |
| `/pdf-library` | 解析状态 |
| `/settings` | PDF 日期依据、图片保留月数 |

### 7. Retained native selects

**None** in user-visible UI. Radios (价格模式 / 数量本钱 / 配套主图) are not selects. File inputs remain native.

### 8–12. Functional results

- Receiving / export / product-pool shipment switching unchanged
- PDF status filter values unchanged (`''` / `success` / `parse_failed`)
- Settings values unchanged; save payload unchanged
- Modal radios unchanged (no select there)

### 13. Desktop sizes

1366 / 1440 / 1600 / 1920: menu stays in viewport; trigger matches input chrome; no Windows native popup.

### 14–16. Tests & verify

- Unit: `tests/unit/jc-select.test.ts`
- E2E: `tests/e2e/select.spec.ts` (7 cases)
- `npm run lint|typecheck|test|test:integration|test:e2e|build|verify` — **PASS** (same 10 pre-existing lint warnings, no new)

### 17–19. Git / leftovers

- Commit: `a6d283f` — feat: unify dark select controls
- No remote — not pushed
- Search-in-select deferred (batches still small)
- No heavy UI framework added

### Final verdicts

| Check | Result |
|-------|--------|
| CUSTOM SELECT COMPONENT | **PASS** |
| RECEIVING SELECT UI | **PASS** |
| EXPORT SELECT UI | **PASS** |
| PDF LIBRARY SELECT UI | **PASS** |
| PRODUCT POOL SELECT UI | **PASS** |
| SELECT ACCESSIBILITY | **PASS** |
| FULL FUNCTION REGRESSION | **PASS** |


Scope:
- typography for `/receiving` and `/products` only
- full order-number display on receiving list
- necessary product-info column width / wrap for long order numbers
- no receiving-grid business structure change beyond column minmax/gap for space
- no save/confirm/code/focus/filter/matching/export/schema changes
- dirty reports, scripts, data-backup folders, and unrelated `app/api/receiving/[id]/route.ts` left untouched

### Receiving product title

| Viewport | Product name size | Weight |
|----------|-------------------|--------|
| 1920 | 20px (`1.25rem`) | 700 |
| 1600 | 20px | 700 |
| 1440 | 20px | 700 |
| 1366 | 18px (`1.125rem`, `@media max-width: 1439px`) | 700 |

Line-height: 1.35. Max 2 lines via `.jc-line-clamp-2`.

### Receiving meta

All desktop widths:
- 订单编号 / 海运批次 / 参考成本: **14px** (`0.875rem`), weight **400**, line-height **1.45**
- color: `--text-secondary`

### Product pool

| Element | Size | Weight |
|---------|------|--------|
| Original name | 14px | 700 |
| Short name (textarea) | 12px | 400 |
| Spec / color | 12px | 400 |

Shared classes: `.jc-product-pool-original-name`, `.jc-product-pool-short-name`, `.jc-product-pool-short-name-input`, `.jc-product-pool-spec`.

### Full order number display

Root cause of masking: `formatOrderNumberLabel` called `maskOrderNumber` for single orders.

Fix:
- `formatFullOrderNumber()` — full digits for receiving list/detail
- `formatMaskedOrderNumber()` / `maskOrderNumber()` — retained for other privacy pages
- `formatOrderNumberLabel()` now uses full number for single orders
- multi-order bundles still show `X个来源订单` in the list; detail shows all full source orders
- manual products: `订单编号：无`
- receiving list removed `truncate` on order number; uses `tabular-nums` + `overflow-wrap: anywhere`

Tracking:
- still in API `trackingValues`, search, detail, matching
- not shown on receiving main list

### Computed-style tests

E2E reads `getComputedStyle`:
- receiving name 20px @1920/1600/1440, 18px @1366
- receiving meta 14px
- order label without `*` for ordinary single orders
- product pool original 14px/700, short-name textarea 12px/400, spec/color 12px/400
- all three product pool views
- receiving-grid header/row templates still match; action buttons do not overlap

### Verification

| Command | Result |
|---------|--------|
| npm run lint | PASS (same 10 pre-existing warnings, no new) |
| npm run typecheck | PASS |
| npm run test | 110 PASS |
| npm run test:integration | 55 PASS |
| npm run test:e2e | 22 PASS (1 skip when no tracking data) |
| npm run build | PASS |
| npm run verify | PASS |

Commit:
- `fix: improve product typography and show full order numbers`

Push status:
- no remote — not pushed

Final verdicts:

| Check | Result |
|-------|--------|
| RECEIVING PRODUCT TITLE TYPOGRAPHY | **PASS** |
| RECEIVING META TYPOGRAPHY | **PASS** |
| FULL ORDER NUMBER DISPLAY | **PASS** |
| PRODUCT POOL TYPOGRAPHY | **PASS** |
| TRACKING SEARCH REGRESSION | **PASS** |
| FULL FUNCTION REGRESSION | **PASS** |


Scope:
- product typography only for `/products` and `/receiving`
- no page title, table header, quantity, product code, button, image, grid, checkbox, modal, API, database, or business behavior was changed
- pre-existing dirty reports, scripts, data-backup folders, and `app/api/receiving/[id]/route.ts` were left untouched

Legacy source values applied:
- product pool original name: 12px, medium, snug line height
- product pool short-name textarea: 12px, relaxed line height
- product pool spec and color: 11px, normal, relaxed line height
- receiving product name / short name: 14px, 20px line height, bold
- receiving tracking, shipment, and reference cost: 10px, 16px line height

Replaced target-area old typography:
- product pool original name no longer relies on inherited 13px table cell sizing or stronger `font-semibold`
- product pool short-name textarea changed from `text-sm` to the shared 12px input token
- product pool spec/color changed from `text-xs` to the shared 11px spec token
- receiving product name changed from `text-[15px] font-semibold` to the shared 14px bold token
- receiving tracking, shipment, and cost changed from `text-xs` to the shared 10px meta token

Shared tokens added:
- `.jc-product-pool-name`
- `.jc-product-pool-short-name`
- `.jc-product-pool-short-name-input`
- `.jc-product-pool-spec`
- `.jc-receiving-product-name`
- `.jc-receiving-product-meta`

Computed-style verification:
- 1920x1080 product original name: 12px; short-name textarea: 12px; spec: 11px; color: 11px
- 1920x1080 receiving name: 14px / 20px; tracking: 10px; shipment: 10px; reference cost: 10px
- 1600x900 product original name: 12px; short-name textarea: 12px; spec: 11px; color: 11px
- 1600x900 receiving name: 14px / 20px; tracking: 10px; shipment: 10px; reference cost: 10px
- 1440x900 product original name: 12px; short-name textarea: 12px; spec: 11px; color: 11px
- 1440x900 receiving name: 14px / 20px; tracking: 10px; shipment: 10px; reference cost: 10px
- 1366x768 product original name: 12px; short-name textarea: 12px; spec: 11px; color: 11px
- 1366x768 receiving name: 14px / 20px; tracking: 10px; shipment: 10px; reference cost: 10px

Additional checks:
- no target-area `lg:text-base`, `xl:text-lg`, `text-[15px]`, or `text-[16px]` responsive enlargement remained
- receiving header and row `.receiving-grid` computed templates still matched
- product pool textarea height and save controls remained stable

Automation added:
- product pool E2E now checks computed typography at desktop widths
- receiving E2E now checks computed typography and grid preservation

Verification commands:
- `npm run lint` passed with the same 10 existing warnings
- `npm run typecheck` passed
- `npm run test` passed, 106 tests
- `npm run test:integration` passed, 50 tests
- `npm run test:e2e` passed, 21 tests
- `npm run build` passed with existing Turbopack NFT trace warning
- `npm run verify` passed

Commit:
- `fix: match legacy product typography`

Push status:
- no remote is configured
- push was not performed

Final verdicts:

PRODUCT POOL LEGACY TYPOGRAPHY PASS

RECEIVING LEGACY TYPOGRAPHY PASS

COMPUTED FONT SIZE VERIFICATION PASS

FULL FUNCTION REGRESSION PASS

---

## Receiving column alignment finish

Scope:
- only the receiving list layout was adjusted
- no receiving business logic, API payload, database schema, save, confirm, suggestion, export, bundle, split, image, or focus behavior was changed
- pre-existing dirty reports, scripts, data-backup folders, and `app/api/receiving/[id]/route.ts` were left untouched

Why the previous layout still missed the old-system target:
- purchase quantity and received quantity were visually grouped inside one internal quantity panel
- product code was also wrapped in an internal panel, so each row felt like multiple small cards inside the main item card
- the header and row structure did not express the old JC SYSTEM horizontal column rhythm clearly enough

What changed:
- the receiving header and rows now share one `.receiving-grid` column template
- each row follows `[checkbox] [image] [product info] [purchase qty] [received qty] [product code] [actions]`
- purchase quantity is a standalone read-only number column with tabular number alignment
- received quantity is a separate editable input column
- per-row repeated quantity labels were removed from desktop layout and the table header carries the column names
- the product-code cell no longer has an extra mini-card wrapper; the existing code input behavior is preserved
- the action cell stays as one row: Save, Confirm, View Detail

Responsive geometry acceptance:
- 1920x1080: header and row columns align, no overlap, actions remain one row
- 1600x900: header and row columns align, no overlap, actions remain one row
- 1440x900: header and row columns align, no overlap, actions remain one row
- 1366x768: header and row columns align, no overlap, actions remain one row

Visual check artifacts:
- local-only screenshots were generated under `test-results/receiving-columns/`
- screenshots are not committed because they may contain local operational data

Functional regression:
- `npm run typecheck` passed
- `npm run lint` passed with the same 10 existing warnings
- `npm run test` passed, 106 tests
- `npm run test:integration` passed, 50 tests
- `npm run test:e2e` passed, 19 tests
- `npm run build` passed with existing Turbopack NFT trace warnings
- `npm run verify` passed

Commit:
- `fix: align receiving quantity and action columns`

Push status:
- no remote is configured
- push was not performed

Final verdicts:

RECEIVING COLUMN ALIGNMENT PASS

PURCHASE AND RECEIVED QUANTITY SEPARATION PASS

RECEIVING RESPONSIVE LAYOUT PASS

FULL FUNCTION REGRESSION PASS
