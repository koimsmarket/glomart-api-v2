'use strict';
function validNumber(s){
 if(typeof s!=='string'||!/^\d{10}$/.test(s)||/^0+$/.test(s))return false;
 return [1,3,7,1,3,7,1,3,5,1].reduce((n,k,i)=>n+k*Number(s[i]),Math.floor(Number(s[8])*5/10))%10===0;
}
module.exports=async function certificate(db,{action,b,shop,id,check,log,p,j}){
 const key=[shop,id];
 if(action==='shopCertificate'){
  check(b.shop===shop);
  check(validNumber(b.number)&&/^\d{1,16}$/.test(String(b.revision)),'올바른 사업자등록번호 10자리를 입력하세요.',400);
  const params=[...key,b.number];
  const saved=String(b.revision)==='0'?await db.query('INSERT INTO gm_dispatch_certificate(shop,owner_id,registration) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING registration,revision',params):
   await db.query('UPDATE gm_dispatch_certificate SET registration=$3,revision=revision+1,updated_at=now() WHERE shop=$1 AND owner_id=$2 AND revision=$4 RETURNING registration,revision',[...params,b.revision]);
  check(saved.rows.length===1,'등록 정보가 변경되었습니다. 새로고침해 주세요.',409);
  await log({shop,revision:saved.rows[0].revision});
  return {certificate:{...saved.rows[0],ending:saved.rows[0].registration.slice(-4)}};
 }
 if(action==='expenseNumber'){
  check(j?.state==='CHECKING'&&!j.vendor_no&&p?.mall==='CPKR'&&String(p.id)===String(b.profile)&&String(j.id)===String(b.job)&&j.order_no===b.order&&shop===b.shop);
  const result=await db.query('SELECT registration,revision FROM gm_dispatch_certificate WHERE shop=$1 AND owner_id=$2',key);
  return {certificate:result.rows[0]||null};
 }
 if(action==='certificateStatus'&&b.showRegistration===true){
  check(b.shop===shop);
  const result=await db.query('SELECT registration,revision FROM gm_dispatch_certificate WHERE shop=$1 AND owner_id=$2',key);
  return {certificate:result.rows[0]||null};
 }
 const result=await db.query('SELECT right(registration,4) AS ending,revision FROM gm_dispatch_certificate WHERE shop=$1 AND owner_id=$2',key);
 return {certificate:result.rows[0]||null};
};
