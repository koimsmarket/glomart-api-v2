'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {mobile}=require('../auto-order/services/dispatch_mobile');
const b={order:'20261228-A0000004',ticket:'9',cost:14900,vendor:'12345678901',quantity:1,date:'2026-12-29',title:'테스트 상품명'};
const task={...b,profile:'7',details:{cost:14900,checkout:'99887766',secondary:true,revision:'rev'},work:'6'};
const paid={kind:'PAY',delta:'-14900',valid:true};
async function attempt({body=b,tx=[paid],tasks=[task],done=[],kind='BUSINESS'}={}){
 const requireTrue=value=>assert.ok(value);
 let calls=0;
 const db={query:async sql=>({rows:sql.includes('SELECT vendor_no,cost')?done:sql.includes('JOIN LATERAL')?tasks:
 sql.includes('SELECT id,login')?[{login:'shop',browser_hash:'original'}]:sql.includes('SELECT t.kind')?tx:[]})};
 return mobile({db,actor:{id:'shop'},g:{kind,member_id:'shop',shop:'TEST'},b:body,action:'mobileReceipt',check:requireTrue,conflict:requireTrue,
  run:async(db,actor,action,p,id)=>{
   assert.equal(action,'receipt');assert.equal(id,'7');assert.equal(p.checkout,task.details.checkout);
   assert.equal(p.work,'6');assert.equal(p.secondary,true);assert.equal(p.login,'shop');return ++calls;
  }});
}
test('uses database binding, ignores supplied profile and checkout',async()=>assert.equal(await attempt({body:{...b,checkout:'bad',profile:92}}),1));
test('replay of same order is read only',async()=>assert.ok((await attempt({done:[{vendor_no:b.vendor,cost:'14900'}]})).already));
for(const [name,fixture] of Object.entries({
 staff:{kind:'STAFF'},expired:{tasks:[]},ambiguous:{tasks:[task,{...task,order:'other'}]},refund:{tx:[paid,{kind:'REFUND'}]},
 missing:{tx:[]},wrongTime:{tx:[{...paid,valid:false}]},differentAmount:{tx:[{...paid,delta:-99}]},duplicate:{tx:[paid,paid]},
 wrongVendor:{done:[{vendor_no:'456',cost:14900}]},badProduct:{body:{...b,title:'다른 상품이에요'}},stale:{body:{...b,ticket:'3'}},
 quantity:{body:{...b,quantity:2}},invalid:{body:{...b,vendor:'invalid'}}
})) test('reject '+name,()=>assert.rejects(attempt(fixture)));
