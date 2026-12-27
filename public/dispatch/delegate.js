'use strict';
async function sealCancel(key,shop,owner,p,password){
 const enc=new TextEncoder(),base=x=>btoa(String.fromCharCode(...new Uint8Array(x)));
 const pub=await crypto.subtle.importKey('spki',Uint8Array.from(atob(key),c=>c.charCodeAt(0)),{name:'RSA-OAEP',hash:'SHA-256'},false,['wrapKey']);
 const aes=await crypto.subtle.generateKey({name:'AES-GCM',length:256},true,['encrypt']);
 const raw=enc.encode(JSON.stringify([p.login,password]));
 if(!password||raw.length>512)throw Error('로그인 정보를 확인하세요.');
 const buf=new Uint8Array(512).fill(32);buf.set(raw);raw.fill(0);
 const iv=crypto.getRandomValues(new Uint8Array(12));
 const additionalData=enc.encode(JSON.stringify(['cancel-only',shop,owner,String(p.id)]));
 try{
  return {iv:base(iv),wrapped:base(await crypto.subtle.wrapKey('raw',aes,pub,'RSA-OAEP')),
   cipher:base(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData},aes,buf))};
 }finally{buf.fill(0);}
}
function delegationPanel(root,view){
 const p=view.profile,box=add(root,'details','');
 add(box,'summary','쿠팡 취소 전용 위임');
 const body=add(box,'div','');
 box.ontoggle=async()=>{
  body.replaceChildren();if(!box.open)return;
  const msg=add(body,'p','위임 상태 확인 중…');
  try{
   const {state,revision,key}=await api('delegateStatus',{profile:p.id});
   msg.textContent=({OFF:'위임 안 함',PENDING:'인증 대기 · 취소 실행 불가',ACTIVE:'취소만 위임 중',STOPPED:'위임 중지 · 쿠팡 로그인 및 주문 내역 확인 필요'})[state];
   if(state!=='OFF'){
    btn(body,'위임 해지',()=>refresh('delegateRevoke',{profile:p.id,revision}),true);
    return;
   }
   if(!key){add(body,'small','격리 실행기 연결 전에는 위임을 등록할 수 없습니다.');return;}
   add(body,'p','샵 미접속 시 고객이 취소를 신청한 기존 주문만 처리합니다. 결제 비밀번호나 PIN은 입력하지 마세요.');
   const label=add(body,'label','쿠팡 원터치 결제를 해제했고 취소만 위임합니다.');
   const ok=add(label,'input','');ok.type='checkbox';
   const pw=add(body,'input','');pw.type='password';pw.autocomplete='off';pw.placeholder='쿠팡 로그인 비밀번호';
   btn(body,'암호화 후 위임 신청',async()=>{
    if(!ok.checked||!pw.value){msg.textContent='원터치 해제와 로그인 정보를 확인하세요.';return;}
    try{
     const pending=sealCancel(key,view.shop,view.id,p,pw.value);pw.value='';
     await refresh('delegateCancel',{profile:p.id,revision,oneTouchOff:true,cancelOnly:true,...await pending});
    }catch{msg.textContent='암호화 실패 · 위임하지 않았습니다.';}
   });
  }catch{msg.textContent='위임 상태 조회 실패';}
 };
}
