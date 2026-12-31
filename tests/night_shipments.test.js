const test=require('node:test'),assert=require('node:assert/strict');
const {windowAt,reconcile}=require('../auto-order/services/night_shipments');
test('KST nightly window includes start and excludes end even across midnight',()=>{
 for(const [t,v] of [['22:59',false],['23:00',true],['00:01',true],['03:00',false]])assert.equal(windowAt(t,'23:00','03:00'),v);
 assert(!windowAt('01:59','02:00','06:00'));
});
test('skip delivered or confirmed items and refuse unrelated shops in trial',async()=>{
 const ctx={actor:{browser:'device'},g:{shop:'other',member_id:'other',kind:'BUSINESS'},check(v){assert.ok(v)},b:{op:'next',test:true},db:{async query(q){
 if(q.includes('gm_runtime_config'))return {rows:[{tm:'02:30'}]};
 if(q.includes('gm_order_item')){assert.match(q,/shipping_completed_at IS NOT NULL/);assert.match(q,/purchase_confirmed_at IS NULL/);}
 return {rows:[]};
 }}};
 await assert.rejects(reconcile(ctx));ctx.b.test=false;
 assert.equal((await reconcile(ctx)).count,0);
});
test('return requires receipt and confirmation before refunds',async()=>{
 const {apply}=require('../services/cancel_refund');
 for(const customer_status of ['RETURN_REQUESTED','RETURN_COMPLETED'])await assert.rejects(apply({query:async()=>({rows:[{return_received_at:'today',return_confirm_yn:'N'}]})},{customer_status},{}),/return_confirmation_required/);
});
