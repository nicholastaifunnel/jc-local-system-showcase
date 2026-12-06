import crypto from 'crypto';
import path from 'path';

const dbArg=process.argv.find((arg)=>arg.startsWith('--db='));
if(!dbArg) throw new Error('Missing --db=isolated.db');
const resolvedDatabasePath=path.resolve(dbArg.slice(5)), formalDatabasePath=path.resolve('data/jc-local.db');
console.log(JSON.stringify({resolvedDatabasePath}));
if(resolvedDatabasePath===formalDatabasePath) throw new Error('FORMAL_DATABASE_PATH_BLOCKED');
process.env.TEST_DB_PATH=resolvedDatabasePath;process.env.TEST_STORAGE_PATH=path.join(path.dirname(resolvedDatabasePath),'net-cost-split-files');process.env.JC_LOCAL_DATA_ROOT=path.dirname(resolvedDatabasePath);

async function main(){
  const {getDb,closeDb}=await import('../lib/db');
  const {splitProduct}=await import('../lib/product-transformation');
  const {cancelTransformation}=await import('../lib/transformation-cancel');
  const db=getDb();const hash=(sql:string)=>crypto.createHash('sha256').update(JSON.stringify(db.prepare(sql).all())).digest('hex');
  const er=hash('SELECT * FROM export_runs ORDER BY id'),ei=hash('SELECT * FROM export_items ORDER BY id');
  const parent=db.prepare(`SELECT p.id,p.current_quantity,p.reference_unit_cost_myr FROM products p
    WHERE p.active=1 AND p.source_type='import' AND p.current_quantity>=2 AND CAST(p.current_quantity AS INTEGER)=p.current_quantity
      AND NOT EXISTS(SELECT 1 FROM export_items e WHERE e.product_id=p.id)
      AND NOT EXISTS(SELECT 1 FROM receiving_records r WHERE r.product_id=p.id AND (r.status='confirmed' OR coalesce(r.product_code,'')!='' OR r.quantity_mode IS NOT NULL OR r.received_quantity!=r.default_quantity))
      AND NOT EXISTS(SELECT 1 FROM bundle_components b WHERE b.component_product_id=p.id)
    ORDER BY p.id LIMIT 1`).get() as {id:number;current_quantity:number;reference_unit_cost_myr:number}|undefined;
  if(!parent) throw new Error('No safe Split fixture parent');
  const q1=Math.floor(parent.current_quantity/2),q2=parent.current_quantity-q1;
  const childIds=splitProduct({parentProductId:parent.id,scope:'global_product_transformation',children:[{shortName:'V2 Split A',quantity:q1},{shortName:'V2 Split B',quantity:q2}]});
  const parentHidden=db.prepare('SELECT active,source_type FROM products WHERE id=?').get(parent.id);
  const children=db.prepare(`SELECT id,active,current_quantity,reference_unit_cost_myr FROM products WHERE id IN (?,?) ORDER BY id`).all(...childIds) as Array<{id:number;active:number;current_quantity:number;reference_unit_cost_myr:number}>;
  const childTotal=children.reduce((s,c)=>s+c.current_quantity*c.reference_unit_cost_myr,0),parentTotal=parent.current_quantity*parent.reference_unit_cost_myr;
  cancelTransformation({productId:childIds[0],reason:'isolated_net_cost_v2_split_validation'});
  const parentAfter=db.prepare('SELECT active,source_type,current_quantity,reference_unit_cost_myr FROM products WHERE id=?').get(parent.id);
  const childrenAfter=db.prepare('SELECT id,active FROM products WHERE id IN (?,?) ORDER BY id').all(...childIds);
  console.log(JSON.stringify({parent,childIds,parentHidden,children,parentTotal,childTotal,totalDifference:Math.abs(parentTotal-childTotal),parentAfter,childrenAfter,
    changedExportRuns:er===hash('SELECT * FROM export_runs ORDER BY id')?0:1,changedExportItems:ei===hash('SELECT * FROM export_items ORDER BY id')?0:1},null,2));closeDb();
}
void main();
