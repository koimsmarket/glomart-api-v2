'use strict';
// Internal accounting service. No public payout route, scheduler or bank transfer.
const policy=require('../public/builder/GM_MONTHLY_POLICY');
const {reviewedTax}=require('./shop_withholding');
function split(total,kind,p=policy.defaults){
 const {points,cash_due}=policy.distribute(total,total,kind,'cash',p);
 return {total,cash_due,points};
}
function allocate(total,kind,review,p=policy.defaults){
 const {income_tax,local_tax}=reviewedTax(total,review);
 if(kind==='individual'){
  const predicted=policy.tax(total,review.profile,p);
  if(review.tax_basis==='withheld'&&(predicted.income_tax!==income_tax||predicted.local_tax!==local_tax))throw Error('withholding review mismatch');
  if(review.tax_basis==='small_exempt'&&!predicted.needs_small_payment_review)throw Error('invalid exemption');
 }
 const net=total-income_tax-local_tax;
 return {total,income_tax,local_tax,...policy.distribute(total,net,kind,review.method,p,review.gpay_amount)};
}
async function settings(db){
 const r=await db.query("SELECT config_value,enabled FROM gm_runtime_config WHERE config_key='shop_monthly_policy' FOR SHARE");
 if(!r.rows.length)return policy.defaults;
 if(!r.rows[0].enabled)throw Error('disabled policy');
 return policy.validate(JSON.parse(r.rows[0].config_value));
}
async function closeMonth(pool,recipient,month,review,scheduled=false){
 if(typeof recipient!=='string'||!recipient.trim()||!/^20\d{2}-(0[1-9]|1[0-2])$/.test(month))throw Error('invalid period');
 const args=[recipient,month+'-01'];
 const db=await pool.connect();
 try{
  await db.query('BEGIN');
  if(scheduled){
   const schedule=require('./purchase_schedule'),cfg=await schedule.read(db,true);
   if(!cfg.monthly||!schedule.dueMonth(month,cfg.day,Date.now()))throw Error('monthly disabled or not due');
   const approval=await db.query('SELECT approval FROM gm_shop_close_review WHERE recipient=$1 AND period=$2 FOR SHARE',args);
   review=approval.rows[0]?.approval;
  }
  const member=(await db.query(`SELECT point_balance FROM gm_member WHERE member_id=$1 FOR UPDATE`,[recipient])).rows[0];
  if(!member)throw Error('missing recipient');
  const old=await db.query('SELECT total,income_tax,local_tax,withdrawable,points FROM gm_shop_monthly_settlement WHERE recipient=$1 AND period=$2',args);
  if(old.rows.length){
   await db.query('COMMIT');
   return {...Object.fromEntries(Object.entries(old.rows[0]).map(([k,v])=>[k,Number(v)])),repeated:true};
  }
  const check=await db.query(`SELECT DISTINCT ON (shop) shop,seller_kind FROM gm_shop_seller_terms
    WHERE seller_id=$1 AND effective_at < (($2::date+interval '1 month') AT TIME ZONE 'Asia/Seoul')
    AND ($2::date+interval '1 month') <= (now() AT TIME ZONE 'Asia/Seoul')
    ORDER BY shop,effective_at DESC`,args);
  const kinds=new Set(check.rows.map(x=>x.seller_kind));
  if(kinds.size!==1)throw Error('month open or registration not verified');
  const kind=check.rows[0].seller_kind;
  const rows=(await db.query(`SELECT c.amount,c.kind,c.earned_month=date_trunc('month',o.purchase_confirmed_at)::date AS same_month,o.order_status,o.cs_status,o.shipping_status,o.payment_status,o.cancel_status,
    o.purchase_confirmed_yn,o.customer_status,o.seller_status,i.item_order_status,i.item_shipping_status,
    f.payer_id,a.seller_id FROM gm_shop_commission_line c JOIN gm_order o USING(order_no)
    JOIN gm_order_item i ON i.order_no=c.order_no AND i.pi_ii_vi=c.line_id
    JOIN gm_order_shop_attribution a ON a.order_no=c.order_no AND a.buyer=o.member_id
    LEFT JOIN gm_dispatch_fee_line f ON f.order_no=c.order_no AND f.line_id=c.line_id
    WHERE c.recipient=$1 AND c.earned_month=$2 FOR UPDATE OF c,o,i,a`,args)).rows;
  const count=await db.query('SELECT count(*) AS n FROM gm_shop_commission_line WHERE recipient=$1 AND earned_month=$2',args);
  if(!rows.length||rows.length!==Number(count.rows[0].n))throw Error('incomplete commission ledger');
  const {stage}=require('./shop_sales_summary');
  let total=0;
  for(const row of rows){
   if(!row.same_month||stage(row)!=='confirmed'||(row.kind==='margin'&&row.seller_id!==recipient)||(row.kind==='dispatch'&&row.payer_id!==recipient))throw Error('commission review required');
   total+=Number(row.amount);
  }
  if(review?.recipient!==recipient||review?.month!==month||review?.kind!==kind)throw Error('tax review required');
  const p=await settings(db);
  const cash=allocate(total,kind,{...review,method:'cash',gpay_amount:0},p);
  const eligible=kind==='individual'&&total>Number(p.threshold)&&cash.cash_due>0;
  const result={total,income_tax:cash.income_tax,local_tax:cash.local_tax,points:cash.points,withdrawable:cash.cash_due};
  let tx=null;
  if(result.points){
   await db.query('INSERT INTO gm_point_balance(member_id,balance_amount) VALUES($1,$2) ON CONFLICT DO NOTHING',[recipient,member.point_balance??0]);
   const after=(await db.query('UPDATE gm_point_balance SET balance_amount=balance_amount+$2,updated_at=now() WHERE member_id=$1 RETURNING balance_amount',[recipient,result.points])).rows[0].balance_amount;
   await db.query('UPDATE gm_member SET point_balance=$2,updated_at=now() WHERE member_id=$1',[recipient,after]);
   tx=(await db.query(`INSERT INTO gm_point_transaction(member_id,transaction_type,grant_amount,balance_after,description)
      VALUES($1,'SHOP_MONTHLY_GRANT',$2,$3,$4) RETURNING transaction_id`,[recipient,result.points,after,month+' 월 수수료 정산'])).rows[0].transaction_id;
   await db.query("INSERT INTO gm_member_ledger(ledger_id,member_id,type,description,point_grant_amount,point_balance_after) VALUES($1,$2,'SHOP_MONTHLY_GRANT',$3,$4,$5)",['SM-'+tx,recipient,month+' 월 수수료 정산',result.points,after]);
  }
  await db.query('INSERT INTO gm_shop_monthly_settlement(recipient,period,seller_kind,total,withdrawable,points,point_tx,gpay_eligible,income_tax,local_tax,tax_basis,review_id,policy_snapshot,tax_profile) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)',[...args,kind,total,result.withdrawable,result.points,tx,eligible,result.income_tax,result.local_tax,review.tax_basis,review.review_id,JSON.stringify(p),kind==='individual'?review.profile:'business']);
  await db.query('COMMIT');
  return result;
 }catch(e){await db.query('ROLLBACK');throw e;}
 finally{db.release();}
}
module.exports={split,allocate,closeMonth};
