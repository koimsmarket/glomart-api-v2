'use strict';
// Credits come only from closed months. A pending request reserves funds until
// an internal processor confirms payment or explicitly rejects it.
async function balance(db,member){
 const {rows:[b]}=await db.query(`SELECT
  coalesce(sum(withdrawable),0)-used AS available,
  coalesce(sum(withdrawable) FILTER(WHERE gpay_eligible),0)-flex AS gpay_available,
  pending
  FROM (SELECT coalesce(sum(amount),0) used,coalesce(sum(flexible_used),0) flex,
    coalesce(sum(amount) FILTER(WHERE state='requested'),0) pending
    FROM gm_shop_withdrawal WHERE recipient=$1 AND state<>'rejected') w
  LEFT JOIN gm_shop_monthly_settlement s ON s.recipient=$1 GROUP BY used,flex,pending`,[member]);
 const result=Object.fromEntries(Object.entries(b).map(([k,v])=>[k,Number(v)]));
 if(!Object.values(result).every(n=>Number.isSafeInteger(n)&&n>=0)||result.gpay_available>result.available)throw Error('balance inconsistent');
 return result;
}
async function request(pool,member,{amount,method,request_id}){
 if(!Number.isSafeInteger(amount)||amount<=0||!['cash','gpay'].includes(method)||
 typeof request_id!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(request_id))return null;
 const db=await pool.connect();
 try{
  await db.query('BEGIN');
  if(!(await db.query('SELECT 1 FROM gm_member WHERE member_id=$1 FOR UPDATE',[member])).rows.length)throw Error('unknown member');
  const old=(await db.query('SELECT method,amount,state FROM gm_shop_withdrawal WHERE recipient=$1 AND request_id=$2',[member,request_id])).rows[0];
  const b=await balance(db,member);
  if(old){
   await db.query('COMMIT');
   return old.method===method&&Number(old.amount)===amount?{...b,state:old.state}:null;
  }
  if(amount>(method==='cash'?b.available:b.gpay_available)){
   await db.query('ROLLBACK');return null;
  }
  const flex=method==='gpay'?amount:Math.max(0,amount-(b.available-b.gpay_available));
  await db.query('INSERT INTO gm_shop_withdrawal(recipient,request_id,method,amount,flexible_used) VALUES($1,$2,$3,$4,$5)',[member,request_id,method,amount,flex]);
  const result=await balance(db,member);
  await db.query('COMMIT');
  return {...result,state:'requested'};
 }catch(e){await db.query('ROLLBACK');throw e;}
 finally{db.release();}
}
// Internal only. Network timeouts must stay pending until reconciled.
async function resolve(db,member,id,state,receipt=null){
 if(!['paid','rejected'].includes(state)||(state==='paid'&&!(typeof receipt==='string'&&receipt.trim()))||(state==='rejected'&&receipt!==null))throw Error('invalid outcome');
 const r=await db.query("UPDATE gm_shop_withdrawal SET state=$3,receipt=$4,resolved_at=now() WHERE recipient=$1 AND request_id=$2 AND state='requested' RETURNING amount",[member,id,state,receipt]);
 return r.rows.length===1;
}
module.exports={balance,request,resolve};
