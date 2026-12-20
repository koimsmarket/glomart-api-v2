(function(){
  'use strict';
  const box=document.getElementById('gmOptionCollector');
  if(!box)return;
  const panel=box.closest('details'),info=box.querySelector('[role=status]');
  const buttons=Array.from(box.querySelectorAll('[data-collect]'));
  let running=false,timer;
  async function run(action){
    if(running)return;
    clearTimeout(timer);
    running=true;
    const write=action!=='status';
    if(write)buttons.forEach(b=>b.disabled=true);
    try{
      const response=await fetch('/api/gm/builder/config/option-dictionary/'+action,{
        cache:'no-store',signal:AbortSignal.timeout(12000),
        ...(write?{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}:{})
      });
      if(response.status===401)throw Error('관리자 로그인 후 상태를 다시 확인하세요.');
      const data=await response.json();
      if(!data.ok)throw Error(data.error==='MIGRATION_157_REQUIRED'?'운영 DB에 157번 SQL 적용이 필요합니다.':'수집 상태 확인 실패');
      const s=data.state;
      const phase=!s.enabled?'중지됨':s.last_error?'오류 · 자동 재시도 대기':s.pending===false?'신규 변경 대기 중':'수집 실행 중';
      info.textContent=phase+' · 누적 처리 기록 '+Number(s.processed).toLocaleString()+'건 · 고유 문구 '+Number(s.added).toLocaleString()+'개'+
        (s.last_batch?' · 최근 처리 '+new Date(s.last_batch).toLocaleString():'')+(s.last_error?' · '+s.last_error:'');
      buttons.forEach(b=>b.disabled=b.dataset.collect===(s.enabled?'start':'stop'));
      if(panel.open && s.enabled)timer=setTimeout(()=>run('status'),10000);
    }catch(e){
      buttons.forEach(b=>b.disabled=b.dataset.collect!=='status');
      info.textContent='상태 확인 필요 · '+e.message;
    }finally{running=false;}
  }
  buttons.forEach(b=>b.addEventListener('click',()=>run(b.dataset.collect)));
  panel.addEventListener('toggle',()=>{clearTimeout(timer);if(panel.open)run('status');});
  if(panel.open)run('status');
})();
