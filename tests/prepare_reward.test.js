'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const src=fs.readFileSync(require.resolve('../routes/order'),'utf8');
const start=src.indexOf("router.post('/api/gm/order/gpay/prepare'");
test('prepare uses builder reward, ignores client rate and does not debit',async()=>{
 let handler;
 const pool={query:async(sql,args)=>{assert.equal(args[0],'gpay_reward_rate_pct');return {rows:[{enabled:true,config_value:'1.25'}]}},
 connect:async()=>({query:async sql=>({rowCount:sql.includes('SELECT * FROM public.gm_purchase_saga')?0:1,rows:[]}),release(){}})};
 vm.runInNewContext(src.slice(start,src.indexOf('\n});',start)+4),{
   router:{post:(path,h)=>{handler=h}},console,clean:x=>String(x||'').trim(),gmGpayRecoveryStart(){},
   allocateServerOrderNo:async()=>({order_no:'test'}),db:()=>pool,
   require:k=>k.endsWith('/member_point_service')?{getSummary:async()=>({found:true,point:{available_point:0}})}:require(k)
 });
 const items=[{mall_code:'CPKR',pi_ii_vi:'7958974_29106215288_72742507245',quantity:1}];
 const result=await handler({body:{member_id:'test',snapshot_id:'GPS-123456789',product_amount_krw:21840,shipping_amount_krw:0,point_use_krw:0,reward_rate:1,items,order_payload:{member_id:'test',total_payment_price:21840,items}}},
 {set(){},status(){return this},json:x=>x});
 assert.equal(result.payment_committed,false);
 assert.equal(result.settlement.pay_amount_g,21840);
 assert.equal(result.settlement.expected_purchase_confirmation_reward_krw,270);
});
