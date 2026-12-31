'use strict';
const {resolve}=require('./shop_attribution');
async function capture(pool,rows){
 const groups=new Map();
 for(const r of rows){
  if(!r.member_id||!r.mall_code||!r.pi_ii_vi)continue;
  const at=new Date(r.added_at||Date.now()).toISOString();
  const key=JSON.stringify([r.member_id,at]);
  if(!groups.has(key))groups.set(key,[]);
  groups.get(key).push({mall:r.source_mall||r.mall_code,pi:r.pi_ii_vi});
 }
 for(const [key,items] of groups){
  await pool.query('INSERT INTO gm_shop_cart_wait(buyer,captured_at,options) VALUES($1,$2,$3)',[...JSON.parse(key),JSON.stringify(items)]);
 }
 if(groups.size)void wake(pool);
}
async function one(pool,lookup=resolve){
 const {rows:[r]}=await pool.query(`UPDATE gm_shop_cart_wait SET retry_at=now()+interval '1 minute'
 WHERE id=(SELECT id FROM gm_shop_cart_wait WHERE retry_at<=now() ORDER BY retry_at LIMIT 1 FOR UPDATE SKIP LOCKED)
 RETURNING id,buyer,captured_at`);
 if(!r)return false;
 const seller=await lookup(r.buyer,r.captured_at.toISOString());
 if(seller===null)await pool.query('DELETE FROM gm_shop_cart_wait WHERE id=$1',[r.id]);
 else{
  if(!/^AG\d{6,16}$/.test(seller?.shop)||!seller.operator)throw Error('invalid shop');
  await pool.query(`WITH batch AS (DELETE FROM gm_shop_cart_wait WHERE id=$1 RETURNING *)
   INSERT INTO gm_shop_cart_month(shop,seller_id,month,mall,pi,adds)
   SELECT $2,$3,date_trunc('month',captured_at AT TIME ZONE 'Asia/Seoul')::date,mall,pi,count(*)
   FROM batch CROSS JOIN LATERAL jsonb_to_recordset(options) o(mall text,pi text)
   GROUP BY 3,4,5 ORDER BY 4,5
   ON CONFLICT(shop,seller_id,month,mall,pi) DO UPDATE SET adds=gm_shop_cart_month.adds+excluded.adds`,[r.id,seller.shop,seller.operator]);
 }
 return true;
}
let busy=false;
async function wake(pool){
 if(busy)return;
 busy=true;
 try{for(let i=0;i<50&&await one(pool);i++);}
 catch(e){console.warn('[shop basket] pending retry',e.code||'lookup');}
 finally{busy=false;}
}
module.exports={capture,one,wake};
