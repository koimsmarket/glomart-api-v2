'use strict';
const crypto=require('node:crypto');
// Only the isolated cancellation worker holds the private key.
function publicKey(){
 const s=process.env.GM_CANCEL_PUBLIC_SPKI;
 if(!s||process.env.GM_CANCEL_PROVIDER_VERIFIED!=='true')return null;
 const k=crypto.createPublicKey({key:Buffer.from(s,'base64'),format:'der',type:'spki'});
 if(k.asymmetricKeyType!=='rsa'||k.asymmetricKeyDetails.modulusLength!==3072)return null;
 return k.export({type:'spki',format:'der'}).toString('base64');
}
const valid=(v,n)=>typeof v==='string'&&Buffer.from(v,'base64').length===n&&Buffer.from(v,'base64').toString('base64')===v;
async function owner(db,a,g,action,b,check){
 const params=[b.profile,g.shop,g.member_id];
 const p=(await db.query(`SELECT id,browser_hash=$4 AS local FROM gm_dispatch_profile
 WHERE id=$1 AND shop=$2 AND member_id=$3 AND enabled AND mall='CPKR' FOR UPDATE`,[...params,a.browser])).rows[0];
 check(p);
 const d=(await db.query('SELECT revision,state FROM gm_cancel_delegation WHERE profile_id=$1 AND shop=$2 AND owner_id=$3 FOR UPDATE',params)).rows[0];
 if(action==='delegateStatus')return {state:d?.state||'OFF',revision:d?.revision||null,key:p.local?publicKey():null};
 check((d?.revision||null)===b.revision,'위임 상태가 바뀌었습니다. 다시 확인하세요.',409);
 if(action==='delegateRevoke'){
  await db.query('DELETE FROM gm_cancel_delegation WHERE profile_id=$1',[p.id]);
 }else{
  check(a.recentLogin&&p.local,'해당 전용 Chrome에서 발주 로그인 후 10분 안에 승인하세요.');
  check(publicKey()&&b.oneTouchOff===true&&b.cancelOnly===true&&(!d||d.state==='STOPPED'));
  const {wrapped,iv,cipher}=b;
  check(valid(wrapped,384)&&valid(iv,12)&&valid(cipher,528)&&Object.keys(b).every(k=>['wrapped','iv','cipher','profile','revision','oneTouchOff','cancelOnly'].includes(k)),'암호화된 위임 정보만 등록 가능합니다.',400);
  await db.query(`INSERT INTO gm_cancel_delegation(profile_id,shop,owner_id,grant_version,revision,state,envelope)
  SELECT $1,$2,$3,changed_at,$4,'PENDING',$5 FROM gm_dispatch_grant WHERE member_id=$3
  ON CONFLICT(profile_id) DO UPDATE SET revision=excluded.revision,state='PENDING',envelope=excluded.envelope,grant_version=excluded.grant_version`,
  [...params,crypto.randomUUID(),JSON.stringify({wrapped,iv,cipher})]);
 }
 await db.query('INSERT INTO gm_dispatch_log(actor,action,details) VALUES($1,$2,$3)',[a.id,action,JSON.stringify({profile:p.id,shop:g.shop})]);
 return {};
}
async function drain(pool,deliver=send){
 const {rows}=await pool.query(`UPDATE gm_cancel_incident SET tries=tries+1,due=now()+interval '30 seconds'
 WHERE id=(SELECT id FROM gm_cancel_incident WHERE sent_at IS NULL AND due<=now() AND tries<10 ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED)
 RETURNING id,owner_id`);
 if(!rows.length)return;
 const {id,owner_id}=rows[0];
 await deliver(id,owner_id);
 await pool.query('UPDATE gm_cancel_incident SET sent_at=now() WHERE id=$1',[id]);
}
async function send(id,member){
 const token=process.env.GM_MESSAGE_FCM_BRIDGE_TOKEN;
 const url=new URL(process.env.GM_MESSAGE_FCM_BRIDGE_URL);
 if(!token||url.protocol!=='https:'||url.pathname!=='/api/life/internal/glomart-notification')throw Error('bridge');
 const message_no='GP'+crypto.createHash('sha256').update('delegate-stop:'+id).digest('hex').slice(0,30);
 const res=await fetch(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
 headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},
 body:JSON.stringify({member_id:member,message_no,event_type:'DELEGATION_STOP',request_id:Number(id),
 title:'취소 위임 긴급 중지',body:'위임 실행 중 이상이 감지되어 권한을 중지했습니다. 쿠팡 로그인 및 주문 내역을 확인하세요.'})});
 if(!res.ok||!(Number((await res.json()).sent)>0))throw Error('push');
}
function start(pool){
 setInterval(()=>drain(pool).catch(()=>console.warn('[delegate] owner push pending')),3000).unref();
}
module.exports={owner,start,drain};
