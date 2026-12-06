# JC Local System V1 — Data Model

18 tables from `migrations/001_initial.sql`. All paths in DB are relative to `data/`.

## 1. schema_migrations

| Field | Type | Notes |
|-------|------|-------|
| version | INTEGER PK | Migration version number |
| name | TEXT | SQL filename |
| applied_at | TEXT | Default `datetime('now')` |

## 2. app_settings

| Field | Type | Notes |
|-------|------|-------|
| key | TEXT PK | Setting key |
| value | TEXT | Setting value |
| updated_at | TEXT | Last change |

Default keys: `exchange_rate`, `deepseek_*`, `pdf_date_basis`, `image_retention_months`, `default_product_code`, backup/cleanup timestamps.

## 3. import_batches

| Field | Type |
|-------|------|
| id | INTEGER PK AI |
| parent_folder_name | TEXT |
| started_at | TEXT |
| completed_at | TEXT |
| status | TEXT default `running` |
| report_json | TEXT |

## 4. source_documents

| Field | Type | Constraints |
|-------|------|-------------|
| id | INTEGER PK AI | |
| original_filename | TEXT | |
| stored_path | TEXT | relative path |
| sha256 | TEXT | UNIQUE |
| imported_at | TEXT | |
| source_subfolder | TEXT | |
| parse_status | TEXT | pending/success/parse_failed |
| parse_error | TEXT | |
| order_count | INTEGER | |
| total_rmb | REAL | |
| order_date_min/max | TEXT | |
| shipment_date_min/max | TEXT | |
| import_batch_id | INTEGER FK | → import_batches |

## 5. orders

| Field | Type | Constraints |
|-------|------|-------------|
| id | INTEGER PK AI | |
| document_id | INTEGER FK | → source_documents CASCADE |
| order_no_original | TEXT | |
| order_no_normalized | TEXT | UNIQUE per document |
| ordered_at | TEXT | |
| shipped_at | TEXT | |
| original_total_rmb | REAL | |
| domestic_freight_rmb | REAL | |
| discount_rmb | REAL | |
| exchange_rate_snapshot | REAL | frozen at import |

## 6. order_identifiers

| Field | Type | Constraints |
|-------|------|-------------|
| id | INTEGER PK AI | |
| order_id | INTEGER FK | CASCADE |
| type | TEXT | order_no, logistics_order_no, tracking_no |
| original_value | TEXT | |
| normalized_value | TEXT | UNIQUE(order_id, type, normalized_value) |

Index: `idx_order_identifiers_normalized`

## 7. products

| Field | Type | Notes |
|-------|------|-------|
| id | INTEGER PK AI | |
| order_id, document_id | INTEGER FK | |
| pdf_item_index | INTEGER | global index in PDF |
| original_name/color/spec | TEXT | read-only facts |
| original_quantity/unit_price_rmb/line_total_rmb | REAL | |
| short_name | TEXT | |
| short_name_status | TEXT | pending/completed/failed |
| short_name_error | TEXT | |
| current_quantity | REAL | editable |
| reference_unit_cost_myr | REAL | |
| quantity_cost_mode | TEXT | |
| source_type | TEXT | import, split_child, split_parent, bundle |
| parent_product_id | INTEGER FK | self |
| active | INTEGER | 1=visible |
| notes | TEXT | |
| created_at, updated_at | TEXT | |

## 8. product_images

| Field | Type | Notes |
|-------|------|-------|
| id | INTEGER PK AI | |
| product_id | INTEGER FK | CASCADE |
| stored_path | TEXT | |
| original_filename | TEXT | |
| sha256 | TEXT | |
| imported_at | TEXT | retention basis |
| status | TEXT | active / expired_deleted |
| deleted_at | TEXT | |
| active | INTEGER | |

## 9. shipments

| Field | Type | Constraints |
|-------|------|-------------|
| id | INTEGER PK AI | |
| shipment_no | TEXT | UNIQUE (集运单号) |
| display_name | TEXT | user label |
| source_excel_path | TEXT | |
| source_excel_sha256 | TEXT | |
| imported_at | TEXT | |
| last_matched_at | TEXT | |
| next_product_code | TEXT | per-batch suggestion |

## 10. shipment_tracking_items

| Field | Type | Constraints |
|-------|------|-------------|
| id | INTEGER PK AI | |
| shipment_id | INTEGER FK | CASCADE |
| tracking_original | TEXT | |
| tracking_normalized | TEXT | UNIQUE(shipment_id, tracking_normalized) |
| item_name | TEXT | from Excel 物品 |

## 11. shipment_product_links

| Field | Type | Constraints |
|-------|------|-------------|
| id | INTEGER PK AI | |
| shipment_id | INTEGER FK | CASCADE |
| product_id | INTEGER FK | CASCADE |
| matched_order_id | INTEGER FK | |
| matched_identifier_id | INTEGER FK | |
| created_at | TEXT | UNIQUE(shipment_id, product_id) |

## 12. receiving_records

| Field | Type | Constraints |
|-------|------|-------------|
| id | INTEGER PK AI | |
| shipment_id, product_id | INTEGER FK | UNIQUE pair |
| default_quantity | REAL | |
| received_quantity | REAL | |
| quantity_mode | TEXT | |
| reference_unit_cost_myr | REAL | |
| product_code | TEXT | UNIQUE per shipment when non-empty |
| status | TEXT | draft / confirmed |
| notes | TEXT | |
| confirmed_at | TEXT | |
| updated_at | TEXT | |

Partial unique index: `idx_receiving_product_code` on (shipment_id, product_code) WHERE code non-empty.

## 13. product_splits

| Field | Type |
|-------|------|
| id | INTEGER PK AI |
| parent_product_id | INTEGER FK |
| child_product_id | INTEGER FK |
| split_quantity | REAL |
| created_at | TEXT |

## 14. bundle_components

| Field | Type |
|-------|------|
| id | INTEGER PK AI |
| bundle_product_id | INTEGER FK CASCADE |
| component_product_id | INTEGER FK |
| quantity_per_bundle | REAL |
| created_at | TEXT |

## 15. export_runs

| Field | Type |
|-------|------|
| id | INTEGER PK AI |
| shipment_id | INTEGER FK |
| exported_at | TEXT |
| item_count | INTEGER |
| excel_path | TEXT |
| zip_path | TEXT |
| summary_json | TEXT |

## 16. export_items

| Field | Type |
|-------|------|
| id | INTEGER PK AI |
| export_run_id | INTEGER FK CASCADE |
| product_id | INTEGER FK |
| product_code | TEXT |
| short_name | TEXT |
| quantity | REAL |
| unit_cost_myr | REAL |
| has_image | INTEGER |
| snapshot_json | TEXT |

## 17. maintenance_runs

| Field | Type |
|-------|------|
| id | INTEGER PK AI |
| run_type | TEXT |
| started_at | TEXT |
| completed_at | TEXT |
| status | TEXT |
| detail_json | TEXT |

## 18. lightweight_audit_logs

| Field | Type |
|-------|------|
| id | INTEGER PK AI |
| action | TEXT |
| entity_type | TEXT |
| entity_id | INTEGER |
| detail_json | TEXT |
| created_at | TEXT |

## Pragmas

- `foreign_keys = ON`
- `journal_mode = WAL`
- `busy_timeout = 5000`
