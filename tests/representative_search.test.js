'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {PGlite}=require('@electric-sql/pglite');
const {upsertProduct}=require('../services/product/upsert');
let sql;
const db={connect:async()=>db,release(){},query:async q=>{if(/INSERT INTO gm_product \(/.test(q))sql=q;return {rows:[],rowCount:0}}}
async function get(mall_code='CPKR'){sql=null;
  const r=await upsertProduct(db,{mall_code,source:'connector-tab',title:'시골 볶음참깨, 500g, 1개',productId:'4571051703',itemId:'25182963410',vendorItemId:'92179831361',price:7200,url:'https://www.coupang.com/vp/products/4571051703?itemId=25182963410&vendorItemId=92179831361&rank=2'});
  if(!sql)throw Error(r.reason);return sql;
}
// Exercise the actual portable ON CONFLICT assignments from the production query.
test('CPKR search keeps the representative title, image and price together in either arrival order',async t=>{
 const query=await get();
 const dbx=new PGlite();
 t.after(()=>dbx.close());
 const columns=['product_name','mall_product_name','mall_sale_price','thumb_origin_url'];
 const updates=columns.map(c=>query.match(new RegExp('^      '+c+'=(.*),$','m'))[0].slice(0,-1));
 await dbx.exec('CREATE TABLE gm_product(product_id TEXT PRIMARY KEY,vendor_item_id TEXT,product_name TEXT,mall_product_name TEXT,mall_sale_price INTEGER,thumb_origin_url TEXT)');
 const save=row=>dbx.query('INSERT INTO gm_product VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT(product_id) DO UPDATE SET '+updates.join(','),row);
 const half=['4571051703','92179831361','시골 볶음참깨, 500g','500g',7200,'half'];
 const full=['4571051703','4635276089','시골 볶음참깨, 1kg','1kg',12760,'full'];
 for(const [a,b] of [[half,full],[full,half]]){
  await dbx.exec('DELETE FROM gm_product');
  await save(a);await save(b);
  const read=async()=>Object.values((await dbx.query('SELECT * FROM gm_product')).rows[0]);
  assert.deepEqual(await read(),a);
  const fresh=[a[0],a[1],'updated','new',8500,'fresh'];
  await save(fresh);assert.deepEqual(await read(),fresh);
 }

});
