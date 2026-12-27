'use strict';
const el=id=>document.getElementById(id);
const msg=text=>el('msg').textContent=text;
let wake=()=>{};
const sleep=ms=>new Promise(resolve=>{
 const timer=setTimeout(resolve,ms);
 wake=()=>{clearTimeout(timer);resolve();};
 if(!running)wake();
});
let running=false,saved=0,desired=false,hasDynamic=false;
async function api(action,body={}){
 const res=await fetch('/api/shop-translation/'+action,{method:'POST',headers:{'Content-Type':'application/json'},
  body:JSON.stringify(body),signal:AbortSignal.timeout(18000)});
 if(res.status===401)login();
 const data=await res.json();
 if(!res.ok)throw Error(data.error);
 return data;
}
function login(){
 desired=false;running=false;wake();el('login').hidden=false;el('control').hidden=true;
 localStorage.removeItem('gmShopRun');
}
function show(data){
 el('login').hidden=true;el('control').hidden=false;
 el('identity').textContent=data.shop+' · '+(data.device==='mobile'?'휴대폰':'PC');
 el('roles').textContent='샵 운영 · '+data.roles.map(r=>r==='fill'?'누적 번역':'Dynamic 번역').join(' · ');
 hasDynamic=data.roles.includes('dynamic');
 const choice=localStorage.getItem('gmShopRun');
 desired=choice==='on'||(hasDynamic&&choice!=='paused'&&!data.paused);
 el('stop').disabled=!desired;
 if(desired)void start();else msg('일시정지 · 가동 재개를 눌러 주세요.');
}
async function translate(task){
 const code=x=>({zh:'zh-CN',tw:'zh-TW'})[x]||x;
 const url=q=>"https://translate.googleapis.com/translate_a/single?"+new URLSearchParams({client:'gtx',sl:code(task.sourceLang||'auto'),tl:code(task.lang),dt:'t',q});
 const text=await gmTranslateParts(task.text,url,async part=>{
 if(!running)throw Error('STOPPED');
 const response=await fetch(url(part),
  {credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(task.kind==='dynamic'?6000:15000)});
 if(!response.ok)throw Error('번역 요청 실패 '+response.status);
 const data=await response.json();
 return data[0].map(row=>row?.[0]||'').join('').trim();
 });
 if(!text||text===task.text&&task.kind==='dynamic')throw Error('번역 결과를 확인할 수 없습니다.');
 return text;
}
async function work(){
 let wait=3000;
 while(running){
  try{
   const {task,waited}=await api('next',{wait:hasDynamic});
   if(!running)break;
   if(task){
    msg((task.kind==='fill'?'누적':'Dynamic')+' 번역 중 · '+task.lang);
    const text=await translate(task);
    const result=await api('save',{kind:task.kind,id:task.id,token:task.token,ticket:task.ticket,text});
    saved+=result.saved;el('count').textContent='이 화면에서 저장한 번역 '+saved+'건';
   }
   wait=3000;msg('가동 중 · 다음 작업 대기');
   await sleep(task?2200:waited?100:hasDynamic?2100:12000);
  }catch(e){
   if(!running)break;
   wait=e.message.includes('429')?300000:Math.min(300000,wait*2);
   msg(e.message+' · '+wait/1000+'초 후 재시도');
   await api('error').catch(()=>{});
   await sleep(wait);
  }
 }
}
async function start(){
 if(running||el('start').disabled||!desired||el('control').hidden)return;
 el('start').disabled=true;
 try{
  await navigator.locks.request('glomart.shop.translation',{ifAvailable:true},async lock=>{
   if(!desired||el('control').hidden)return;
   if(!lock){msg('다른 탭에서 이미 가동 중입니다.');return;}
   running=true;localStorage.setItem('gmShopRun','on');el('stop').disabled=false;
   msg('연결 중');await work();
   if(!el('control').hidden){await api('paused');msg('일시정지');}
  });
 }catch(e){msg('가동할 수 없습니다. '+e.message);}
 finally{running=false;el('start').disabled=false;el('stop').disabled=!desired;}
}
el('start').onclick=()=>{desired=true;localStorage.setItem('gmShopRun','on');void start();};
setInterval(()=>{if(desired&&!running)void start();},5000);
window.addEventListener('storage',e=>{
 if(e.key!=='gmShopRun')return;
 desired=e.newValue==='on';
 if(!desired){running=false;wake();el('stop').disabled=true;msg('일시정지');}
 else if(!el('control').hidden)void start();
});
el('stop').onclick=()=>{
 desired=false;running=false;wake();localStorage.setItem('gmShopRun','paused');el('stop').disabled=true;msg('진행 중인 요청을 마치고 멈춥니다.');
};
el('logout').onclick=async()=>{
 desired=false;running=false;wake();
 try{await api('logout');login();saved=0;el('count').textContent='';msg('연결이 해제되었습니다.');}
 catch(e){msg(e.message);}
};
el('form').onsubmit=async e=>{
 e.preventDefault();
 const b=Object.fromEntries(new FormData(e.target));b.consent=b.consent==='on';
 e.target.elements.password.value='';
 try{const data=await api('login',b);localStorage.removeItem('gmShopRun');show(data);}catch(err){msg(err.message);}
};
if(navigator.userAgentData?.mobile||/Android|iPhone/i.test(navigator.userAgent))el('form').elements.device.value='mobile';
async function restore(){
 try{show(await api('info'));}
 catch(e){
  if(!el('login').hidden){msg(e.message);return;}
  msg('연결 복구 대기 · 10초 후 재시도');setTimeout(restore,10000);
 }
}
void restore();
