'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const delta=require('../services/order_history_delta');
const first={order_no:'A',receiver_name:'private',items:[{tracking_number:'1'}]};
const other={order_no:'B',items:[]};
const page={orders:[first,other],total:2,counts:{active:2,cs:0}};
const full=delta(page);
const known=full.tokens.join('.');
test('unchanged page returns only metadata and tokens',()=>{
  assert.equal(full.orders.length,2);
  assert.equal(JSON.stringify(full).includes('private'),false);
  assert.deepEqual(delta(page,known),{...full,orders:[]});
});
test('a single event sends only the affected order',()=>{
  for(const change of [{items:[{tracking_number:'2'}]},{items:[{tracking_number:'1',delivered_kst:'2026-12-30'}]},
    {customer_status:'CANCEL_REQUEST'},{cs_status:'EXCHANGE'},{cs_status:'RETURN'},{actions:{purchase_confirm:true}}]){
    assert.deepEqual(delta({...page,orders:[{...first,...change},other]},known).orders.map(o=>o.order_no),['A']);
  }
});
test('manifest preserves order and removes missing or moved orders',()=>{
  const next=delta({orders:[{order_no:'C'},first]},known);
  assert.deepEqual(next.orders.map(o=>o.order_no),['C']);
  assert.deepEqual(next.tokens,[next.orders[0].token,full.tokens[0]]);
  assert.deepEqual(delta({orders:[]},known).tokens,[]);
  assert.deepEqual(delta({orders:[other,first]},known).tokens,full.tokens.slice().reverse());
});
test('initial sync does not await the courier, even for a connected runner',async t=>{
  const {list}=require('../services/order_history_service');
  const shipment=require('../auto-order/services/shipment_refresh');
  shipment.take('42');
  const refresh=t.mock.method(shipment,'refresh',async()=>false);
  let seller_status='SHIPPING';
  const db={async query(sql){
    if(sql.includes('COUNT(*)'))return {rows:[{active:1,total:1,cs:0}]};
    if(sql.includes('SELECT o.*'))return {rows:[{order_no:'A',seller_status}]};
    if(sql.includes('gm_order_item'))return {rows:[{order_no:'A',quantity:1}]};
    throw Error(sql);
  }};
  const opts={member_id:'a',mode:'active',deferShipment:true};
  assert.equal((await list(db,opts)).check_shipment,true);
  assert.equal(refresh.mock.callCount(),0);
  await list(db,{...opts,deferShipment:false,refreshShipment:true});
  assert.equal(refresh.mock.callCount(),1);
  seller_status='DELIVERED';
  assert.equal((await list(db,opts)).check_shipment,undefined);
});
