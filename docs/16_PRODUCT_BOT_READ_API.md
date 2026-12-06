# Product Bot Read API v1

document_status: current
authority: Product Bot v1 interface contract; schema and tests remain authoritative

## Scope and authentication

Read-only structured product facts for a Bot. No schema changes and no pricing or
naming rules are inferred. The server reads `JC_BOT_PRODUCT_READER_TOKEN` from its
environment (Next.js also loads local `.env.local`). Generate at least 32 random
bytes, keep the resulting token outside Git, and send it only as
`Authorization: Bearer <token>`. Tokens shorter than 32 characters, unset tokens,
missing headers and incorrect tokens return 401. The sole fixed scope is
`products:read`. Test credentials are generated in memory, never fixture values.

The normal server continues listening on loopback. An external Bot needs a
separately configured private transport or gateway allowing ONLY these Bot GET
routes. Do not expose the whole existing UI/API server: its legacy endpoints use
the local trusted-user model and this token does not secure those endpoints.
This change does not deploy a gateway, expose a network port, restart the running
server, or install a production token.

## Endpoints

| GET endpoint | Result |
|---|---|
| `/api/bot/v1/products?limit=50&offset=0` | Current effective products, ordered by ID descending |
| `/api/bot/v1/products/:id` | One current effective product with source/current facts and field provenance |
| `/api/bot/v1/product-learning-samples?limit=50&offset=0` | Products whose current name revision has matching manual-edit evidence, nonblank short name and a saved selling price |
| `/api/bot/v1/products/:id/image` | Current active bound image |
| `/api/bot/v1/products/:id/source-image` | Original image verified by persisted import manifest, document hash, sequence and image hash |

Lists return `{ items, pagination: { limit, offset, total, hasMore } }`.
`limit` is an integer from 1 to 100; `offset` is a nonnegative safe integer.
Duplicate/unknown parameters and invalid numbers return 400. There are no
`edited` or `recent` query parameters. Pagination is stable by ID within each
request's read transaction; users can still change data between requests.

POST, PATCH, PUT and DELETE on every defined endpoint return 405. Unsupported
paths return 404. HEAD uses the authenticated GET behavior and has no body.
Responses are private/no-store; missing products/images return 404. Internal
failures return a generic 503 without SQL, filesystem paths or exception text.

## Fact provenance

| JSON field | Existing source / interpretation |
|---|---|
| `source.originalName` | `products.original_name` of a proven original import row |
| `source.originalColor`, `originalSpec` | Original row's `original_color`, `original_spec`; blank becomes null |
| `source.purchasePriceRmb`, `originalLineTotalRmb` | `original_unit_price_rmb`, `original_line_total_rmb`, as stored |
| `source.sourceOrder` | `orders.order_no_original`, always a string |
| `source.sourceProductIndex`, `sourceProductId` | Proven source row's `pdf_item_index` and ID |
| `source.originalImageUrl` | Unique persisted source-image manifest asset; null if unavailable |
| `current.shortName` | Exact live short name from `products.short_name`; blank becomes null, never falls back to original name; use this as the learning target |
| `current.name` | Compatibility/UI label: `short_name || original_name`; therefore NOT always a live short name |
| `current.displayLiveName` | Existing `composeLiveDisplayName` with `live_name_suffix` |
| `current.sellingPriceMyr` | Exact `products.selling_price_myr` value; null and zero remain distinct |
| `current.referenceUnitCostMyr` | Current editable reference cost, not claimed to be original purchase price |
| `current.manualNameEditVerified` | Manual-edit audit matches current short name and current revision |
| `image` | Current active `product_images` binding and safe image availability |

`fieldSources` describes each source and reasons for missing provenance. Original
import facts are already preserved in products; no duplicate fields are added.
Import/audit records are not returned wholesale. Split children may have their
current name in `original_name`, so provenance follows verified original-import
evidence through same-document/order/item parent relations (bounded/cycle-safe).
Manual products, bundles and unverified lineage return null source facts rather
than treating current names or synthetic zero prices as original imports.
Bundles have no single original item; v1 does not flatten component sources into
one misleading name or price.

`completed` short-name status also includes generated names. Learning samples
require matching `short_name_manual_edit` evidence; this is evidence of an edit,
not an assertion of final user approval. Older edits without that audit remain
readable through products but are not automatically certified learning samples.
No price history reconstruction or recalculation occurs. JSON numbers follow the
existing API's SQLite REAL/JavaScript number convention, with explicit RMB/MYR
field names (6.90 may serialize as 6.9).

## Read-only and image boundary

Routes call the product read service with a `readonly + fileMustExist` SQLite
connection and `query_only=ON`, closed after each read transaction. They never
call startup, migrations, backups, repair, import or audit-write functions.
Existing active-product filtering, display-name composition, original-import
evidence, current image binding, and verified source-image loading are reused.
There is no SQL in the routes and no user-provided SQL or path input.

Images require the same bearer header. Only bound raster files resolving inside
managed image/source-image directories are served; missing files, unsupported
extensions and escaped paths fail closed. Original-image discovery is restricted
to existing manifests: there is no desktop-folder scan, image staging or repair.
Current images are never substituted for missing original images.

Existing application startup can still run migrations/maintenance independently
of these routes. For read-only production verification invoke these new handlers
without booting a second production Next.js server. For HTTP/build validation use
an isolated checkout and synthetic temporary DB/storage.

## Verification

`tests/unit/bot-product-auth.test.ts` covers token failures and query validation.
`tests/integration/bot-product-api.test.ts` exercises real handlers on a synthetic
DB: UI edit/read consistency, manual-name evidence, source lineage, images,
authentication, pagination, write rejection, and full business-table plus DB/WAL
fingerprints before/after. It also proves that an attempted UPDATE through the
reader connection fails.

## Local preview without deployment or persistent credentials

From the project directory, run `npx tsx scripts/preview-bot-products.ts --learning --limit 5`.
This invokes the authenticated API handler in the local process, generating a
temporary token only in memory. It does not listen on a port, write credentials,
start Next.js, run migrations, or modify business data. Omit `--learning` for the
general product list; `--offset 5` reads the next page. Output is real product
data: keep it local. Relative image URLs describe authenticated API routes; this
CLI does not turn them into publicly accessible links or serve the image bytes.

The configuration entry for a separately authorized server deployment remains
`JC_BOT_PRODUCT_READER_TOKEN` (see `.env.example`); it is not configured by this
task. A client on the same machine can then GET the existing loopback server's
Bot routes with a bearer header, once that server is explicitly deployed with
this version and configured by its operator. A cloud Bot cannot directly reach
this machine's localhost. No deployment, persistent credential, new listener or
tunnel is part of the preview workflow.
