(function(){
  'use strict';
  const box=document.getElementById('gmOptionCollector');
  if(!box)return;
  const panel=box.closest('details'),info=box.querySelector('[role=status]');
  const buttons=Array.from(box.querySelectorAll('[data-collect]'));
  let running=false,timer,last='',failures=0,enabled;
  function controls(locked=false){
    buttons.forEach(b=>{
      const action=b.dataset.collect;
      b.disabled=action!=='status' && (locked || (action==='start'?enabled===true:enabled===false));
    });
  }
  async function run(action){
    if(running)return;
    clearTimeout(timer);
    running=true;
    const write=action!=='status';
    buttons.forEach(b=>b.disabled=true);
    let retry=true;
    try{
      const response=await fetch('/api/gm/builder/config/option-dictionary/'+action,{
        cache:'no-store',signal:AbortSignal.timeout(12000),
        ...(write?{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}:{})
      });
      retry=![401,403,404].includes(response.status);
      if(response.status===401||response.status===403)throw Error('관리자 로그인 및 권한을 확인하세요.');
      const data=await response.json();
      if(data.error==='MIGRATION_157_REQUIRED')retry=false;
      if(!data.ok)throw Error(data.error==='MIGRATION_157_REQUIRED'?'운영 DB에 157번 SQL 적용이 필요합니다.':'수집 상태 확인 실패');
      const s=data.state;
      const phase=!s.enabled?'중지됨':s.last_error?'오류 · 자동 재시도 대기':s.pending===false?'신규 변경 대기 중':'수집 실행 중';
      info.textContent=phase+' · 누적 처리 기록 '+Number(s.processed).toLocaleString()+'건 · 고유 문구 '+Number(s.added).toLocaleString()+'개'+
        (s.last_batch?' · 최근 처리 '+new Date(s.last_batch).toLocaleString():'')+(s.last_error?' · '+s.last_error:'');
      enabled=s.enabled;
      controls();
      last=info.textContent;
      failures=0;
      if(panel.open && s.enabled)timer=setTimeout(()=>run('status'),10000);
    }catch(e){
      if(write || !retry)enabled=undefined;
      controls(!retry);
      const seconds=Math.min(60,10*2**Math.min(failures++,3));
      const reason=/timeout|timed out/i.test(e.name+' '+e.message)?'응답 시간 초과':e.message;
      info.textContent=(last?'이전 확인값 ['+last+'] · ':'')+
        (write?'요청 결과 미확인':'상태 조회 실패')+' · '+reason+
        (retry?' · '+seconds+'초 후 상태 재조회':'');
      if(panel.open && retry)timer=setTimeout(()=>run('status'),seconds*1000);
    }finally{running=false;}
  }
  buttons.forEach(b=>b.addEventListener('click',()=>run(b.dataset.collect)));
  panel.addEventListener('toggle',()=>{clearTimeout(timer);if(panel.open)run('status');});
  if(panel.open)run('status');
})();
