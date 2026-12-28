'use strict';
const {createHash}=require('node:crypto');
function requireValid(ok){if(!ok)throw Object.assign(Error('거래 형식과 잔액을 확인하세요.'),{status:400});}
const amount=n=>Number.isSafeInteger(n)&&n>=0&&n<=99999999999;
async function sync(db,g,p,b){
 requireValid(Array.isArray(b.rows)&&b.rows.length<=500&&amount(b.balance));
 const scope=[g.shop,g.member_id,p.login.trim().toLowerCase()];
 const {rows:[w]}=await db.query(`INSERT INTO gm_dispatch_wallet(shop,member_id,login,balance,checked_at)
 VALUES($1,$2,$3,$4,now()) ON CONFLICT(shop,member_id,login) DO UPDATE SET balance=excluded.balance,checked_at=now() RETURNING id`,[...scope,b.balance]);
 const seen=new Map(),values=[];
 for(const [i,x] of b.rows.entries()){
  requireValid(x&&/^20\d\d-\d\d-\d\d \d\d:\d\d$/.test(x.time)&&Number.isFinite(Date.parse(x.time.replace(' ','T')+':00+09:00'))&&
   ['CARD','MONEY','TRANSFER'].includes(x.method)&&['PAY','CANCEL','REFUND','TOPUP','WITHDRAW'].includes(x.kind)&&amount(x.amount)&&x.amount>0&&
   (x.method==='MONEY'?amount(x.balance):x.balance==null&&!['TOPUP','WITHDRAW'].includes(x.kind))&&
   (x.vendor==null||typeof x.vendor==='string'&&/^[1-9]\d{8,24}$/.test(x.vendor)));
  const delta=['PAY','WITHDRAW'].includes(x.kind)?-x.amount:x.amount;
  const fields=[x.time,x.method,x.kind,delta,x.balance??null,x.vendor??null];
  const key=JSON.stringify(fields),n=seen.get(key)||0;seen.set(key,n+1);
  const digest=createHash('sha256').update(key+'#'+n).digest('hex');
  values.push([w.id,digest,...fields,p.id,i]);
 }
 if(values.length)await db.query('INSERT INTO gm_dispatch_tx(wallet,fingerprint,occurred,method,kind,delta,remaining,vendor,profile_id,position) VALUES '+
  values.map((r,i)=>'('+r.map((v,j)=>'$'+(i*r.length+j+1)).join(',')+')').join(',')+' ON CONFLICT DO NOTHING',values.flat());
 return {count:values.length};
}
async function read(db,g,b){
 const scope=g?[g.shop,g.member_id]:[null,null];
 const accounts=(await db.query(`SELECT id,shop,member_id,login,balance,to_char(checked_at AT TIME ZONE 'Asia/Seoul','YYYY-MM-DD HH24:MI') AS checked
 FROM gm_dispatch_wallet WHERE ($1::text IS NULL OR shop=$1 AND member_id=$2) ORDER BY shop,member_id,login`,scope)).rows;
 const w=b.wallet?accounts.find(a=>String(a.id)===String(b.wallet)):accounts[0];
 if(!w)return {accounts,rows:[]};
 const q=String(b.q||'').trim().slice(0,100),method=String(b.method||''),page=Math.max(1,Math.min(100000,parseInt(b.page,10)||1));
 const money=(await db.query(`WITH r AS (SELECT *,lag(remaining) OVER (ORDER BY occurred,position DESC,fingerprint) AS prev
 FROM gm_dispatch_tx WHERE wallet=$1 AND method='MONEY')
 SELECT (array_agg(remaining-delta ORDER BY occurred,position DESC,fingerprint))[1] AS opening,
 sum(delta) AS movement,count(*) FILTER(WHERE prev+delta<>remaining) AS gaps FROM r`,[w.id])).rows[0];
 const data=(await db.query(`WITH base AS (
 SELECT t.*,CASE WHEN method='TRANSFER' AND kind='PAY' AND EXISTS
 (SELECT 1 FROM gm_dispatch_tx x WHERE x.wallet=t.wallet AND x.method='MONEY' AND x.kind='TOPUP' AND x.occurred=t.occurred AND x.delta=-t.delta)
 THEN true ELSE false END funding FROM gm_dispatch_tx t WHERE wallet=$1
 ), linked AS (
 SELECT b.occurred,b.position,b.method,b.kind,b.delta,b.remaining,b.vendor,b.funding,j.order_no,j.id AS job,j.work_id,a.auto_order_no,'쿠페이' AS source
 FROM base b LEFT JOIN gm_dispatch_job j ON j.vendor_no=b.vendor AND j.profile_id=b.profile_id AND j.shop=$2 AND j.member_id=$3 AND j.mall='CPKR' AND j.state='DONE'
 LEFT JOIN gm_auto_order_work a ON a.work_id=j.work_id
 UNION ALL
 SELECT c.recorded_at AT TIME ZONE 'Asia/Seoul',0,'CARD','PAY',-c.total,NULL,j.vendor_no,false,j.order_no,j.id,j.work_id,a.auto_order_no,'카드영수증 등록'
 FROM gm_dispatch_card_tax c JOIN gm_dispatch_job j ON j.id=c.job_id JOIN gm_dispatch_profile p ON p.id=j.profile_id
 LEFT JOIN gm_auto_order_work a ON a.work_id=j.work_id
 WHERE j.shop=$2 AND j.member_id=$3 AND lower(trim(p.login))=$4 AND j.state='DONE'
 AND NOT EXISTS(SELECT 1 FROM base x WHERE x.method='CARD' AND x.kind='PAY' AND x.vendor=j.vendor_no)
 )
 SELECT *,to_char(occurred,'YYYY-MM-DD HH24:MI') AS stamp,count(*) OVER() AS total,
 sum(CASE WHEN kind='PAY' AND NOT funding THEN -delta WHEN kind IN ('CANCEL','REFUND') THEN -delta ELSE 0 END) OVER() AS net
 FROM linked WHERE ($5='' OR method=$5) AND ($6='' OR strpos(lower(concat_ws(' ',vendor,order_no,auto_order_no,job,work_id)),lower($6))>0)
 ORDER BY occurred DESC,position,method,job LIMIT 100 OFFSET $7`,[w.id,w.shop,w.member_id,w.login,method,q,(page-1)*100])).rows;
 return {accounts,wallet:w.id,money,rows:data};
}
module.exports={read,sync};
