'use strict';
const {arrival,confirmOne}=require('./purchase_confirm_service');
const {closeMonth}=require('./shop_monthly');
const defaults={days:7,day:1,auto:false,monthly:false};
function validate(v){
 if(!v||!Number.isInteger(v.days)||v.days<1||v.days>365||
    !Number.isInteger(v.day)||v.day<1||v.day>31||
    typeof v.auto!=='boolean'||typeof v.monthly!=='boolean')throw Error('invalid schedule');
 return v;
}
async function read(db,lock=false){
 const r=await db.query("SELECT config_value,enabled FROM gm_runtime_config WHERE config_key='purchase_schedule'"+(lock?' FOR SHARE':''));
 return r.rows[0]?.enabled?validate(JSON.parse(r.rows[0].config_value)):defaults;
}
function dueMonth(ym,day,t){
 const [y,m]=ym.split('-').map(Number);
 const last=new Date(Date.UTC(y,m+1,0)).getUTCDate();
 return t>=Date.UTC(y,m,Math.min(day,last))-32400000;
}
async function review(db,v){
 if(!v||!/^20\d{2}-(0[1-9]|1[0-2])$/.test(v.month)||typeof v.recipient!=='string'||!v.recipient.trim()||
    !['business','individual'].includes(v.kind)||!Number.isSafeInteger(v.gross)||v.gross<1||
    !['domestic','foreign','business'].includes(v.profile)||(v.kind==='business')!==(v.profile==='business'))throw Error('invalid review');
 require('./shop_withholding').reviewedTax(v.gross,v);
 await db.query(`CREATE TABLE IF NOT EXISTS gm_shop_close_review(
  recipient text NOT NULL,period date NOT NULL, approval jsonb NOT NULL,reviewed_at timestamptz default now(),PRIMARY KEY(recipient,period))`);
 await db.query(`INSERT INTO gm_shop_close_review (recipient,period,approval) VALUES($1,$2,$3)
  ON CONFLICT (recipient,period) DO UPDATE SET approval=excluded.approval,reviewed_at=now()`,[v.recipient,v.month+'-01',JSON.stringify(v)]);
}
async function run(pool){
 const cfg=await read(pool);
 if(cfg.auto){
  const rows=(await pool.query(`SELECT o.order_no FROM gm_order o
   WHERE o.purchase_confirmed_at IS NULL AND upper(coalesce(o.purchase_confirmed_yn,'N'))<>'Y'
   AND upper(o.payment_status) IN ('PAID','OVERPAID') AND upper(o.seller_status)='DELIVERED'
   AND upper(coalesce(o.customer_status,'')) IN ('','N','NONE')
   AND nullif(o.cafe24_order_no,'') IS NULL
   AND (SELECT ${arrival} FROM gm_order_item WHERE order_no=o.order_no)
   + $1::int*interval '1 day' <= now() AT TIME ZONE 'Asia/Seoul' ORDER BY o.order_no`,[cfg.days])).rows;
  for(const row of rows){
   try{await confirmOne(pool,row.order_no,{automatic:true});}
   catch(e){console.warn('[confirmation held]',row.order_no,e.code||e.message);}
  }
 }
 if(cfg.monthly&&(await pool.query("SELECT to_regclass('gm_shop_close_review') AS rel")).rows[0].rel){
  const reviews=await pool.query(`SELECT r.approval FROM gm_shop_close_review r
   LEFT JOIN gm_shop_monthly_settlement m USING(recipient,period) WHERE m.recipient IS NULL ORDER BY r.period`);
  for(const {approval:v} of reviews.rows)if(dueMonth(v.month,cfg.day,Date.now())){
   try{await closeMonth(pool,v.recipient,v.month,v,true);}
   catch(e){console.warn('[monthly held]',v.month,e.code||e.message);}
  }
 }
}
function start(pool){
 let busy=false;
 async function tick(){
  if(busy)return;
  busy=true;
  try{await run(pool);}catch(e){console.warn('[purchase schedule]',e.code||e.message);}finally{busy=false;}
 }
 setInterval(tick,60000).unref();
 void tick();
}
module.exports={defaults,validate,read,dueMonth,review,run,start};
