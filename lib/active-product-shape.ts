/**
 * SQL predicate for products that are currently usable in normal workflows.
 * A product consumed by an active bundle is no longer an effective shape even
 * when historical data still leaves its product row active.
 */
export function activeProductShapePredicate(alias = 'p'): string {
  return `${alias}.active = 1
    AND ${alias}.source_type != 'split_parent'
    AND NOT EXISTS (
      SELECT 1
      FROM bundle_components bc
      JOIN products bundle ON bundle.id = bc.bundle_product_id AND bundle.active = 1
      WHERE bc.component_product_id = ${alias}.id
    )
    AND NOT EXISTS (
      SELECT 1 FROM product_transformations split_tx
      WHERE split_tx.status = 'active'
        AND split_tx.transformation_type = 'split'
        AND split_tx.source_product_id = ${alias}.id
    )`;
}
