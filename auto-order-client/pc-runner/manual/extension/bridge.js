'use strict';
if(location.hash==='#recover'&&/^\?profile=[1-9]\d*$/.test(location.search)){
 const show=text=>{
  const el=document.getElementById('gm-restart-status')||document.createElement('p');
  el.id='gm-restart-status';el.setAttribute('role','status');el.textContent=text;
  document.body.prepend(el);
 };
 let pending=false,done=false;
 const work=document.getElementById('work');
 const check=async()=>{
  if(pending||done)return;
  pending=true;
  const ready=!!work?.childElementCount;
  try{
   const result=await chrome.runtime.sendMessage({recover:true});
   show(result?.note||'발주 복구 상태를 확인하세요.');
   done=!!result&&!result.login;
  }catch{show('발주센터 연결을 확인하고 새로고침하세요.');}
  finally{pending=false;}
  if(done)observer.disconnect();
  else if(!ready&&work?.childElementCount)check();
 };
 const observer=new MutationObserver(()=>{if(work.childElementCount)check();});
 if(work)observer.observe(work,{childList:true});
 check();
}
document.documentElement.setAttribute('data-dispatch-168','1');
window.addEventListener('gm-prepare',async e=>{
 const id=e.detail;
 if(typeof id!=='string'||!/^\d+$/.test(id))return;
 try{await chrome.runtime.sendMessage({job:id});}
 finally{window.dispatchEvent(new CustomEvent('gm-prepared',{detail:id}));}
});

document.documentElement.setAttribute('data-dispatch-preview','1');
document.documentElement.setAttribute('data-dispatch-next','1');
const pendingPreviews=new Set();
window.addEventListener('gm-preview-resume',async e=>{
 if(typeof e.detail!=='string'||pendingPreviews.has(e.detail))return;
 pendingPreviews.add(e.detail);
 try{
  const result=await chrome.runtime.sendMessage({previewResume:JSON.parse(e.detail)});
  if(result?.wait)pendingPreviews.delete(e.detail);
  if(result?.canApply||result?.canRepeat){
   const repeat=!!result.canRepeat;
   const payload=JSON.parse(e.detail);
   const btn=document.createElement('button');
   btn.type='button';
   btn.textContent=repeat?payload.order+' · 처음부터 기존 배송지 수정 시험 (결제 금지)':payload.order+' · 배송지와 문 앞 요청 저장 후 주문서에 적용 (기본 배송지 변경 및 결제 없음)';
   btn.onclick=async event=>{
    if(!event.isTrusted||btn.disabled)return;
    btn.disabled=true;
    const result=await chrome.runtime.sendMessage({previewResume:payload,applyAddress:!repeat,repeatEdit:repeat});
    btn.textContent=result?.note||'배송지 처리 결과를 확인하세요';
   };
   document.body.prepend(btn);
  }
 }catch{pendingPreviews.delete(e.detail);}
});
async function trackHistory(){
 if(!chrome.runtime?.id)return;
 try{
  const result=await chrome.runtime.sendMessage({gmTracking:true});
  const state=document.getElementById('gm-track-live')||document.createElement('small');
  state.id='gm-track-live';
  state.textContent='배송조회 연결 · '+(result?.offline?'응답 대기 '+(result.code||''):result?.busy?'조회 중':'정상')+' · '+new Date().toLocaleTimeString();
  document.body.prepend(state);
  if(result?.note){
   const el=document.getElementById('gm-track-status')||document.createElement('p');
   el.id='gm-track-status';el.setAttribute('role','status');
   const line=document.createElement('div');
   line.textContent=result.note+' · '+new Date().toLocaleTimeString();
   el.prepend(line);
   while(el.childElementCount>4)el.lastElementChild.remove();
   document.body.prepend(el);
  }
  setTimeout(trackHistory,result?.busy||result?.offline?5000:300);
 }catch{setTimeout(trackHistory,6000)}
}
trackHistory();

let syncingLedger=false;
document.addEventListener('click',async e=>{
 if(!e.isTrusted||e.composedPath()[0]?.id!=='gm-ledger-sync'||syncingLedger)return;
 syncingLedger=true;
 try{
  const detail=await chrome.runtime.sendMessage({syncLedger:true});
  window.dispatchEvent(new CustomEvent('gm-ledger-result',{detail}));
 }finally{syncingLedger=false}
},true);

// Once per loaded center, only while the shop has automatic preparation enabled.
if(location.hash!=='#recover'){
 const timer=setInterval(async()=>{
  if(!chrome.runtime?.id){clearInterval(timer);return;}
  if(![...document.querySelectorAll('.liveControls button')].some(b=>b.textContent==='자동 준비 중지'))return;
  clearInterval(timer);
  const result=await chrome.runtime.sendMessage({resumeExisting:true}).catch(()=>null);
  if(!result?.note)return;
  const line=document.createElement('p');line.textContent=result.note;document.body.prepend(line);
 },500);
}
