'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {normalizeOrder,action}=require('../services/order_history_service');
const {verify,checkLedger}=require('../services/unpaid_review');
const o={member_id:'m',order_no:'n',seller_status:'READY_TO_ORDER',shipping_status:'pending',payment_method:'bank_transfer',actual_payment_amount:0};
const items=[{source_mall:'CPKR'},{source_mall:'GMKR'}];
const pending={...o,customer_status:'CANCEL_REQUESTED',cs_status:'CANCEL_REQUESTED',cancel_status:'REQUESTED',cancel_requested_at:new Date()};
const a={reviewed:true,version:pending.cancel_requested_at.toISOString(),points:0,deposit:0};
test('mixed only accepts full review, no direct cancellation or repeat',()=>{
 const x=normalizeOrder(o,items).actions;
 assert.ok(x.cancel_request&&!x.direct_cancel);
 assert.ok(!normalizeOrder(pending,items).actions.cancel_request);
 assert.ok(!normalizeOrder(o,items.slice(1)).actions.cancel_request);
});
test('empty unpaid unlinked draft only',()=>{
 const d={...o,payment_method:'pending',payment_status:'pending',order_status:'PENDING_DETAIL'};
 assert.ok(normalizeOrder(d,[]).actions.direct_cancel);
 for(const changes of [{cafe24_order_no:'x'},{actual_payment_amount:1},{order_status:'ordered'}])
  assert.ok(!normalizeOrder({...d,...changes},[]).actions.direct_cancel);
});
test('unpaid requires current review, no tracking and Cafe24 confirmation',()=>{
 const check=(x,i=items.slice(0,1),v=a)=>verify(x,i,normalizeOrder(x,i),v);
 check(pending);
 for(const x of [{customer_status:'NONE'},{actual_payment_amount:1},{refund_amount:1},{shipping_status:'SHIPPED'}])
  assert.throws(()=>check({...pending,...x}));
 assert.throws(()=>check(pending,[{tracking_number:'yes'}]));
 const linked={...pending,cafe24_order_no:'c'};
 assert.throws(()=>check(linked,items));
 check(linked,items,{...a,cafe:'c',remoteClosed:true});
});
test('bank evidence, cash or changed balances stop approval',async()=>{
 const p={cash:0,points:0,deposit:0,origin:'BANK',bank_unverified:true};
 const db={query:async()=>({rows:[]})};
 await checkLedger(db,o,p,a);
 for(const x of [{cash:10},{points:3},{deposit:3},{origin:'GPAY'}])await assert.rejects(checkLedger(db,o,{...p,...x},a));
 await assert.rejects(checkLedger({query:async()=>({rows:[{}]})},o,p,a));
});
test('placed supplier order rolls back without any write',async()=>{
 const calls=[];
 const db={query:async sql=>{calls.push(sql);return {rows:sql.includes('gm_order_item')?items.slice(0,1):sql.includes('gm_auto_order WHERE')?[{mall_order_no:'s',ordered_item_count:1}]:sql.includes('FROM gm_order WHERE')?[pending]:[]}}};
 await assert.rejects(action(db,{order_no:'n',member_id:'m',action:'direct_cancel'},a),/dispatch_review_required/);
 assert.equal(calls.at(-1),'ROLLBACK');
 assert.ok(!calls.some(s=>/^UPDATE|^INSERT/.test(s)));
});
