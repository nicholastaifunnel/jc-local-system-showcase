# JC Local System V1 — Master Spec (Condensed)

> Source of Truth for the local-only JC inventory system. Scope: USA-not-applicable; single-user Windows desktop; no Supabase/Vercel/auth.

## 1. Purpose

Local Web app for importing 1688 PDF orders, optimizing live short names (DeepSeek), matching sea-shipment Excel tracking, receiving/counting, and exporting Live Import packages.

## 2. Safety Boundaries

- Independent directory: `C:\JC-Local-System`
- Old JC SYSTEM is read-only reference only
- No production writes to legacy system
- No Worklist, Lifecycle, accounting, multi-user, or cloud sync

## 3. Tech Stack

| Layer | Choice |
|-------|--------|
| UI | Next.js App Router, React, Tailwind |
| DB | SQLite + better-sqlite3 (WAL, FK ON) |
| Parse | PDF text layer (deterministic), xlsx |
| AI | DeepSeek (short names only, optional network) |
| Test | Vitest, Playwright |
| Port | 3847 |

## 4. Nine Pages (fixed nav order)

1. `/` — 控制台
2. `/import` — 商品导入
3. `/short-names` — 短名优化
4. `/products` — 商品池
5. `/shipments` — 海运
6. `/receiving` — 点货
7. `/export` — 导出
8. `/pdf-library` — PDF资料库
9. `/settings` — 设置

## 5. Core Workflows

### Import

- Parent folder → per-subfolder upload (one PDF + numbered images)
- Deterministic PDF parser for all order facts (no DeepSeek/OCR for facts)
- Global `pdf_item_index`; image `N.ext` maps to product N only (no shift)
- SHA-256 duplicate PDF protection; duplicate order merges identifiers only

### Short Names

- Manual button only; batch size 5
- Accept JSON `short_name` or plain text; fail only on API error/empty

### Shipments

- Excel: 集运单号 → batch no; detail column **单号** → tracking; **物品** → display name
- Never use 包裹号/集运单号 as tracking
- Match on exact normalized identifier → entire order's active products
- Rematch is idempotent; never auto-run on page load

### Receiving

- Default received qty = current product qty
- Product code unique per shipment; auto-suggest next numeric code
- Draft vs confirmed gates export

### Export

- Live_Import columns: 产品名字, 产品数量, 产品单价, 规格
- Image: `{code}.jpg`; block duplicate codes in same batch
- Partial export allowed; missing images OK for Excel

### Maintenance

- Image retention: natural months (default 3); PDF permanent
- Daily DB backup on first start; manual full backup
- Single instance via lock file + port check

## 6. Tracking Normalization

NFKC → trim → remove internal whitespace → uppercase ASCII → **preserve** leading zeros, hyphens, underscores.

## 7. Data Layout

```
data/
  jc-local.db
  files/pdfs|images|shipments/
  exports/
  backups/db|full/
  logs/
```

## 8. Forbidden

Supabase, Vercel, OCR default, auto Matching, auto DeepSeek, fuzzy tracking match, global product code uniqueness, pagination/virtual lists, formal accounting.

## 9. Acceptance (30-point checklist)

See parent implementation instruction §三十二 — all gates must PASS with `npm run verify`.
