# JC Local System

Sanitized public showcase copy of **JC Local System**, the internal operations tool used by **JC Book House**, a Facebook live-shopping business.

It is a Windows-local app for product import, sea-freight shipment matching, receiving, restocking, official live-export, Google Sheets sync, and live-image upload (Hotsnet). A companion tool, **1688 Order Collector** (port 3858), scans shipped 1688 orders and prepares “system order” folders for manual import into the main app (port 3847).

This repository is a clean snapshot of the current source with no git history. Real operational Excel samples and order-time audit JSON that contained live 1688 purchase-order records have been omitted. Databases, secrets, tokens, and customer data are not included.

> **AI / developer entry point:** [`docs/00_JC_SYSTEM_MASTER_INDEX.md`](docs/00_JC_SYSTEM_MASTER_INDEX.md)
> Read before changing code: [`docs/04_FROZEN_BUSINESS_RULES.md`](docs/04_FROZEN_BUSINESS_RULES.md), [`docs/14_SECURITY_AND_SECRET_HANDLING.md`](docs/14_SECURITY_AND_SECRET_HANDLING.md)

## AI and developer entry

The current system index:

docs/00_JC_SYSTEM_MASTER_INDEX.md

Before changing code, also read:

- AGENTS.md
- docs/04_FROZEN_BUSINESS_RULES.md
- docs/14_SECURITY_AND_SECRET_HANDLING.md

Historical notes live in `docs/archive/` and must not be treated as current implementation or operating guidance.

## Repository

- Showcase repository: https://github.com/nicholastaifunnel/jc-local-system-showcase
- Typical local path: `C:\jc-local-system`
- **Do not** use the old repository `nicholastaifunnel/jc-system`

## Ports

| Service | URL |
|------|-----|
| JC Local System | http://localhost:3847 |
| 1688 Order Collector | http://localhost:3858 |

## First-time install

Double-click `install.bat` (dependencies, native modules, Hotsnet Playwright, `db:migrate`).

Collector first-time setup: `tools\1688-order-collector\install.bat`.

## Daily start / stop

```bat
start-jc-local.bat
stop-jc-local.bat
tools\1688-order-collector\start-1688-collector.bat
```

Development: `npm run dev` (still port 3847).

## Documentation index

Full operations and frozen rules are in `docs/00`–`docs/15`. Daily steps are in [`docs/03_DAILY_OPERATIONS_RUNBOOK.md`](docs/03_DAILY_OPERATIONS_RUNBOOK.md).

## Data and security

- Production database: `data/jc-local.db` (**not** in Git)
- System orders: `Desktop\JC SYSTEM 订单\系统订单\`
- Google credentials: `%LOCALAPPDATA%\JC Local System\`
- Example environment variables: [`.env.example`](.env.example)

Do not commit: databases, PDFs, real images, browser profiles, tokens, or customer data.

## Verification

```powershell
npm run lint
npm run typecheck
npm run test
npm run test:integration
npm run build
npm run verify
npm run test:e2e
```

```powershell
cd tools\hotsnet-image-uploader
npm test
```

```powershell
cd tools\1688-order-collector
npm test
```

Tests must use an isolated database and fake adapters. Do not connect to the production database or real Hotsnet/Sheets unless the operator has explicitly authorized it.
