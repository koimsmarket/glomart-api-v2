'use strict';
(()=>{
 const shop=location.pathname.startsWith('/dispatch/');
 const params=new URLSearchParams(location.search);
 const probe=params.get('liveTest')==='1'&&(!shop||params.get('receipts')==='1');
 let log;
 if(probe){
  const box=document.createElement('aside');
  box.style.cssText='position:fixed;bottom:12px;right:12px;z-index:1050;background:#fff;border:2px solid #146;padding:14px;color:#123';
  document.body.append(box);
  box.textContent='알림 진단 · 실주문 변경 없음 ';
  log=document.createElement('div');log.setAttribute('role','status');box.append(log);
  if(!shop){
   const btn=document.createElement('button');btn.textContent='모의 주문 및 취소 알림 시험';
   btn.onclick=async()=>{
    btn.disabled=true;
    try{
     const res=await fetch('/api/dispatch/liveProbe',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}',redirect:'error'});
     if(!res.ok)throw Error();
    }catch{record('관리자 인증 및 연결 확인 필요');}
    finally{setTimeout(()=>{btn.disabled=false;},5000);}
   };
   box.append(btn);
  }
 }
 function record(message){
  const row=document.createElement('div');
  row.textContent=new Date().toLocaleTimeString('ko-KR')+' · '+message;
  log.append(row);if(log.children.length>8)log.firstChild.remove();
 }
 let active,backoff=1000,timer,refreshTimer;
 let alertTimer,checkId=0;
 const alerts=document.createElement('details');
 alerts.hidden=true;
 alerts.style.cssText='position:sticky;top:0;z-index:101;max-height:28vh;overflow:auto;background:#fff3cd;color:#553700;padding:10px';
 document.body.prepend(alerts);
 function scheduleCheck(delay=120){
  clearTimeout(alertTimer);
  alertTimer=setTimeout(async()=>{
   const id=++checkId;
   try{
    const r=await fetch('/api/dispatch/'+(shop?'liveAttention':'hqAttention'),{
     method:'POST',headers:{'Content-Type':'application/json'},body:'{}',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(12000)});
    if(id!==checkId)return;
    if(r.status===401||r.status===403){alerts.replaceChildren();alerts.hidden=true;return;}
    if(!r.ok)throw Error();
    const {total,issues}=await r.json();
    if(id!==checkId)return;
    alerts.hidden=!total;
    const head=document.createElement('summary');head.setAttribute('role','status');
    head.textContent=total?'확인 필요 '+total+'건 · '+issues[0].order_no+' · '+issues[0].reason:'';
    alerts.replaceChildren(head);
    for(const issue of issues.slice(1)){
     const line=document.createElement('div');line.textContent=issue.order_no+' · '+issue.reason;alerts.append(line);
    }
   }catch{if(id===checkId&&alerts.hidden){alerts.hidden=false;alerts.textContent='미처리 내역 연결 지연 · 자동 재조회 중';}}
   finally{if(id===checkId&&active)scheduleCheck(60000);}
  },delay);
 }
 function notify(kind){
  if(kind==='ping'){
   if(shop)document.querySelector('.liveControls')?.heartbeat?.();
   window.dispatchEvent(new Event('gm-presence-tick'));
   return;
  }
  if(!kind.startsWith('probe:'))scheduleCheck();
  if(kind==='attention')return;
  if(probe&&kind==='ready')record('수신 연결됨');
  if(probe&&/^probe:(paid|assign|cancel):[a-f0-9]{8}$/.test(kind)){
   const [,phase,tag]=kind.split(':');
   record(tag+' · 모의 '+({paid:'주문 접수',assign:'배정',cancel:'취소 요청'})[phase]);
   // On the receipts-only shop view only the read-only order list is mounted.
   if(shop){
    document.querySelector('.liveOrders')?.liveReload().then(()=>record(tag+' · 배정 목록 조회 종료'));
    if(phase==='assign')record(document.documentElement.hasAttribute('data-dispatch-168')?'도우미 연결 확인':'도우미 미연결');
   }else window.dispatchEvent(new Event('gm-hq-refresh'));
   return;
  }
  if(kind==='ready'){backoff=1000;kind='sync';}
  if(!['paid','assign','cancel','sync'].includes(kind))return;
  if(kind!=='sync'){
   let line=document.getElementById('dispatch-live-status');
   if(!line){
    line=document.createElement('div');line.id='dispatch-live-status';line.setAttribute('role','status');
    line.style.cssText='position:sticky;top:0;z-index:100;background:#fff3cd;color:#553700;padding:10px;text-align:center';
    document.body.prepend(line);
   }
   line.textContent=new Date().toLocaleTimeString('ko-KR')+' · '+({
    paid:'새 결제 주문 접수',assign:'발주 배정 변경',cancel:'취소 상태 변경 · 발주 및 환불 전 처리 상태를 확인하세요.'
   })[kind];
  }
  if(shop)window.dispatchEvent(new CustomEvent('gm-dispatch-live',{detail:kind}));
  else{
   if(refreshTimer)return;
   const refresh=()=>{
    if(document.querySelector('.detail-row,dialog[open],main details[open]')||document.activeElement?.matches('input,textarea,select')){
     refreshTimer=setTimeout(refresh,500);return;
    }
    refreshTimer=null;
    window.dispatchEvent(new Event('gm-hq-refresh'));
   };
   refreshTimer=setTimeout(refresh,100);
  }
 }
 function stop(){
  clearTimeout(timer);clearTimeout(refreshTimer);refreshTimer=null;clearTimeout(alertTimer);checkId++;alerts.hidden=true;alerts.replaceChildren();
  active?.abort();active=null;
 }
 async function start(){
  clearTimeout(timer);
  if(active)return;
  scheduleCheck(0);
  const ctrl=active=new AbortController();
  let watchdog;
  const reset=()=>{clearTimeout(watchdog);watchdog=setTimeout(()=>ctrl.abort(),55000);};
  reset();
  try{
   const res=await fetch('/api/dispatch/'+(shop?'live':'hqLive'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({probe,standby:shop&&!!document.querySelector('.liveControls')}),cache:'no-store',redirect:'error',signal:ctrl.signal});
   if(res.status===401||res.status===403){stop();if(shop)window.dispatchEvent(new Event('gm-live-auth'));return;}
   if(!res.ok||!res.headers.get('Content-Type')?.includes('ndjson'))throw Error();
   const reader=res.body.pipeThrough(new TextDecoderStream()).getReader();
   let pending='';
   while(active===ctrl){
    const {done,value}=await reader.read();
    if(done)break;
    reset();
    const lines=(pending+value).split('\n');pending=lines.pop();
    for(const line of lines)if(line&&active===ctrl)notify(JSON.parse(line).kind);
   }
  }catch{/* Normal polling stays available during reconnects. */}
  finally{
   clearTimeout(watchdog);
   if(active===ctrl){
    active=null;
    timer=setTimeout(start,backoff);
    backoff=Math.min(30000,backoff*2);
   }
  }
 }
 window.addEventListener('pagehide',stop);
 window.addEventListener('online',()=>{
  if(shop&&!document.querySelector('.liveControls'))return;
  active?.abort();active=null;start();
 });
 if(shop)window.dispatchLive={start,stop};
 else window.addEventListener('pageshow',start);
})();
