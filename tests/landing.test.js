'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const {basketEntry,landing,observed,orderLanding,preferStored}=require('../services/product/landing');
const {normalizeProductPayload}=require('../services/product/shared');
const id={productId:'7958974',itemId:'29106215288',vendorItemId:'72742507245'};
const pi=Object.values(id).join('_');
const base='https://www.coupang.com/vp/products/7958974?itemId=29106215288&vendorItemId=72742507245';
const href=base+'&q=%EC%8B%A0%26A%2BB&searchId=abc&rank=3';
const wrapper='https://m.glomart.kr/product/gm_detail.html?product_url='+encodeURIComponent(href)+'&other=2';
test('search and detail keep the encoded link for the exact option only',()=>{
  for(const source of ['connector-tab','ldjson-search','connector-detail-coupang','connector-detail-tab-fast-productid-json']){
    const {p}=normalizeProductPayload({...id,source,mall_code:'CPKR',url:base,pageUrl:wrapper});
    assert.equal(observed(p,id),href);
    assert.equal(observed(p,{...id,itemId:'1084656771'}),'');
    assert.equal(observed(p,{...id,vendorItemId:'123456'}),'');
  }
  assert.equal(landing(href+'&itemId=2'),null);
  assert.equal(landing(href.replace('www.coupang.com','example.com')),null);
});
test('order preserves incoming URL and recovers search context for minimal Cafe24 URL',async()=>{
  assert.equal(await orderLanding(null,pi,{product_url:wrapper}),href);
  assert.equal(await orderLanding(null,pi,{product_url:base},href),href);
  const client={query:async(sql,args)=>{assert.deepEqual(args,Object.values(id));return {rows:[{product_url:href}]};}};
  assert.equal(await orderLanding(client,pi,{product_url:base}),href);
  assert.equal(await orderLanding({query:async()=>({rows:[]})},pi,{product_url:href.replace(id.itemId,'1084656771')}),'');
});
test('SQL preserves search context but accepts a new IID or a new detailed link',async t=>{
  const db=new (require('@electric-sql/pglite').PGlite)();
  t.after(()=>db.close());
  await db.exec('CREATE TABLE gm_product(product_id text,item_id text,vendor_item_id text primary key,product_url text)');
  const write=async(iid,url)=>(await db.query('INSERT INTO gm_product VALUES ($1,$2,$3,$4) ON CONFLICT (vendor_item_id) DO UPDATE SET item_id=excluded.item_id,product_url=CASE WHEN '+preferStored('gm_product')+' THEN gm_product.product_url ELSE excluded.product_url END RETURNING product_url',[id.productId,iid,id.vendorItemId,url])).rows[0].product_url;
  assert.equal(await write(id.itemId,href),href);
  assert.equal(await write(id.itemId,base),href);
  assert.equal(await write(id.itemId,href+'1'),href+'1');
  const next=base.replace(id.itemId,'30000000000');
  assert.equal(await write('30000000000',next),next);
});

test('basket refresh and order preserve the entry URL separately from the selected pack',async()=>{
  for(const key of [pi,'7958974_93553_3000207618']){
    const url=basketEntry(wrapper,key);
    assert.equal(url,href);
    assert.equal(await orderLanding(null,key,{product_url:url}),href);
  }
  assert.equal(basketEntry(href,'9130897403_26866981950_93832670243'),'');
  assert.equal(basketEntry(href,'7958974_1084656771_72742507245'),'');
  assert.equal(basketEntry(base,pi),'');
});
