'use strict';
const assert=require('node:assert/strict');
const {prepare,preview}=require('../auto-order/services/mobile_preview');
const fs=require('node:fs');
const actor={browser:'test-device',id:'shop-test'};
const w={order_no:'TEST-01',work_id:2,received_item_count:1};
const order={shopRunner:true,profile:{id:'3',login:'test',mall:'CPKR'},payment:{preferred:'MONEY',money_profile:3},
 job:{id:4,order_no:w.order_no,state:'CHECKING',profile_id:3,mall:'CPKR'},saleAmount:16000,
 items:[{product_name:'시험 찜닭',option_value:'500g × 4팩',quantity:1,pi_ii_vi:'11_22_33',
 product_url:'https://www.coupang.com/vp/products/11?itemId=22&vendorItemId=33&q=test'}],
 delivery:{receiver_name:'시험수령인',phone:'01000000000',receiver_zipcode:'00000',receiver_address1:'모의시 시험로 100',
 receiver_address2:'테스트 902호',delivery_memo:'문 앞',entry:{mode:'open'}}};
async function test(){
 let claims=0,held=false;
 const run=async(db,a,action,b)=>{
  assert.equal(a,actor);
  if(action==='view')return claims?order:{...order,job:null,queue:[w]};
  assert.equal(action,'claim');assert.equal(b.work,w.work_id);assert.equal(b.order,w.order_no);claims++;
 };
 const db={async query(sql){
  if(sql.startsWith('SELECT'))return {rows:[{margin_bp:500}]};
  assert.match(sql,/held=true/);held=true;return {rows:[w]};
 }};
 for(const profile of [undefined,'4'])assert.equal((await preview(db,actor,run,profile)).task,null);
 assert.equal(claims,0);
 const {task}=await preview(db,actor,run,'3');
 assert.equal(task.maxCost,15200);assert.equal(task.mode,'PREVIEW_ONLY');assert.equal(held,true);
 assert.equal((await preview(db,actor,run,'3')).task,null);assert.equal(claims,1);
 for(const mutate of [x=>x.job.vendor_no='PAID',x=>x.payment.preferred='CARD',x=>x.items[0].quantity=2,
  x=>x.items[0].pi_ii_vi='11_22_34',x=>x.delivery.entry=null,x=>x.delivery.delivery_memo='',x=>x.saleAmount=0]){
  const bad=JSON.parse(JSON.stringify(order));mutate(bad);assert.throws(()=>prepare(bad,500));
 }
 if(process.argv[2])fs.writeFileSync(process.argv[2],JSON.stringify({kind:'paid',simulation:true,task}));
 console.log('PASS preview claim, duplicate, profile, checkout guard, price, item and delivery checks');
}
test().catch(e=>{console.error(e);process.exitCode=1});
