'use strict';
// A post-commit lookup keeps the G-PAY call outside the checkout transaction.
const base=String(process.env.GPAY_API_BASE_URL||'https://port-0-guppy-pay-api-mss6kcqn688f1333.sel3.cloudtype.app').replace(/\/+$/,'');
async function resolve(buyer,at){
 const key=String(process.env.GPAY_TRUSTED_CALLER_KEY||'').trim();
 if(key.length<32)throw Error('shop lookup not configured');
 const query=new URLSearchParams({member_id:buyer,at});
 const response=await fetch(base+'/api/gpay/customer-agents/internal/purchase-seller?'+query,{
  headers:{'x-gpay-trusted-caller':key},redirect:'error',signal:AbortSignal.timeout(4500)});
 if(!response.ok)throw Error('shop lookup unavailable');
 const data=await response.json();
 if(data.ok!==true)throw Error('invalid shop response');
 return data.seller;
}
async function processOne(pool,lookup=resolve){
 const r=await pool.query(`UPDATE gm_order_shop_attribution a SET next_try=now()+interval '1 minute'
  WHERE order_no=(SELECT order_no FROM gm_order_shop_attribution
   WHERE state='pending' AND next_try<=now() ORDER BY next_try LIMIT 1 FOR UPDATE SKIP LOCKED)
  RETURNING order_no,buyer,to_char(captured_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at`);
 const row=r.rows[0];
 if(!row)return false;
 const seller=await lookup(row.buyer,row.at);
 if(seller!==null&&(!/^AG\d{6,16}$/.test(seller?.shop)||!/^\d+$/.test(seller?.purchase)||typeof seller?.operator!=='string'||!seller.operator.trim()))throw Error('invalid seller');
 await pool.query(`UPDATE gm_order_shop_attribution SET state=$2,shop=$3,seller_id=$4,purchase_id=$5
   WHERE order_no=$1 AND state='pending'`,[row.order_no,seller?'assigned':'unassigned',seller?.shop??null,seller?.operator??null,seller?.purchase??null]);
 return true;
}
let running=false,ready=false;
async function wake(pool){
 if(running||!ready)return;
 running=true;
 try{for(let i=0;i<20;i++)if(!await processOne(pool))break;}
 catch(e){console.warn('[SHOP_ATTRIBUTION] retry pending',e.code||'lookup');}
 finally{running=false;}
}
function start(pool){
 async function tick(){
  try{
   if(!ready)ready=!!(await pool.query("SELECT to_regclass('gm_order_shop_attribution') AS relation")).rows[0]?.relation;
   await wake(pool);
  }catch(_){console.warn('[SHOP_ATTRIBUTION] database unavailable');}
 }
 void tick();
 setInterval(tick,60000).unref();
}
module.exports={processOne,start,wake,resolve};
