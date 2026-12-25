'use strict';
if(location.hash==='#recover'&&/^\?profile=[1-9]\d*$/.test(location.search)){
 const show=text=>{
  const el=document.getElementById('gm-restart-status')||document.createElement('p');
  el.id='gm-restart-status';el.setAttribute('role','status');el.textContent=text;
  document.body.prepend(el);
 };
 let pending=false;
 const check=async()=>{
  if(pending)return;
  pending=true;
  try{
   const result=await chrome.runtime.sendMessage({recover:true});
   show(result?.note||'발주 복구 상태를 확인하세요.');
   if(result?.login)pending=false;
  }catch{show('발주센터 연결을 확인하고 새로고침하세요.');pending=false;}
 };
 check();
 document.addEventListener('click',e=>{
  if(e.isTrusted&&e.target.closest('button')?.textContent.trim()==='로그인')setTimeout(check,2000);
 });
}
document.documentElement.setAttribute('data-dispatch-168','1');
window.addEventListener('gm-prepare',async e=>{
 const id=e.detail;
 if(typeof id!=='string'||!/^\d+$/.test(id))return;
 try{await chrome.runtime.sendMessage({job:id});}
 finally{window.dispatchEvent(new CustomEvent('gm-prepared',{detail:id}));}
});
