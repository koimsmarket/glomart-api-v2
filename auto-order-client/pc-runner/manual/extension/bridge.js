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
const pendingPreviews=new Set();
window.addEventListener('gm-preview-resume',async e=>{
 if(typeof e.detail!=='string'||pendingPreviews.has(e.detail))return;
 pendingPreviews.add(e.detail);
 try{
  const result=await chrome.runtime.sendMessage({previewResume:JSON.parse(e.detail)});
  if(result?.wait)pendingPreviews.delete(e.detail);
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
