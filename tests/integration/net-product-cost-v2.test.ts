import { beforeEach, describe, expect, it } from 'vitest';
import { getDb, runMigrations } from '@/lib/db';
import { resetTestDatabase } from '../helpers/db-reset';
import { splitProduct, createBundle } from '@/lib/product-transformation';
import { cancelTransformation } from '@/lib/transformation-cancel';
import { PATCH as patchProduct } from '@/app/api/products/[id]/route';
import { PATCH as patchReceiving } from '@/app/api/receiving/[id]/route';

function seed() {
  const db = getDb();
  db.prepare(`INSERT INTO source_documents (original_filename,stored_path,sha256,parse_status)
    VALUES ('v2.pdf','files/pdfs/v2.pdf','v2-fixture','success')`).run();
  const docId = Number((db.prepare('SELECT id FROM source_documents').get() as {id:number}).id);
  db.prepare(`INSERT INTO orders (document_id,order_no_original,order_no_normalized,original_total_rmb,exchange_rate_snapshot)
    VALUES (?,'5121694945153015620','5121694945153015620',55,1.6)`).run(docId);
  const orderId = Number((db.prepare('SELECT id FROM orders').get() as {id:number}).id);
  db.prepare(`INSERT INTO order_identifiers (order_id,type,original_value,normalized_value)
    VALUES (?,'tracking_no','V2TRACK','V2TRACK')`).run(orderId);
  const insert = db.prepare(`INSERT INTO products (order_id,document_id,pdf_item_index,original_name,
    original_quantity,current_quantity,original_unit_price_rmb,original_line_total_rmb,reference_unit_cost_myr,
    short_name,short_name_status,source_type,active) VALUES (?,?,?,'V2商品',20,20,5.8,55,1.72,?,'completed','import',1)`);
  const p1=Number(insert.run(orderId,docId,1,'V2甲').lastInsertRowid);
  const p2=Number(insert.run(orderId,docId,2,'V2乙').lastInsertRowid);
  db.prepare(`INSERT INTO shipments (shipment_no,display_name) VALUES ('V2SHIP','V2测试')`).run();
  const shipmentId=Number((db.prepare('SELECT id FROM shipments').get() as {id:number}).id);
  db.prepare(`INSERT INTO shipment_tracking_items (shipment_id,tracking_original,tracking_normalized) VALUES (?,'V2TRACK','V2TRACK')`).run(shipmentId);
  for (const p of [p1,p2]) {
    db.prepare(`INSERT INTO shipment_product_links (shipment_id,product_id) VALUES (?,?)`).run(shipmentId,p);
    db.prepare(`INSERT INTO receiving_records (shipment_id,product_id,default_quantity,received_quantity,reference_unit_cost_myr,status)
      VALUES (?,?,20,20,1.72,'draft')`).run(shipmentId,p);
  }
  const receivingId=Number((db.prepare('SELECT id FROM receiving_records WHERE product_id=?').get(p1) as {id:number}).id);
  return {db,p1,p2,shipmentId,receivingId};
}

describe('net cost v2 business behavior',()=>{
  beforeEach(()=>{resetTestDatabase();runMigrations();});

  it('keeps receiving unit cost independent from received quantity',async()=>{
    const {db,receivingId}=seed();
    for(const quantity of [20,18,25]){
      const response=await patchReceiving(new Request(`http://test/api/receiving/${receivingId}`,{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({receivedQuantity:quantity,quantityMode:'recalculate_unit_cost'})}),{params:Promise.resolve({id:String(receivingId)})});
      expect(response.status).toBe(200);
      const row=db.prepare('SELECT received_quantity,reference_unit_cost_myr FROM receiving_records WHERE id=?').get(receivingId) as {received_quantity:number;reference_unit_cost_myr:number};
      expect(row.received_quantity).toBe(quantity);expect(row.reference_unit_cost_myr).toBe(1.72);
    }
  });

  it('audits only changed Product and Receiving costs',async()=>{
    const {db,p1,receivingId}=seed();
    const productReq=(cost:number)=>patchProduct(new Request(`http://test/api/products/${p1}`,{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({referenceUnitCostMyr:cost})}),{params:Promise.resolve({id:String(p1)})});
    const receivingReq=(body:object)=>patchReceiving(new Request(`http://test/api/receiving/${receivingId}`,{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify(body)}),{params:Promise.resolve({id:String(receivingId)})});
    await productReq(1.72); expect((db.prepare("SELECT COUNT(*) n FROM lightweight_audit_logs WHERE action='manual_cost_edit'").get() as {n:number}).n).toBe(0);
    await productReq(2.22); await receivingReq({referenceUnitCostMyr:1.72});
    await receivingReq({referenceUnitCostMyr:2.33}); await receivingReq({receivedQuantity:18,quantityMode:'keep_unit_cost'});
    const logs=db.prepare("SELECT entity_type,entity_id,detail_json FROM lightweight_audit_logs WHERE action='manual_cost_edit' ORDER BY id").all() as Array<{entity_type:string;entity_id:number;detail_json:string}>;
    expect(logs).toHaveLength(2);expect(logs.map(x=>x.entity_type)).toEqual(['product','receiving_record']);
    expect(JSON.parse(logs[0].detail_json)).toMatchObject({source:'manual_cost_edit',productId:p1,oldCost:1.72,newCost:2.22});
    expect(JSON.parse(logs[1].detail_json)).toMatchObject({source:'manual_cost_edit',receivingId,productId:p1,oldCost:1.72,newCost:2.33});
  });

  it('preserves V2 costs through Bundle and Split Undo',()=>{
    const {db,p1,p2}=seed();
    const bundleId=createBundle({scope:'global_product_transformation',shortName:'V2配套',components:[{productId:p1,quantityPerBundle:1},{productId:p2,quantityPerBundle:1}]});
    expect((db.prepare('SELECT reference_unit_cost_myr c FROM products WHERE id=?').get(bundleId) as {c:number}).c).toBe(3.44);
    cancelTransformation({productId:bundleId});
    for(const id of [p1,p2]) expect(db.prepare('SELECT active,reference_unit_cost_myr c FROM products WHERE id=?').get(id)).toMatchObject({active:1,c:1.72});
    const childIds=splitProduct({parentProductId:p1,scope:'global_product_transformation',children:[{shortName:'子一',quantity:8},{shortName:'子二',quantity:12}]});
    const total=childIds.reduce((sum,id)=>{const x=db.prepare('SELECT current_quantity q,reference_unit_cost_myr c FROM products WHERE id=?').get(id) as {q:number;c:number};return sum+x.q*x.c;},0);
    expect(total).toBeCloseTo(20*1.72,2);cancelTransformation({productId:childIds[0]});
    expect(db.prepare('SELECT active,reference_unit_cost_myr c FROM products WHERE id=?').get(p1)).toMatchObject({active:1,c:1.72});
    for(const id of childIds) expect(db.prepare('SELECT active FROM products WHERE id=?').get(id)).toMatchObject({active:0});
  });
});
